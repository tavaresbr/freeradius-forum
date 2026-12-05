const test = require('node:test');
const assert = require('node:assert');
const { validarConfigVisual, corValida } = require('../../src/utils/portalConfigVisual');

test('aceita cores hex e textos normais', () => {
  const r = validarConfigVisual({ cor_fundo_1: '#075985', cor_fundo_2: '#172554', cor_botao: '#3B82F6', titulo: 'Oi' });
  assert.strictEqual(r.ok, true);
});
test('recusa cor fora do formato #RRGGBB', () => {
  for (const c of ['red', '#fff', 'url(x)', '#12345g']) {
    assert.strictEqual(validarConfigVisual({ cor_botao: c }).ok, false, c);
  }
});
test('recusa texto gigante, array e JSON enorme', () => {
  assert.strictEqual(validarConfigVisual({ titulo: 'a'.repeat(2001) }).ok, false);
  assert.strictEqual(validarConfigVisual([]).ok, false);
  const grande = {}; for (let i = 0; i < 300; i++) grande['k' + i] = 'x'.repeat(1000);
  assert.strictEqual(validarConfigVisual(grande).ok, false);
});
test('corValida', () => {
  assert.strictEqual(corValida('#0f111a'), true);
  assert.strictEqual(corValida('0f111a'), false);
});

test('raio_borda: inteiro 0-32; fonte: so da lista', () => {
  const { estiloSeguro, FONTES } = require('../../src/utils/portalConfigVisual');
  assert.strictEqual(validarConfigVisual({ raio_borda: 0, fonte: 'serif' }).ok, true);
  assert.strictEqual(validarConfigVisual({ raio_borda: 32 }).ok, true);
  for (const r of [-1, 33, 1.5, '12', 'x']) assert.strictEqual(validarConfigVisual({ raio_borda: r }).ok, false, String(r));
  for (const f of ['Comic Sans', 'url(x)', '"; }', 1]) assert.strictEqual(validarConfigVisual({ fonte: f }).ok, false, String(f));
  assert.ok(FONTES.includes('padrao'));
  const c = estiloSeguro({ raio_borda: 99, fonte: 'evil', titulo: 'ok' });
  assert.deepStrictEqual(c, { titulo: 'ok' });
});
