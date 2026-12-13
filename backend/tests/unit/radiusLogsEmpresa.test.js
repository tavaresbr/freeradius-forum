// radiusLogsController: a empresa NAO depende so de radius_users (acesso apagado nao some do historico) e o isolamento nao afrouxa.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const ctl = (db) => carregar('src/controllers/radiusLogsController.js', { db, extras: { 'src/utils/apInfo.js': { parseCalledStationId: () => ({ apMac: null, ssid: null }) } } });

test('listarLogs: nao usa INNER JOIN com radius_users; empresa por NAS-IP, dono do username ou prefixo e<id>_', async () => {
  const db = criarDb(async (sql) => (/COUNT\(\*\)/.test(sql) ? [[{ total: 0 }]] : [[]]));
  const res = criarRes();
  await ctl(db).listarLogs(criarReq({ empresa_id: 7, query: {} }), res);
  assert.strictEqual(res.statusCode, 200);
  const dados = db.calls.find((c) => /FROM radacct ra/.test(c.sql) && !/COUNT/.test(c.sql));
  assert.ok(!/INNER JOIN radius_users/.test(dados.sql));
  assert.match(dados.sql, /LEFT JOIN mikrotiks m ON m\.ip/);
  assert.match(dados.sql, /LEFT JOIN radius_users ru ON ru\.username/);
  assert.match(dados.sql, /COALESCE\(m\.empresa_id, ru\.empresa_id, IF\(BINARY LEFT\(ra\.username, \?\) = \?, \?, NULL\)\) = \?/);
  // placeholders: tamanho do prefixo, prefixo, id, id (nunca interpolados no SQL)
  assert.deepStrictEqual(dados.params.slice(0, 4), [3, 'e7_', 7, 7]);
  assert.ok(!/e7_/.test(dados.sql));
});

test('listarLogs: contagem usa o mesmo criterio de empresa e filtros viram placeholders', async () => {
  const db = criarDb(async (sql) => (/COUNT\(\*\)/.test(sql) ? [[{ total: 2 }]] : [[]]));
  await ctl(db).listarLogs(criarReq({ empresa_id: 12, query: { username: "x' OR 1=1 --", mac: 'AA' } }), criarRes());
  const cont = db.calls.find((c) => /COUNT\(\*\)/.test(c.sql));
  assert.match(cont.sql, /COALESCE\(m\.empresa_id, ru\.empresa_id/);
  assert.ok(!/OR 1=1/.test(cont.sql));
  assert.deepStrictEqual(cont.params, [4, 'e12_', 12, 12, "%x' OR 1=1 --%", '%AA%']);
});

test('exportarCSV: mesmo criterio de empresa, sem INNER JOIN', async () => {
  const db = criarDb(async () => [[]]);
  const res = criarRes();
  await ctl(db).exportarCSV(criarReq({ empresa_id: 3, query: {} }), res);
  const c = db.calls.find((x) => /FROM radacct ra/.test(x.sql));
  assert.ok(!/INNER JOIN radius_users/.test(c.sql));
  assert.deepStrictEqual(c.params.slice(0, 4), [3, 'e3_', 3, 3]);
  assert.match(res.headers['Content-Type'], /text\/csv/);
});
