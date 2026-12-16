// Configuração do Eleventy (gerador do site).
//
// Define: arquivos copiados sem processamento, filtros usados nos templates
// (.njk), a collection "articles" e as pastas de entrada/saída.
// Build: npm run build → gera _site/   |   Dev: npm run serve

const fotos = require("./lib/fotos.js");

const MONTHS_PT_SHORT = ["jan","fev","mar","abr","mai","jun","jul","ago","set","out","nov","dez"];
const MONTHS_PT_LONG  = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];

module.exports = function(eleventyConfig) {

  // ── Arquivos estáticos ───────────────────────────────────────────────────
  // Copiados para _site/ como estão. CNAME = domínio próprio no GitHub Pages.
  eleventyConfig.addPassthroughCopy("CNAME");
  eleventyConfig.addPassthroughCopy("css");
  eleventyConfig.addPassthroughCopy("js");
  eleventyConfig.addPassthroughCopy("favicon.svg");

  // As fontes saem do próprio site, sem depender do Google Fonts
  const FONTES = {
    "@fontsource/young-serif/files/young-serif-latin-400-normal.woff2": "titulo.woff2",
    "@fontsource-variable/literata/files/literata-latin-wght-normal.woff2": "texto.woff2",
    "@fontsource-variable/literata/files/literata-latin-wght-italic.woff2": "texto-italico.woff2",
    "@fontsource/courier-prime/files/courier-prime-latin-400-normal.woff2": "maquina.woff2",
    "@fontsource/courier-prime/files/courier-prime-latin-700-normal.woff2": "maquina-negrito.woff2",
  };
  for (const [origem, nome] of Object.entries(FONTES)) {
    eleventyConfig.addPassthroughCopy({ [`node_modules/${origem}`]: `fontes/${nome}` });
  }

  // Fotos: img/ guarda os originais; o que vai ao ar são as versões reduzidas
  // e sem metadados que lib/fotos.js gera antes de cada build.
  eleventyConfig.on("eleventy.before", () => fotos.preparar());
  eleventyConfig.addPassthroughCopy({ [fotos.DESTINO]: "img" });
  eleventyConfig.addWatchTarget("./img/");

  // ── Filters ──────────────────────────────────────────────────────────────
  // Uso nos templates: {{ valor | nomeDoFiltro }}.
  // As datas usam getUTC*: o Eleventy lê "date: 2025-02-10" como meia-noite
  // UTC, e no fuso do Brasil a versão local cairia no dia anterior.

  // "fev 2025"
  eleventyConfig.addFilter("dateFormattedPT", (date) => {
    const d = new Date(date);
    return `${MONTHS_PT_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  });

  // "fevereiro 2025"
  eleventyConfig.addFilter("dateLong", (date) => {
    const d = new Date(date);
    return `${MONTHS_PT_LONG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
  });

  // "2025 02 10"
  eleventyConfig.addFilter("dateStamp", (date) => {
    const d = new Date(date);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y} ${m} ${day}`;
  });

  // "2025-02-10" — para <time datetime> e sitemap
  eleventyConfig.addFilter("dateISO", (date) => new Date(date).toISOString().slice(0, 10));

  // {w, h, grande, media, srcset} de uma foto de img/ (ver lib/fotos.js)
  eleventyConfig.addFilter("foto", (src) => fotos.dados(src));

  // Temas que servem de filtro, do mais usado ao menos usado: [{ nome, total }].
  // Ficam de fora os que só um ou dois textos têm e os que quase todos têm
  // (filtrar por eles não separa nada).
  eleventyConfig.addFilter("temasUteis", (articles) => {
    const total = new Map();
    for (const a of articles || []) {
      for (const t of a.data.themes || []) total.set(t, (total.get(t) || 0) + 1);
    }
    return [...total.entries()]
      .filter(([, n]) => n >= 3 && n < articles.length * 0.8)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "pt"))
      .map(([nome, n]) => ({ nome, total: n }));
  });

  // A chamada (lead) importada do Substack costuma ser a primeira frase do
  // próprio texto. Devolve true nesse caso, para ela não aparecer duas vezes.
  eleventyConfig.addFilter("abreCom", (content, lead) => {
    const limpar = (t) => (t || "").replace(/<[^>]+>/g, " ").replace(/&[a-z#0-9]+;/gi, " ")
      .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const inicio = limpar(lead).slice(0, 40).trim();
    return !!inicio && limpar(content).slice(0, 400).includes(inicio);
  });

  // Os primeiros versos (ou frases) de um texto, em linhas sem HTML: ocupam na
  // página inicial o lugar da foto, quando o texto não tem uma que sirva a ele.
  eleventyConfig.addFilter("abertura", (content) => {
    const MAX_LINHAS = 7, MAX_LETRAS = 260;
    const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " " };
    const paragrafos = (content || "").match(/<p>[\s\S]*?<\/p>/g) || [];
    const linhas = paragrafos.flatMap((p) => p.split(/<br\s*\/?>/))
      .map((l) => l.replace(/<[^>]+>/g, "")
        .replace(/&(\w+);/g, (tudo, nome) => ENTIDADES[nome] || tudo)
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(n))
        .replace(/\s+/g, " ").trim())
      .filter(Boolean);
    const saida = [];
    let letras = 0;
    for (const linha of linhas) {
      const cabe = letras + linha.length <= MAX_LETRAS;
      if (saida.length === MAX_LINHAS || (saida.length && !cabe)) break;
      // só a primeira pode ser cortada, e entre palavras
      saida.push(cabe ? linha : linha.slice(0, MAX_LETRAS).replace(/[\s,;:.]*\s\S*$/, "") + "…");
      letras += linha.length;
    }
    return saida;
  });

  // só os textos que têm foto de capa (os que aparecem na galeria)
  eleventyConfig.addFilter("comFoto", (articles) => (articles || []).filter((a) => a.data.hero_image));

  // os N primeiros itens
  eleventyConfig.addFilter("primeiros", (arr, n) => (arr || []).slice(0, n));

  // ── Collections ──────────────────────────────────────────────────────────

  // "articles" = todos os .md de /articles (a tag vem de articles/articles.11tydata.js),
  // menos os rascunhos (draft: true). Além de ordenar, grava em cada artigo
  // dados que os templates usam: frameNumber, prevArticle, nextArticle.
  eleventyConfig.addCollection("articles", function(collection) {
    // ordem decrescente: mais recente primeiro
    const articles = collection.getFilteredByTag("articles")
      .filter(a => !a.data.draft)
      .sort((a, b) => b.date - a.date);

    articles.forEach((article, i) => {
      // 001 = mais antigo, N = mais recente
      article.data.frameNumber = String(articles.length - i).padStart(3, "0");
      // prev = texto mais antigo, next = texto mais recente
      article.data.prevArticle = articles[i + 1] || null;
      article.data.nextArticle = articles[i - 1] || null;
    });

    return articles;
  });

  // ── Config ───────────────────────────────────────────────────────────────

  // siteBase: "" localmente, "/trombin" no GitHub Pages (via env var)
  const pathPrefix = process.env.ELEVENTY_PATH_PREFIX || "/";
  const siteBase   = pathPrefix.replace(/\/$/, ""); // remove a barra final
  eleventyConfig.addGlobalData("siteBase", siteBase);
  eleventyConfig.addGlobalData("siteUrl", "https://trombin.com.br");
  eleventyConfig.addGlobalData("anoAtual", new Date().getUTCFullYear());

  return {
    pathPrefix,                      // base do filtro | url nos templates
    templateFormats: ["njk", "md"],
    markdownTemplateEngine: false,   // {{ }} num texto é texto: não quebra o build
    htmlTemplateEngine: "njk",
    dir: {
      input: ".",
      output: "_site",
      includes: "_includes",         // base.njk (a moldura de todas as páginas)
      layouts: "_includes",          // article.njk, ensaio.njk
    },
  };
};
