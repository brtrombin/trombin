// Garante que nenhuma foto suba para o GitHub com a localização de onde foi tirada.
//
//   commit     (hook pre-commit)  limpa as fotos que estão no commit
//   push       (hook pre-push)    barra o envio se alguma foto não estiver limpa
//   verificar  (GitHub Actions)   confere todas as fotos do repositório
//
// Não procura o GPS para apagar: remonta o arquivo só com o que está na lista
// do que pode ficar (imagem, perfil de cor, orientação, câmera, data e
// exposição). Procurar não basta: ao compartilhar "sem localização", o iPhone
// apaga o índice do GPS mas deixa as coordenadas soltas no meio do arquivo.
//
// A imagem em si é copiada byte a byte, sem recompressão. Não usa pacotes do
// npm, para funcionar mesmo antes do "npm install".
//
// Os hooks ficam em .githooks/ e são ligados pelo "npm install" (ver "prepare"
// no package.json).

const fs = require("fs");
const { execFileSync } = require("child_process");

const git = (args, opcoes = {}) => execFileSync("git", args, { maxBuffer: 1 << 30, ...opcoes });
const lista = (saida) => saida.toString().split("\0").filter(Boolean);

// ══ EXIF: só o que pode ficar ════════════════════════════════════════════════
// tag → [tipo, nome]. Tipos: 2 = texto, 3 = número curto, 5 = fração.
const PRINCIPAL = {
  0x010f: [2, "marca"], 0x0110: [2, "modelo"], 0x0112: [3, "orientação"],
};
const EXPOSICAO = {
  0x829a: [5, "velocidade"], 0x829d: [5, "abertura"], 0x8827: [3, "ISO"],
  0x9003: [2, "data"], 0x920a: [5, "distância focal"], 0xa001: [3, "espaço de cor"],
  0xa434: [2, "lente"],
};
const TAG_EXPOSICAO = 0x8769; // entrada que aponta para a segunda lista

// Lê de um bloco EXIF as tags permitidas: { principal: Map, exposicao: Map }
function lerExif(t) {
  const le = t.toString("latin1", 0, 2) === "II";
  const u16 = (o) => (le ? t.readUInt16LE(o) : t.readUInt16BE(o));
  const u32 = (o) => (le ? t.readUInt32LE(o) : t.readUInt32BE(o));

  function lerLista(inicio, permitidas) {
    const valores = new Map();
    let exposicao = 0;
    const total = u16(inicio);
    for (let i = 0; i < total; i++) {
      const e = inicio + 2 + 12 * i;
      const tag = u16(e), tipo = u16(e + 2), n = u32(e + 4);
      if (tag === TAG_EXPOSICAO) exposicao = u32(e + 8);
      if (!permitidas[tag] || permitidas[tag][0] !== tipo) continue;
      if (tipo === 3) valores.set(tag, u16(e + 8));
      if (tipo === 5 && n === 1) valores.set(tag, [u32(u32(e + 8)), u32(u32(e + 8) + 4)]);
      if (tipo === 2) {
        const o = n > 4 ? u32(e + 8) : e + 8;
        const texto = t.toString("latin1", o, o + Math.min(n, 64)).split("\0")[0].replace(/[^\x20-\x7e]/g, "").trim();
        if (texto) valores.set(tag, texto);
      }
    }
    return { valores, exposicao };
  }

  const vazio = { principal: new Map(), exposicao: new Map() };
  try {
    const p = lerLista(u32(4), PRINCIPAL);
    const x = p.exposicao ? lerLista(p.exposicao, EXPOSICAO).valores : new Map();
    return { principal: p.valores, exposicao: x };
  } catch {
    return vazio; // EXIF corrompido: não aproveita nada
  }
}

