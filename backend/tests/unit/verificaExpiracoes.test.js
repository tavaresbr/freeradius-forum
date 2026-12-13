// verificaExpiracoes: marca por id; so remove o acesso sem outro pagamento vigente e sem saldo no RADIUS.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar } = require('../helpers/mocks');

function montar({ vigente = false, saldo = false, expirados }) {
  const removidos = [];
  const db = criarDb(async (sql) => {
    if (/FROM pagamentos p WHERE p\.expira_em/.test(sql)) return [expirados || [{ id: 10, mac: 'AA:BB', empresa_id: 4, cpf: '529.982.247-25' }]];
    if (/SELECT id FROM pagamentos/.test(sql)) return [vigente ? [{ id: 11 }] : []];
    if (/SELECT DISTINCT rc\.username FROM radcheck rc JOIN radacct/.test(sql)) return [[{ username: 'e4_extra' }]];
    return [[]];
  });
  const job = carregar('src/jobs/verificaExpiracoes.js', {
    db,
    extras: {
      'src/controllers/mikrotikAPIController.js': { removerUsuarioPorMac: async (...a) => { removidos.push(a); return { success: true }; } },
      'src/utils/leadUtils.js': { verificarSaldoRadius: async (u) => ({ existe: true, temSaldo: saldo && u === 'e4_extra' }) },
    },
  });
  return { job, db, removidos };
}
const quieto = async (f) => { const l = console.log; console.log = () => {}; try { return await f(); } finally { console.log = l; } };

test('sem outro pagamento nem saldo: remove o acesso e marca expirado POR ID', async () => {
  const { job, db, removidos } = montar({});
  const r = await quieto(() => job());
  assert.deepStrictEqual(removidos, [['AA:BB', true, 4]]);
  assert.strictEqual(r.removidos, 1);
  const up = db.calls.find((c) => /UPDATE pagamentos SET status = 'expirado'/.test(c.sql));
  assert.match(up.sql, /WHERE id = \?/);
  assert.deepStrictEqual(up.params, [10]);
});

test('cliente comprou de novo (outro approved vigente): NAO remove o acesso, so marca o antigo', async () => {
  const { job, db, removidos } = montar({ vigente: true });
  const r = await quieto(() => job());
  assert.deepStrictEqual(removidos, []);
  assert.strictEqual(r.poupados, 1);
  assert.ok(db.calls.some((c) => /UPDATE pagamentos SET status = 'expirado'/.test(c.sql) && c.params[0] === 10));
  const q = db.calls.find((c) => /SELECT id FROM pagamentos/.test(c.sql));
  assert.match(q.sql, /empresa_id = \? AND status = 'approved' AND id <> \?/);
  assert.match(q.sql, /\(expira_em IS NULL OR expira_em > NOW\(\)\)/);
});

test('ainda ha saldo no RADIUS: NAO remove (o FreeRADIUS limita), mas marca expirado', async () => {
  const { job, removidos } = montar({ saldo: true });
  const r = await quieto(() => job());
  assert.deepStrictEqual(removidos, []);
  assert.strictEqual(r.expirados, 1);
});

test('sem CPF a conferencia de outro pagamento e por MAC; escopo por empresa', async () => {
  const { job, db } = montar({ expirados: [{ id: 5, mac: 'CC:DD', empresa_id: 9, cpf: null }] });
  await quieto(() => job());
  const q = db.calls.find((c) => /SELECT id FROM pagamentos/.test(c.sql));
  assert.match(q.sql, /AND mac = \?/);
  assert.deepStrictEqual(q.params, [9, 5, 'CC:DD']);
});

test('limpeza de temporarios exige 1 h de idade e nenhuma sessao aberta', async () => {
  const { job, db } = montar({ expirados: [] });
  await quieto(() => job());
  const q = db.calls.find((c) => /REGEXP '\^pix\(free\)\?_e/.test(c.sql));
  assert.ok(q);
  assert.match(q.sql, /liberado_em < NOW\(\) - INTERVAL 1 HOUR/);
  assert.match(q.sql, /acctstoptime IS NULL/);
});
