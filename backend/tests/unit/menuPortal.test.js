const test = require("node:test");
const assert = require("node:assert");
const { sanitizarMenu, botoesPublicos, MAX_BOTOES } = require("../../src/utils/menuPortal");

test("limpa e normaliza a configuração", () => {
  const r = sanitizarMenu({ titulo: "  Oi \n", cor_fundo_1: "azul", botoes: [{ rotulo: " Grátis ", portal_destino_id: "3", icone: "xx", cor: "#00A28F" }] });
  assert.strictEqual(r.erro, undefined);
  assert.strictEqual(r.config.titulo, "Oi");
  assert.strictEqual(r.config.cor_fundo_1, "#0F2533");
  assert.deepStrictEqual(r.config.botoes[0], { rotulo: "Grátis", descricao: "", icone: "estrela", cor: "#00A28F", ativo: true, portal_destino_id: 3 });
});
test("recusa botão sem texto, sem destino e excesso de botões", () => {
  assert.ok(sanitizarMenu({ botoes: [{ rotulo: "", portal_destino_id: 1 }] }).erro);
  assert.ok(sanitizarMenu({ botoes: [{ rotulo: "A" }] }).erro);
  assert.ok(sanitizarMenu({ botoes: Array(MAX_BOTOES + 1).fill({ rotulo: "A", portal_destino_id: 1 }) }).erro);
  assert.ok(sanitizarMenu(null).erro);
});
test("público: só botões ligados com destino existente", () => {
  const botoes = [
    { rotulo: "A", icone: "wifi", cor: "#0B6BFF", ativo: true, portal_destino_id: 1 },
    { rotulo: "B", icone: "wifi", cor: "#0B6BFF", ativo: false, portal_destino_id: 1 },
    { rotulo: "C", icone: "wifi", cor: "#0B6BFF", ativo: true, portal_destino_id: 9 },
  ];
  const r = botoesPublicos(botoes, { 1: { id: 1, url_redirect: "/planos-cliente" } });
  assert.deepStrictEqual(r, [{ rotulo: "A", descricao: "", icone: "wifi", cor: "#0B6BFF", url: "/planos-cliente", portal_id: 1 }]);
});