// Monta um bloco EXIF novo, do zero, só com os valores lidos acima
function escreverExif({ principal, exposicao }) {
  if (!principal.size && !exposicao.size) return null;

  // uma lista de entradas, seguida dos valores que não cabem nela
  function montar(valores, permitidas, inicio) {
    const tags = [...valores.keys()].sort((a, b) => a - b);
    const entradas = Buffer.alloc(2 + 12 * tags.length + 4);
    entradas.writeUInt16LE(tags.length, 0);
    const soltos = [];
    let fim = inicio + entradas.length;
    tags.forEach((tag, i) => {
      const e = 2 + 12 * i;
      const v = valores.get(tag);
      const tipo = tag === TAG_EXPOSICAO ? 4 : permitidas[tag][0];
      entradas.writeUInt16LE(tag, e);
      entradas.writeUInt16LE(tipo, e + 2);
      let dado;
      if (tipo === 2) dado = Buffer.from(v + "\0", "latin1");
      else if (tipo === 5) { dado = Buffer.alloc(8); dado.writeUInt32LE(v[0], 0); dado.writeUInt32LE(v[1], 4); }
      else { dado = Buffer.alloc(4); dado.writeUInt32LE(v, 0); }
      entradas.writeUInt32LE(tipo === 2 ? dado.length : 1, e + 4);
      if (dado.length <= 4) { dado.copy(entradas, e + 8); return; }
      if (dado.length % 2) dado = Buffer.concat([dado, Buffer.alloc(1)]);
      entradas.writeUInt32LE(fim, e + 8);
      soltos.push(dado);
      fim += dado.length;
    });
    return Buffer.concat([entradas, ...soltos]);
  }

  const cabeca = Buffer.from("II*\0\x08\0\0\0", "latin1");
  const p = new Map(principal);
  if (exposicao.size) {
    p.set(TAG_EXPOSICAO, 0); // reserva o lugar para saber o tamanho da primeira lista
    p.set(TAG_EXPOSICAO, 8 + montar(p, PRINCIPAL, 8).length);
  }
  const primeira = montar(p, PRINCIPAL, 8);
  const segunda = exposicao.size ? montar(exposicao, EXPOSICAO, 8 + primeira.length) : Buffer.alloc(0);
  const corpo = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), cabeca, primeira, segunda]);
  const marca = Buffer.from([0xff, 0xe1, 0, 0]);
  marca.writeUInt16BE(corpo.length + 2, 2);
  return Buffer.concat([marca, corpo]);
}

// ══ Remontagem dos arquivos ══════════════════════════════════════════════════

// JPG: uma sequência de segmentos "FF tipo tamanho conteúdo"
function remontarJpg(b) {
  const partes = [];
  let exif = null;
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) throw new Error("JPG fora do padrão");
    while (b[i + 1] === 0xff) i++; // bytes de enchimento
    const tipo = b[i + 1];
    if (tipo === 0xd9) break; // fim da imagem: o que vier depois (miniaturas, HDR) sai
    const fim = i + 2 + b.readUInt16BE(i + 2);
    const segmento = b.subarray(i, fim);
    const comeca = (texto) => segmento.toString("latin1", 4, 4 + texto.length) === texto;

    if (tipo === 0xda) {
      // dados da imagem: vão até o próximo marcador de verdade
      let f = fim;
      while (f < b.length && !(b[f] === 0xff && b[f + 1] !== 0 && !(b[f + 1] >= 0xd0 && b[f + 1] <= 0xd7))) f++;
      if (f >= b.length) throw new Error("JPG incompleto");
      partes.push(b.subarray(i, f));
      i = f;
      continue;
    }
    if (tipo === 0xe1 && comeca("Exif\0\0")) {
      exif = exif || escreverExif(lerExif(segmento.subarray(10)));
    } else if (
      !((tipo >= 0xe0 && tipo <= 0xef) || tipo === 0xfe) // faz parte da imagem
      || (tipo === 0xe0 && comeca("JFIF\0"))
      || (tipo === 0xe2 && comeca("ICC_PROFILE\0")) // perfil de cor
      || (tipo === 0xee && comeca("Adobe"))         // como as cores foram gravadas
    ) {
      partes.push(segmento);
    }
    i = fim;
  }
  // o JFIF, quando existe, precisa ser o primeiro; o EXIF vem logo depois
  const jfif = partes.length && partes[0][1] === 0xe0 ? [partes.shift()] : [];
  return Buffer.concat([b.subarray(0, 2), ...jfif, ...(exif ? [exif] : []), ...partes, Buffer.from([0xff, 0xd9])]);
}

// PNG: uma sequência de blocos "tamanho tipo conteúdo soma"
function remontarPng(b) {
  const partes = [b.subarray(0, 8)];
  for (let i = 8; i < b.length;) {
    const fim = i + 12 + b.readUInt32BE(i);
    const tipo = b.toString("latin1", i + 4, i + 8);
    if (!["eXIf", "iTXt", "tEXt", "zTXt", "tIME"].includes(tipo)) partes.push(b.subarray(i, fim));
    i = fim;
    if (tipo === "IEND") break;
  }
  return Buffer.concat(partes);
}

