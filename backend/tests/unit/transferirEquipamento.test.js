// Transferencia de equipamento entre empresas: so o dono da plataforma (rota), limite do plano do destino,
// NAS/planos/vouchers acompanham e a origem nao perde o historico.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar } = require('../helpers/mocks');

function setup({ destino = { id: 9, nome: 'Destino', ativo: 1 }, eq = { id: 5, nome: 'RB01', ip: '192.168.9.1' }, limite = { ok: true }, portalOk = true } = {}) {
  const db = criarDb((sql) => {
    if (/FROM empresas WHERE id = \?/.test(sql)) return /SELECT nome/.test(sql) ? [[{ nome: 'Origem' }]] : [destino ? [destino] : []];
    if (/FROM mikrotiks WHERE id = \? AND empresa_id = \?/.test(sql)) return [eq ? [eq] : []];
    if (/FROM portais WHERE id/.test(sql)) return [portalOk ? [{ id: 3 }] : []];
    if (/^UPDATE mikrotiks SET empresa_id/.test(sql)) return [{ affectedRows: 1 }];
    if (/^UPDATE planos/.test(sql)) return [{ affectedRows: 2 }];
    if (/^UPDATE vouchers/.test(sql)) return [{ affectedRows: 4 }];
    if (/^UPDATE nas/.test(sql)) return [{ affectedRows: 1 }];
  });
  const conn = { ...db, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release() {} };
  db.getConnection = async () => conn;
  let desfez = false;
  const mod = carregar('src/utils/transferirEquipamento.js', {
    db,
    extras: {
      'src/utils/limitePlano.js': {
        criarComLimite: async (_e, _t, { inserir, desfazer }) => {
          if (!limite.ok) return { ok: false, status: 403, mensagem: 'Limite do plano atingido' };
          const resultado = await inserir(); void desfazer; return { ok: true, resultado };
        },
      },
      'src/utils/empresaSetup.js': { criarPlanoPadraoEquipamento: async () => {} },
      'src/utils/vpnIp.js': { ipNaVpn: () => false },
      'src/utils/schemaCache.js': { temColuna: async () => true, limparCache() {} },
    },
  });
  return { mod, db, desfez: () => desfez };
}
const args = { mikrotikId: 5, origemId: 1, destinoId: 9, adminId: 2 };

test('transfere: muda empresa, NAS, desvincula planos e cancela vouchers disponiveis', async () => {
  const { mod, db } = setup();
  const r = await mod.transferirEquipamento(args);
  assert.equal(r.ok, true);
  assert.equal(r.resumo.planos_desvinculados, 2);
  assert.ok(db.calls.some((c) => /^UPDATE mikrotiks SET empresa_id = \?, portal_id = \?, transferido_em = NOW\(\)/.test(c.sql)));
  assert.equal(r.resumo.vouchers_cancelados, 4);
  const sqls = db.calls.map((c) => c.sql);
  assert.ok(sqls.some((s) => /^UPDATE mikrotiks SET empresa_id = \?, portal_id = \?, transferido_em = NOW\(\) WHERE id = \? AND empresa_id = \?/.test(s)));
  assert.ok(sqls.some((s) => /^UPDATE nas SET empresa_id/.test(s)));
  assert.ok(sqls.some((s) => /UPDATE vouchers SET status = 'cancelado'.*status = 'disponivel'/.test(s)));
  assert.equal(sqls.filter((s) => /INSERT INTO empresa_historico/.test(s)).length, 2);
});

test('recusa: mesma empresa, destino inexistente/suspenso, equipamento de outra empresa, portal alheio', async () => {
  assert.equal((await setup().mod.transferirEquipamento({ ...args, destinoId: 1 })).status, 400);
  assert.equal((await setup({ destino: null }).mod.transferirEquipamento(args)).status, 404);
  assert.equal((await setup({ destino: { id: 9, nome: 'D', ativo: 0 } }).mod.transferirEquipamento(args)).status, 400);
  assert.equal((await setup({ eq: null }).mod.transferirEquipamento(args)).status, 404);
  assert.equal((await setup({ portalOk: false }).mod.transferirEquipamento({ ...args, portalDestinoId: 3 })).status, 400);
});

test('limite de equipamentos do plano do destino barra a transferencia sem gravar', async () => {
  const { mod, db } = setup({ limite: { ok: false } });
  const r = await mod.transferirEquipamento(args);
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.ok(!db.calls.some((c) => /^UPDATE mikrotiks/.test(c.sql)));
});
