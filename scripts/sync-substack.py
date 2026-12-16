#!/usr/bin/env python3
"""
sync-substack.py
Lê o RSS do Substack e cria articles/*.md + img/*.jpg para posts novos.
Rodar localmente: o workflow .github/workflows/sync-substack.yml existe, mas o
Substack bloqueia os servidores do GitHub (HTTP 403), então lá ele falha.

Fluxo, para cada post do feed:
  1. extrai o slug da URL (/p/<slug>) — ele vira o nome do .md e da imagem
  2. se articles/<slug>.md já existe, pula (nunca sobrescreve edições manuais)
  3. baixa a imagem de capa, reduz e salva em img/<slug>.jpg
  4. converte o HTML do post em markdown
  5. grava o .md com o front matter que os layouts do site esperam

Uso: npm run sync (manual) ou o agendamento diário de scripts/agendar-sync.sh.
scripts/sync-local.sh prepara o ambiente Python, roda este
script e faz commit e push dos posts novos.
"""

import html
import json
import os
import re
import sys
import textwrap
from pathlib import Path
from datetime import datetime, timezone

import feedparser
import html2text
import requests
from PIL import Image, ImageOps
from io import BytesIO

# ── Configuração ────────────────────────────────────────────────────────────
RSS_URL        = "https://naocabe.substack.com/feed"
ARTICLES_DIR   = Path("articles")   # relativo à raiz do repositório
IMG_DIR        = Path("img")
MAX_WIDTH      = 1920               # largura máxima da capa, em px
JPEG_QUALITY   = 75
LEAD_MAX_CHARS = 180                # tamanho máximo da chamada (lead)

# Cabeçalhos do pedido do feed: identifica o script como leitor de RSS
FEED_HEADERS = {
    "User-Agent": "Mozilla/5.0 (compatible; rss-sync/1.0)",
    "Accept": "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
}


def fetch_feed():
    """Baixa e interpreta o RSS. Encerra o script com erro se não vier um feed com posts.

    Feed vazio nunca é tratado como "sem novidades": o Substack sempre lista os
    posts publicados, então zero posts significa que a resposta não era o feed
    (bloqueio, página de erro) e o workflow precisa ficar vermelho.
    """
    try:
        resp = requests.get(RSS_URL, headers=FEED_HEADERS, timeout=30)
    except requests.RequestException as e:
        sys.exit(f"erro: não foi possível baixar o feed: {e}")

    feed = feedparser.parse(resp.content)

    if resp.status_code != 200 or not feed.entries:
        # mostra o que veio no lugar do feed, para diagnosticar pelo log
        preview = " ".join(resp.text[:300].split())
        print(f"erro: a resposta não é um feed com posts "
              f"(HTTP {resp.status_code}, {resp.headers.get('content-type', '?')}, "
              f"{len(resp.content)} bytes)")
        print(f"      início da resposta: {preview}")
        sys.exit(1)

    return feed


def slug_from_url(url: str) -> str:
    """Extrai o slug de uma URL de post: .../p/meu-texto?x=1 → "meu-texto"."""
    match = re.search(r"/p/([^/?#]+)", url)
    if not match:
        raise ValueError(f"Não foi possível extrair slug de: {url}")
    return match.group(1)


def article_exists(slug: str) -> bool:
    """True se o post já foi importado (existe articles/<slug>.md)."""
    return (ARTICLES_DIR / f"{slug}.md").exists()


def fetch_image(url: str, dest: Path) -> bool:
    """Baixa a imagem, reduz para MAX_WIDTH e salva como JPEG. False se falhar."""
    # o feed aponta para uma miniatura (w_256 no endereço): pede a versão grande,
    # senão a capa chega borrada no site
    url = re.sub(r"(substackcdn\.com/image/fetch/[^/]*?)\bw_\d+", rf"\g<1>w_{MAX_WIDTH}", url)
    try:
        resp = requests.get(url, timeout=30)
        resp.raise_for_status()
        # convert("RGB"): JPEG não aceita transparência (PNG/WebP com alpha)
        # exif_transpose: aplica a rotação da câmera, que se perde ao salvar sem EXIF
        img = ImageOps.exif_transpose(Image.open(BytesIO(resp.content))).convert("RGB")
        if img.width > MAX_WIDTH:
            ratio = MAX_WIDTH / img.width
            img = img.resize((MAX_WIDTH, int(img.height * ratio)), Image.LANCZOS)
        img.save(dest, "JPEG", quality=JPEG_QUALITY, optimize=True)
        return True
    except Exception as e:
        # sem capa o post ainda é importado; o site mostra a primeira frase no lugar
        print(f"  aviso: falha ao baixar imagem {url}: {e}")
        return False


