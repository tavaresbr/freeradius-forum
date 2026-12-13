// limpaSessoesOrfas: 15 min so para NAS MikroTik (interim de 5 min); demais NAS so passam por 24 h.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar } = require('../helpers/mocks');

test('limites: MikroTik 15 min, os demais 24 h, via placeholders', async () => {
  const db = criarDb(async () => [{ affectedRows: 2 }]);
  const job = carregar('src/jobs/limpaSessoesOrfas.js', { db });
  const log = console.log; console.log = () => {};
  let r;
  try { r = await job(); } finally { console.log = log; }
  assert.deepStrictEqual(r, { closed: 2 });
  const c = db.calls[0];
  assert.match(c.sql, /UPDATE radacct/);
  assert.match(c.sql, /m\.tipo = 'mikrotik'/);
  assert.match(c.sql, /acctupdatetime < NOW\(\) - INTERVAL \? MINUTE/);
  assert.match(c.sql, /OR acctupdatetime < NOW\(\) - INTERVAL \? HOUR/);
  assert.ok(!/INTERVAL 15 MINUTE/.test(c.sql));
  assert.deepStrictEqual(c.params, [15, 24]);
  assert.strictEqual(job.LIMITE_MIKROTIK_MIN, 15);
  assert.strictEqual(job.LIMITE_OUTROS_HORAS, 24);
});

test('so fecha sessao ABERTA', async () => {
  const db = criarDb(async () => [{ affectedRows: 0 }]);
  await carregar('src/jobs/limpaSessoesOrfas.js', { db })();
  assert.match(db.calls[0].sql, /WHERE acctstoptime IS NULL/);
});
