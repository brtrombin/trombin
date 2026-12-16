// Valores padrão de todo .md desta pasta (o front matter de cada texto vence).
//
// draft: true por segurança: um texto só vai ao ar se disser "draft: false".
// O permalink calculado abaixo garante isso: sem ele, o rascunho sumia das
// listas mas a página continuava sendo gerada e abria por quem tivesse o link.
module.exports = {
  tags: "articles",
  layout: "article.njk",
  draft: true,
  eleventyComputed: {
    permalink: (data) => (data.draft ? false : data.permalink),
  },
};