def image_id(url: str) -> str:
    """Identificador da imagem no Substack (o mesmo em qualquer tamanho ou formato)."""
    match = re.search(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", url)
    return match.group(0) if match else url


def get_cover_url(entry, channel_image: str) -> str:
    """Encontra a URL da imagem de capa do post, ou "" se não houver.

    Tenta, nesta ordem: enclosure do RSS, media:thumbnail e, por fim,
    a primeira <img> do corpo do post.

    channel_image é o avatar do Substack: o feed o coloca como enclosure nos
    posts que não têm foto, e ele não pode virar capa do texto.
    """
    candidates = [
        enc.get("href", "") for enc in entry.get("enclosures", [])
        if enc.get("type", "").startswith("image/")
    ]
    candidates += [thumb.get("url", "") for thumb in entry.get("media_thumbnail", [])]

    content = ""
    if hasattr(entry, "content") and entry.content:
        content = entry.content[0].get("value", "")
    elif hasattr(entry, "summary"):
        content = entry.summary or ""
    candidates += re.findall(r'<img[^>]+src=["\']([^"\']+)["\']', content)

    for url in candidates:
        if url and image_id(url) != image_id(channel_image):
            return html.unescape(url)
    return ""


def html_to_markdown(raw_html: str) -> str:
    """Converte o HTML do post em markdown, descartando as imagens."""
    # remove figuras e imagens antes da conversão: só a capa é aproveitada
    raw_html = re.sub(r"<figure[^>]*>.*?</figure>", "", raw_html, flags=re.DOTALL)
    raw_html = re.sub(r"<img[^>]*>", "", raw_html)

    h = html2text.HTML2Text()
    h.ignore_links = False
    h.ignore_images = True
    h.body_width = 0  # 0 = não quebra as linhas em largura fixa
    h.unicode_snob = True
    h.wrap_links = False
    # unescape qualquer entity que html2text não tenha convertido
    return html.unescape(h.handle(raw_html).strip())


def extract_lead(entry) -> str:
    """Gera a chamada (lead) a partir do resumo do RSS: texto puro, cortado
    em LEAD_MAX_CHARS sem partir palavra ao meio."""
    raw = getattr(entry, "summary", "") or ""
    clean = re.sub(r"<[^>]+>", "", raw).strip()
    clean = html.unescape(clean)
    clean = re.sub(r"\s+", " ", clean)
    if len(clean) > LEAD_MAX_CHARS:
        clean = clean[:LEAD_MAX_CHARS].rsplit(" ", 1)[0] + "..."
    return clean


def build_front_matter(slug: str, entry, hero_image: str) -> str:
    """Monta o bloco YAML do topo do .md, com os campos usados pelos layouts.

    Câmera, filme, local e temas ficam vazios para preenchimento manual.
    """
    # data de publicação do post; se o feed não trouxer, usa a data de hoje
    date_str = ""
    if hasattr(entry, "published_parsed") and entry.published_parsed:
        dt = datetime(*entry.published_parsed[:6], tzinfo=timezone.utc)
        date_str = dt.strftime("%Y-%m-%d")
    else:
        date_str = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    # json.dumps: devolve o texto já entre aspas e com aspas e barras escapadas,
    # num formato que o YAML também entende
    title = json.dumps(html.unescape(entry.get("title", slug)), ensure_ascii=False)
    lead  = json.dumps(extract_lead(entry), ensure_ascii=False)
    link  = entry.get("link", "")

    hero_line = f'"/img/{slug}.jpg"' if hero_image else '""'

    return textwrap.dedent(f"""\
        ---
        draft: false
        title: {title}
        date: {date_str}
        type: leitura
        lead: {lead}
        substack_url: "{link}"
        location: ""
        hero_image: {hero_line}
        camera: ""
        film: ""
        aperture: ""
        speed: ""
        author_note: ""
        themes: []
        ---
        """)


def sync():
    """Importa todos os posts do feed que ainda não existem em articles/.

    Devolve quantos posts deram erro.
    """
    ARTICLES_DIR.mkdir(exist_ok=True)
    IMG_DIR.mkdir(exist_ok=True)

    print(f"Lendo feed: {RSS_URL}")
    feed = fetch_feed()

    # bozo = feedparser encontrou XML malformado; segue com o que conseguiu ler
    if feed.bozo:
        print(f"aviso: problema no feed: {feed.bozo_exception}")

    entries = feed.entries
    channel_image = feed.feed.get("image", {}).get("href", "")
    print(f"Posts no feed: {len(entries)}")

    new_count = 0
    errors = 0
    for entry in entries:
        try:
            link = entry.get("link", "")
            if not link:
                continue

            slug = slug_from_url(link)

            if article_exists(slug):
                print(f"  [skip] {slug}")
                continue

            print(f"  [new]  {slug}")

            # capa: sem foto no post, ou se o download falhar, hero_image fica vazio
            img_url = get_cover_url(entry, channel_image)
            hero_image = ""
            if img_url:
                dest_img = IMG_DIR / f"{slug}.jpg"
                if fetch_image(img_url, dest_img):
                    hero_image = f"/img/{slug}.jpg"
                    print(f"         imagem -> {dest_img}")

            # corpo: conteúdo completo do post ou, na falta dele, o resumo
            body_html = ""
            if hasattr(entry, "content") and entry.content:
                body_html = entry.content[0].get("value", "")
            elif hasattr(entry, "summary"):
                body_html = entry.summary or ""

            body_md = html_to_markdown(body_html)

            fm   = build_front_matter(slug, entry, hero_image)
            dest = ARTICLES_DIR / f"{slug}.md"
            dest.write_text(fm + "\n" + body_md + "\n", encoding="utf-8")
            print(f"         artigo -> {dest}")
            new_count += 1

        except Exception as e:
            # um post com problema não interrompe a importação dos demais
            print(f"  erro processando entry: {e}")
            errors += 1
            continue

    print(f"\nPronto: {new_count} novo(s) post(s), {errors} com erro.")
    return errors


if __name__ == "__main__":
    # saída 0 = tudo certo; 1 = feed ilegível (ver fetch_feed); 2 = algum post falhou,
    # mas os outros foram importados e podem ser publicados
    sys.exit(2 if sync() else 0)
