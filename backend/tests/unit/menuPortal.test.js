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
test("fundo do menu: tipo, cor, escurecer e imagem so no formato do upload", () => {
  const base = { botoes: [] };
  const r = sanitizarMenu({ ...base, fundo_tipo: "imagem", fundo_cor1: "#112233", fundo_escurecer: 40, fundo_imagem: "/uploads/logos/portal-fundo-3-1700000000000.png" }).config;
  assert.deepStrictEqual([r.fundo_tipo, r.fundo_cor1, r.fundo_escurecer, r.fundo_imagem], ["imagem", "#112233", 40, "/uploads/logos/portal-fundo-3-1700000000000.png"]);
  const ruim = sanitizarMenu({ ...base, fundo_tipo: "xx", fundo_cor1: "azul", fundo_escurecer: 99, fundo_imagem: "https://evil/x.png" }).config;
  assert.deepStrictEqual([ruim.fundo_tipo, ruim.fundo_cor1, ruim.fundo_escurecer, "fundo_imagem" in ruim], ["padrao", "#0F2533", 30, false]);
});