// Outros formatos não são remontados: só passam se não tiverem metadado nenhum
const OUTROS = /\.(webp|hei[cf]|avif|tiff?|dng|mov|mp4|m4v)$/i;
const SINAIS = /Exif|EXIF|XMP |\xa9xyz|quicktime\.location|II\*\0|MM\0\*/;

const ehMidia = (nome) => /\.(jpe?g|png)$/i.test(nome) || OUTROS.test(nome);

// Devolve o arquivo limpo, ou null se não der para garantir.
// Decide pelo conteúdo: um JPG com nome .png é tratado como JPG.
function limpar(b) {
  try {
    if (b[0] === 0xff && b[1] === 0xd8) return remontarJpg(b);
    if (b.toString("latin1", 1, 4) === "PNG") return remontarPng(b);
  } catch {
    return null;
  }
  return SINAIS.test(b.toString("latin1")) ? null : b;
}

// limpa = remontar não muda nada
function estaLimpa(b) {
  const r = limpar(b);
  return r !== null && r.equals(b);
}

// ══ Hook pre-commit ══════════════════════════════════════════════════════════
function noCommit() {
  const presas = [];
  for (const nome of lista(git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]))) {
    if (!ehMidia(nome)) continue;
    const atual = git(["cat-file", "blob", `:${nome}`]);
    const limpa = limpar(atual);
    if (!limpa) { presas.push(nome); continue; }
    if (limpa.equals(atual)) continue;

    // troca a versão que vai no commit…
    const sha = git(["hash-object", "-w", "--stdin"], { input: limpa }).toString().trim();
    const modo = git(["ls-files", "-s", "--", `:(literal)${nome}`]).toString().split(" ")[0];
    git(["update-index", "--cacheinfo", `${modo},${sha},${nome}`]);
    // …e o arquivo da pasta, se ele ainda for o mesmo que estava no commit
    if (fs.existsSync(nome) && fs.readFileSync(nome).equals(atual)) fs.writeFileSync(nome, limpa);
    console.error(`foto limpa, sem localização: ${nome}`);
  }
  if (presas.length) {
    console.error("\nCommit barrado: não consigo garantir que estes arquivos estejam sem localização:");
    presas.forEach((n) => console.error(`  ${n}`));
    console.error("Exporte como JPG e tente de novo.");
    process.exit(1);
  }
}

// ══ Hook pre-push ════════════════════════════════════════════════════════════
// Confere todo arquivo que o GitHub ainda não tem, inclusive em commits antigos
// ou feitos sem o hook de cima. O git informa na entrada o que será enviado:
// "<ref local> <commit local> <ref remota> <commit remoto>", uma por linha.
function noPush(remoto) {
  const presas = new Set();
  for (const linha of fs.readFileSync(0, "utf8").split("\n").filter(Boolean)) {
    const commit = linha.split(" ")[1];
    if (/^0+$/.test(commit)) continue; // apagar uma branch não envia nada
    const objetos = git(["rev-list", "--objects", commit, "--not", `--remotes=${remoto}`]).toString();
    for (const item of objetos.split("\n")) {
      const espaco = item.indexOf(" ");
      const nome = espaco > 0 ? item.slice(espaco + 1) : "";
      if (ehMidia(nome) && !estaLimpa(git(["cat-file", "blob", item.slice(0, espaco)]))) presas.add(nome);
    }
  }
  if (presas.size) {
    console.error("\nEnvio barrado: há fotos que podem ter localização nos commits:");
    presas.forEach((n) => console.error(`  ${n}`));
    console.error("Nada foi para o GitHub. Refaça o commit dessas fotos para elas serem limpas.");
    process.exit(1);
  }
}

// ══ Conferência geral ════════════════════════════════════════════════════════
function verificar() {
  const fotos = lista(git(["ls-files", "-z"])).filter((n) => ehMidia(n) && fs.existsSync(n));
  const sujas = fotos.filter((n) => !estaLimpa(fs.readFileSync(n)));
  if (sujas.length) {
    console.error("Fotos que podem ter localização no repositório:");
    sujas.forEach((n) => console.error(`  ${n}`));
    process.exit(1);
  }
  console.log(`${fotos.length} fotos conferidas, todas limpas.`);
}

module.exports = { limpar, estaLimpa };

if (require.main === module) {
  const [modo, remoto] = process.argv.slice(2);
  if (modo === "commit") noCommit();
  else if (modo === "push") noPush(remoto);
  else if (modo === "verificar") verificar();
  else { console.error("uso: node scripts/sem-gps.js commit|push|verificar"); process.exit(2); }
}
