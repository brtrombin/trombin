// Comportamento do site. Nada aqui é obrigatório para ler: sem JavaScript os
// quadros continuam sendo links e as fotos abrem sozinhas na mesma aba.

// ── Textos lidos ─────────────────────────────────────────────────────────
// Guarda, só no navegador de quem lê, os slugs dos textos lidos até o fim.
const CHAVE = "trombin:lidos";
function lerLidos() {
  // navegação privada pode bloquear o localStorage: aí ninguém está "lido"
  try { return new Set(JSON.parse(localStorage.getItem(CHAVE) || "[]")); }
  catch { return new Set(); }
}

// na página do texto: o fim apareceu na tela → marca como lido
const texto = document.querySelector("[data-texto]");
const fim = document.getElementById("fim-do-texto");
if (texto && fim) {
  new IntersectionObserver((entradas, observador) => {
    if (!entradas[0].isIntersecting) return;
    const lidos = lerLidos().add(texto.dataset.texto);
    try { localStorage.setItem(CHAVE, JSON.stringify([...lidos])); } catch {}
    observador.disconnect();
  }).observe(fim);
}

// na folha de contato: circula os lidos. pageshow também roda quando a pessoa
// volta pelo botão "voltar", e aí o texto recém-lido já aparece circulado.
const folha = document.getElementById("folha");
if (folha) {
  window.addEventListener("pageshow", () => {
    const lidos = lerLidos();
    let algum = false;
    folha.querySelectorAll(".quadro").forEach((q) => {
      const lido = lidos.has(q.dataset.slug);
      q.classList.toggle("lido", lido);
      algum = algum || lido;
    });
    document.getElementById("aviso-lidos").hidden = !algum;
  });
}

// ── Tira da página inicial ───────────────────────────────────────────────
// Primeiro clique num quadro troca a ampliação; clicar no quadro que já está
// escolhido abre o texto. Ctrl/Cmd+clique segue abrindo em outra aba.
const tira = document.getElementById("tira");
if (tira) {
  const quadros = [...tira.querySelectorAll(".quadro")];
  const escolher = (i) => {
    quadros.forEach((q, n) => {
      q.classList.toggle("escolhido", n === i);
      if (n === i) q.setAttribute("aria-current", "true");
      else q.removeAttribute("aria-current");
      document.getElementById("ampliacao-" + n).hidden = n !== i;
    });
  };
  quadros.forEach((q, i) => q.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || q.classList.contains("escolhido")) return;
    e.preventDefault();
    escolher(i);
  }));
  escolher(0);
}

// ── Filtro por tema ──────────────────────────────────────────────────────
// Na folha de contato os outros quadros só apagam (a folha continua inteira);
// na galeria (data-esconde) as outras fotos saem da página.
document.querySelectorAll(".filtros").forEach((barra) => {
  const alvo = document.getElementById(barra.dataset.alvo);
  const itens = [...alvo.querySelectorAll("[data-temas]")];

  function filtrar(tema) {
    barra.querySelectorAll("button").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.tema === tema)));
    itens.forEach((item) => {
      const fora = !!tema && !item.dataset.temas.split("|").includes(tema);
      if ("esconde" in alvo.dataset) item.hidden = fora;
      else item.classList.toggle("apagado", fora);
    });
  }

  barra.addEventListener("click", (e) => {
    const botao = e.target.closest("button");
    if (botao) filtrar(botao.dataset.tema);
  });

  // ?tema= vem das etiquetas dos textos; ?theme= é o formato dos links antigos
  const busca = new URLSearchParams(location.search);
  const pedido = busca.get("tema") || busca.get("theme");
  if (pedido && itens.some((i) => i.dataset.temas.split("|").includes(pedido))) {
    // temas raros não têm botão na barra: cria um para mostrar o que está ativo
    if (![...barra.querySelectorAll("button")].some((b) => b.dataset.tema === pedido)) {
      const novo = document.createElement("button");
      novo.type = "button";
      novo.dataset.tema = pedido;
      novo.textContent = pedido;
      barra.append(novo);
    }
    filtrar(pedido);
    // no celular a barra rola para o lado: traz o tema ativo para a vista
    const ativo = barra.querySelector('[aria-pressed="true"]');
    barra.scrollLeft = ativo.offsetLeft - barra.offsetLeft - 20;
  }
});

// ── Visor de fotos ───────────────────────────────────────────────────────
// <dialog> já cuida do Esc e de prender o foco dentro do visor.
const visor = document.getElementById("visor");
if (visor) {
  const el = (id) => document.getElementById("visor-" + id);
  let lista = []; // fotos visíveis no momento em que o visor abriu
  let atual = 0;

  function mostrar(i) {
    atual = (i + lista.length) % lista.length; // depois da última volta à primeira
    const a = lista[atual];
    el("foto").src = a.href;
    el("foto").alt = a.dataset.titulo || "";
    el("titulo").textContent = a.dataset.titulo || "";
    el("link").hidden = !a.dataset.link;
    if (a.dataset.link) el("link").href = a.dataset.link;
    el("conta").textContent = `${atual + 1} de ${lista.length}`;
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-foto]");
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    lista = [...document.querySelectorAll("a[data-foto]:not([hidden])")];
    mostrar(lista.indexOf(a));
    visor.showModal();
  });

  el("antes").addEventListener("click", () => mostrar(atual - 1));
  el("depois").addEventListener("click", () => mostrar(atual + 1));
  el("fechar").addEventListener("click", () => visor.close());
  visor.addEventListener("click", (e) => { if (e.target === visor) visor.close(); });
  visor.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") mostrar(atual - 1);
    if (e.key === "ArrowRight") mostrar(atual + 1);
  });
}
