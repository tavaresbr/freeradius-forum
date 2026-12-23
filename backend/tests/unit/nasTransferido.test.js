// Sessoes antigas do IP de um equipamento transferido nao viram da empresa nova.
const test = require('node:test');
const assert = require('node:assert');
const { carregar } = require('../helpers/mocks');

const mod = (tem) => carregar('src/utils/nasTransferido.js', { extras: { 'src/utils/schemaCache.js': { temColuna: async () => tem, limparCache() {} } } });

test('com a coluna: so sessao iniciada depois da transferencia casa com o equipamento', async () => {
  const f = await mod(true).filtroNasPorData();
  assert.match(f, /m\.transferido_em IS NULL OR ra\.acctstarttime >= m\.transferido_em/);
});

test('sem a coluna (migration 085 pendente): filtro vazio, comportamento antigo', async () => {
  assert.equal(await mod(false).filtroNasPorData(), '');
});

test('aliases customizados', async () => {
  assert.match(await mod(true).filtroNasPorData('x', 'y'), /x\.transferido_em IS NULL OR y\.acctstarttime >= x\.transferido_em/);
});
