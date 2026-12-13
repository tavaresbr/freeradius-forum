// syncConnectionLogs: empresa tambem pelo prefixo e<id>_ do username e CPF so quando e' CPF valido.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar } = require('../helpers/mocks');

function job(db) {
  return carregar('src/jobs/syncConnectionLogs.js', { db });
}

test('cpfDoUsername: so 11 digitos que sao CPF valido (com ou sem prefixo)', () => {
  const { cpfDoUsername } = job(criarDb());
  assert.strictEqual(cpfDoUsername('52998224725', null), '52998224725');
  assert.strictEqual(cpfDoUsername('e5_52998224725', null), '52998224725');
});

test('cpfDoUsername: telefone de 11 digitos (portal Lead) nao vira CPF', () => {
  const { cpfDoUsername } = job(criarDb());
  assert.strictEqual(cpfDoUsername('11987654321', null), null);
  assert.strictEqual(cpfDoUsername('e2_11987654321', null), null);
  assert.strictEqual(cpfDoUsername('e2_11987654321', '52998224725'), '52998224725'); // cai no lead por MAC
});

test('cpfDoUsername: e-mail/MAC/voucher e sequencia repetida nao viram CPF', () => {
  const { cpfDoUsername } = job(criarDb());
  assert.strictEqual(cpfDoUsername('joao52998224725@x.com', null), null);
  assert.strictEqual(cpfDoUsername('AA:BB:CC:DD:EE:FF', null), null);
  assert.strictEqual(cpfDoUsername('e1_voucher_ABCD2345', null), null);
  assert.strictEqual(cpfDoUsername('11111111111', null), null);
});

function fakeConn(rows) {
  const calls = [];
  return {
    calls,
    release() {},
    async execute(sql, params) {
      const s = String(sql).replace(/\s+/g, ' ').trim();
      calls.push({ sql: s, params: params || [] });
      if (/FROM connection_logs_sync/.test(s)) return [[{ id: 1, last_synced_at: '2026-01-01 00:00:00' }]];
      if (/FROM radacct ra/.test(s)) return [rows];
      return [{ affectedRows: 0 }];
    },
  };
}

const base = { calledstationid: null, mac: 'AA', ip_atribuido: '', nas_ip: '10.9.9.9', inicio_conexao: '2026-02-01 10:00:00', fim_conexao: null, sort_key: '2026-02-01 10:05:00' };

test('SQL resolve a empresa tambem pelo prefixo (validando que a empresa existe)', async () => {
  const conn = fakeConn([]);
  const db = criarDb(); db.getConnection = async () => conn;
  await job(db)();
  const q = conn.calls.find((c) => /FROM radacct ra/.test(c.sql));
  assert.match(q.sql, /LEFT JOIN empresas ep/);
  assert.match(q.sql, /COALESCE\(m\.empresa_id, ru\.empresa_id, ep\.id, lm\.empresa_id, apm\.empresa_id\) AS empresa_id/);
  assert.match(q.sql, /ll\.empresa_id = COALESCE\(m\.empresa_id, ru\.empresa_id, ep\.id, lm\.empresa_id, apm\.empresa_id\)/);
});

test('linha sem empresa resolvida e' + " ignorada com aviso; resolvida e gravada com CPF so se valido", async () => {
  const rows = [
    { ...base, acctuniqueid: 'a', username: 'e5_11987654321', empresa_id: 5, lead_cpf: null },
    { ...base, acctuniqueid: 'b', username: 'e5_52998224725', empresa_id: 5, lead_cpf: null },
    { ...base, acctuniqueid: 'c', username: 'orfao', empresa_id: null, lead_cpf: null },
  ];
  const conn = fakeConn(rows);
  const db = criarDb(); db.getConnection = async () => conn;
  const avisos = []; const w = console.warn; const l = console.log; console.warn = (m) => avisos.push(m); console.log = () => {};
  let r;
  try { r = await job(db)(); } finally { console.warn = w; console.log = l; }
  assert.strictEqual(r.synced, 2);
  assert.strictEqual(r.ignored, 1);
  assert.ok(avisos.some((a) => /sem empresa identificavel.*c/.test(a)));
  const ins = conn.calls.filter((c) => /INSERT INTO connection_logs/.test(c.sql));
  assert.strictEqual(ins[0].params[3], null);            // telefone: CPF NULL
  assert.strictEqual(ins[1].params[3], '52998224725');   // CPF valido
});

test('ultimo recurso: empresa pelo MAC so quando UMA empresa tem lead com ele (ordem das outras formas intacta)', async () => {
  const conn = fakeConn([]);
  const db = criarDb(); db.getConnection = async () => conn;
  await job(db)();
  const q = conn.calls.find((c) => /FROM radacct ra/.test(c.sql));
  assert.match(q.sql, /COALESCE\(m\.empresa_id, ru\.empresa_id, ep\.id, lm\.empresa_id, apm\.empresa_id\) AS empresa_id/);
  assert.match(q.sql, /HAVING COUNT\(DISTINCT empresa_id\) = 1/);
  assert.match(q.sql, /ll\.empresa_id = COALESCE\(m\.empresa_id, ru\.empresa_id, ep\.id, lm\.empresa_id, apm\.empresa_id\)/);
  assert.match(q.sql, /UPPER\(REPLACE\(REPLACE\(ra\.callingstationid/);
  // lm vem depois das formas anteriores no COALESCE (nunca antes)
  assert.ok(q.sql.indexOf('ep.id, lm.empresa_id') > q.sql.indexOf('m.empresa_id, ru.empresa_id'));
});

test('ultimissimo recurso: AP do Called-Station-Id so se o MAC do AP esta no catalogo de UMA empresa', async () => {
  const conn = fakeConn([]);
  const db = criarDb(); db.getConnection = async () => conn;
  await job(db)();
  const q = conn.calls.find((c) => /FROM radacct ra/.test(c.sql));
  assert.match(q.sql, /FROM access_points[\s\S]*?HAVING COUNT\(DISTINCT empresa_id\) = 1\s*\) apm ON/);
  // so com MAC no inicio (MikroTik manda nome do hotspot server: sem chave), comparado normalizado
  assert.match(q.sql, /ra\.calledstationid COLLATE utf8mb4_unicode_ci REGEXP '\^\[0-9A-Fa-f\]\{2\}/);
  assert.match(q.sql, /apm\.mac_norm = UPPER\(REPLACE\(REPLACE\(LEFT\(ra\.calledstationid, 17\)/);
  // AP e' o ULTIMO termo (depois do MAC de lead)
  assert.ok(q.sql.indexOf('lm.empresa_id, apm.empresa_id') > q.sql.indexOf('ep.id, lm.empresa_id'));
  assert.match(q.sql, /COALESCE\([^)]*lm\.empresa_id, apm\.empresa_id\) AS empresa_id/);
});
