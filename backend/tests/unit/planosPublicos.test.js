// GET /api/planos-publicos: exige equipamento ou empresa existente (nunca lista planos de todas as empresas).
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

function montar() {
  const db = criarDb(async (sql) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ empresa_id: 5 }]];
    if (/FROM empresas WHERE id/.test(sql)) return [[{ id: 5 }]];
    if (/FROM planos/.test(sql)) return [[{ id: 1, nome: 'Plano 1h' }]];
    return undefined;
  });
  return { db, mod: carregar('src/controllers/planPublicController.js', { db }) };
}
const listar = async (mod, query) => { const res = criarRes(); await mod.listarPlanosPublicos(criarReq({ query }), res); return res; };

test('planos-publicos sem mikrotik_id nem empresa_id => 400 e nenhuma consulta de planos', async () => {
  const { db, mod } = montar();
  const r = await listar(mod, {});
  assert.strictEqual(r.statusCode, 400);
  assert.ok(!db.calls.some((c) => /FROM planos/.test(c.sql)));
});

test('planos-publicos com id inexistente ou malformado => 400', async () => {
  const vazio = criarDb(async () => [[]]);
  const mod = carregar('src/controllers/planPublicController.js', { db: vazio });
  assert.strictEqual((await listar(mod, { mikrotik_id: '99' })).statusCode, 400);
  assert.strictEqual((await listar(mod, { empresa_id: '99' })).statusCode, 400);
  const { mod: m2 } = montar();
  assert.strictEqual((await listar(m2, { empresa_id: '1 OR 1=1' })).statusCode, 400);
});

test('planos-publicos com equipamento/empresa validos filtra por empresa e exclui LGPD/Lead', async () => {
  const { db, mod } = montar();
  const r = await listar(mod, { mikrotik_id: '3' });
  assert.deepStrictEqual(r.body, [{ id: 1, nome: 'Plano 1h' }]);
  const q = db.calls.find((c) => /FROM planos/.test(c.sql));
  assert.match(q.sql, /empresa_id = \?/);
  assert.deepStrictEqual(q.params, ['lead', 'lgpd', 3, 5]);
  const r2 = await listar(mod, { empresa_id: '5' });
  assert.strictEqual(r2.statusCode, 200);
});
