// Prepara as fotos do site durante o build.
//
// Os originais ficam em img/ e nunca são alterados nem publicados. Para cada um
// são geradas, em .cache/fotos/ (copiada para _site/img/):
//   nome.jpg        até 1600px: endereço antigo da foto, usado também no compartilhamento
//   nome-480.webp   miniaturas no computador
//   nome-640.webp   miniaturas no celular
//   nome-960.webp   galeria
//   nome-1200.webp  foto principal no celular
//   nome-1600.webp  ampliações
// O navegador escolhe pela tela. Sem os tamanhos do meio, o celular baixa o
// seguinte: miniaturas de 490px vinham com 960px, e a página pesava o dobro.
// O sharp descarta os metadados (EXIF) na saída. É de propósito: várias fotos
// de celular guardam a localização GPS de onde foram tiradas.

const fs = require("fs");
const path = require("path");
const sharp = require("sharp");

const ORIGEM = "img";
const DESTINO = path.join(".cache", "fotos");
const LARGURAS = [480, 640, 960, 1200, 1600];

// "/img/x.jpg" → { w, h } do original, já com a rotação da câmera aplicada
const medidas = new Map();

// todos os .jpg/.png de img/, inclusive nas subpastas
function listar(pasta) {
  return fs.readdirSync(pasta, { withFileTypes: true }).flatMap((item) => {
    const caminho = path.join(pasta, item.name);
    if (item.isDirectory()) return listar(caminho);
    return /\.(jpe?g|png)$/i.test(item.name) ? [caminho] : [];
  });
}

// a saída existe e é mais nova que o original?
function emDia(saida, original) {
  return fs.existsSync(saida) && fs.statSync(saida).mtimeMs >= fs.statSync(original).mtimeMs;
}

async function preparar() {
  for (const original of listar(ORIGEM)) {
    const meta = await sharp(original).metadata();
    // orientação 5 a 8 = foto deitada no arquivo: largura e altura trocam
    const deitada = (meta.orientation || 1) >= 5;
    const w = deitada ? meta.height : meta.width;
    const h = deitada ? meta.width : meta.height;
    medidas.set("/" + original.split(path.sep).join("/"), { w, h });

    const base = path.join(DESTINO, path.relative(ORIGEM, original)).replace(/\.\w+$/, "");
    fs.mkdirSync(path.dirname(base), { recursive: true });

    // rotate() sem argumento endireita a foto conforme o EXIF antes de descartá-lo
    const reduzir = (largura) =>
      sharp(original).rotate().resize({ width: largura, withoutEnlargement: true });

    if (!emDia(`${base}.jpg`, original)) {
      await reduzir(1600).jpeg({ quality: 80, mozjpeg: true }).toFile(`${base}.jpg`);
    }
    for (const largura of LARGURAS) {
      const saida = `${base}-${largura}.webp`;
      if (!emDia(saida, original)) await reduzir(largura).webp({ quality: 78 }).toFile(saida);
    }
  }
}

// Dados de uma foto para os templates. Falha o build se o arquivo não existir:
// melhor um deploy vermelho do que uma foto quebrada no ar.
function dados(src) {
  const m = medidas.get(src);
  if (!m) throw new Error(`Foto não encontrada em img/: ${src}`);
  const base = src.replace(/\.\w+$/, "");
  return {
    w: m.w,
    h: m.h,
    grande: `${base}-1600.webp`,
    media: `${base}-960.webp`,
    // o número depois do endereço é a largura real (fotos pequenas não são ampliadas)
    srcset: LARGURAS.map((l) => `${base}-${l}.webp ${Math.min(l, m.w)}w`)
      .filter((item, i, todos) => todos.findIndex((t) => t.split(" ")[1] === item.split(" ")[1]) === i)
      .join(", "),
  };
}

module.exports = { preparar, dados, DESTINO };
