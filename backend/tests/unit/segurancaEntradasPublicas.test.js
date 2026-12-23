// Varredura 2026-12 (4a leva): MAC invalido, empresa obrigatoria nos portais publicos, base reservada
// de username, liberacao manual, resgate de voucher com devolucao, plano inativo.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const CPF = '529.982.247-25';
const EXTRAS = {
  'src/utils/apInfo.js': { resolverApDoContexto: async () => ({}) },
  'src/services/whatsappNotify.js': { notificarLiberacao: async () => {} },
  'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
};
const rodar = async (fn, body) => { const res = criarRes(); const un = silencia(); try { await fn(criarReq({ body }), res); } finally { un(); } return res; };

// ---- usernameRadius ----
test('baseDoClienteValida: recusa o formato reservado e<n>_, aceita CPF/telefone/MAC/e-mail comuns', () => {
  const { baseDoClienteValida } = require('../../src/utils/usernameRadius');
  for (const ok of ['52998224725', '11999998888', 'AA:BB:CC:DD:EE:FF', 'ana@x.com', 'estevao@x.com', 'e_x', 'e5']) assert.strictEqual(baseDoClienteValida(ok), true, ok);
  for (const ruim of ['e5_52998224725', 'e12_voucher_abc', ' e1_x']) assert.strictEqual(baseDoClienteValida(ruim), false, ruim);
});

// ---- leadController ----
function leadCtrl(db, utilsExtra) {
  return carregar('src/controllers/leadController.js', { db, extras: { ...EXTRAS, ...(utilsExtra ? { 'src/utils/leadUtils.js': utilsExtra } : {}) } });
}
const dbEmpresa = (empresa = 7) => criarDb(async (sql) => (/FROM mikrotiks WHERE id/.test(sql) ? [[empresa ? { empresa_id: empresa } : undefined]] : undefined));
const corpoLead = { mac: 'AA:BB:CC:DD:EE:FF', cpf: CPF, telefone: '11999998888', nome: 'Ana', email: 'a@x.com', mikrotik_id: 3 };

test('leadLogin: titularVerificado e declarada na funcao (nao vaza para global) e chega ao bloqueiaReliberacao', async () => {
  delete globalThis.titularVerificado;
  let recebido;
  const db = criarDb(async (sql) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ empresa_id: 7 }]];
    if (/FROM planos p/.test(sql)) return [[{ id: 2, mikrotik_id: 3, end_hotspot: 'hs' }]];
    return undefined;
  });
  const c = leadCtrl(db, {
    equipamentoDoCliente: async (e, m, p) => p, verificarLeadExistente: async () => ({ id: 1 }), gravarDataNascimento: async () => {},
    mesmoDispositivo: () => true, conferirDataNascimento: async () => 'ok', podeReceberCredenciais: async () => true,
    usernamePertenceAoLead: () => true, verificarSaldoRadius: async () => ({ temSaldo: false }), atualizarLeadExistente: async () => {},
    resolverTextoLgpd: async () => 't', gravarEquipamentoLead: async () => {}, MSG_ACESSO_ATIVO: 'ativo',
    bloqueiaReliberacao: async (a) => { recebido = a; return true; },
  });
  const res = await rodar(c.leadLogin, { ...corpoLead, data_nascimento: '1990-01-01' });
  assert.strictEqual(res.statusCode, 409);
  assert.strictEqual(recebido.titularVerificado, true);
  assert.strictEqual(globalThis.titularVerificado, undefined, 'nao pode criar variavel global');
});

test('leadLogin/capturaPassiva/cadastroCliente: MAC invalido => 400 "MAC inválido" antes de qualquer consulta', async () => {
  for (const [nome, mac] of [['leadLogin', 'zz:zz'], ['capturaPassiva', '$(mac)'], ['cadastroCliente', 'e5_x']]) {
    const db = dbEmpresa();
    const c = leadCtrl(db);
    const res = await rodar(c[nome], { ...corpoLead, mac });
    assert.strictEqual(res.statusCode, 400, nome);
    assert.strictEqual(res.body.message, 'MAC inválido', nome);
    assert.strictEqual(db.calls.length, 0, nome);
  }
});

test('leadLogin/capturaPassiva/cadastroCliente: sem empresa resolvida (sem mikrotik valido) => 400 e nada e gravado', async () => {
  for (const nome of ['leadLogin', 'capturaPassiva', 'cadastroCliente']) {
    for (const mikrotik_id of [undefined, 999]) {
      const db = dbEmpresa(null);
      const c = leadCtrl(db);
      const res = await rodar(c[nome], { ...corpoLead, mikrotik_id });
      assert.strictEqual(res.statusCode, 400, `${nome} ${mikrotik_id}`);
      assert.ok(!db.calls.some((x) => /^(INSERT|UPDATE|DELETE)/.test(x.sql)), nome);
      assert.ok(!db.calls.some((x) => /FROM leads|FROM planos/.test(x.sql)), `${nome}: nao consulta leads/planos sem empresa`);
    }
  }
});

test('leadLogin: e-mail no formato reservado e<n>_ (sem telefone) => 400, nao vira username', async () => {
  const db = dbEmpresa();
  const c = leadCtrl(db);
  const res = await rodar(c.leadLogin, { ...corpoLead, cpf: undefined, telefone: undefined, email: 'e9_52998224725' });
  assert.strictEqual(res.statusCode, 400);
  assert.ok(!db.calls.some((x) => /radcheck|FROM planos/.test(x.sql)));
});

// ---- lgpdController ----
test('lgpdLogin/lgpdCadastro: MAC invalido => 400; sem empresa => 400 sem consultar leads/planos', async () => {
  const body = { aceite: true, mac: 'AA:BB:CC:DD:EE:FF', cpf: CPF, mikrotik_id: 3, nome: 'Ana', email: 'a@x.com', telefone: '11999998888' };
  for (const nome of ['lgpdLogin', 'lgpdCadastro']) {
    let db = dbEmpresa();
    let c = carregar('src/controllers/lgpdController.js', { db, extras: EXTRAS });
    let res = await rodar(c[nome], { ...body, mac: 'nao-e-mac' });
    assert.strictEqual(res.statusCode, 400, nome);
    assert.strictEqual(res.body.message, 'MAC inválido', nome);
    db = dbEmpresa(null);
    c = carregar('src/controllers/lgpdController.js', { db, extras: EXTRAS });
    res = await rodar(c[nome], body);
    assert.strictEqual(res.statusCode, 400, nome);
    assert.ok(!db.calls.some((x) => /FROM leads|FROM planos|^INSERT|^UPDATE|^DELETE/.test(x.sql)), nome);
  }
});

// ---- pagamentoController ----
function pagCtrl(handler) {
  const db = criarDb(handler);
  const mod = carregar('src/controllers/pagamentoController.js', {
    db,
    extras: {
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async (p) => { mod.__lib.push(p); return {}; } },
      'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => ({}) },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
    },
  });
  mod.__lib = [];
  return { mod, db };
}

test('gerarPagamento/gerarPagamentoCartao: MAC invalido => 400; plano inativo => 404 sem cobrar', async () => {
  const { mod, db } = pagCtrl(async (sql) => (/FROM planos WHERE id/.test(sql) ? [[{ id: 1, empresa_id: 5, nome: 'P', valor: 1000, ativo: 0 }]] : undefined));
  let res = await rodar(mod.gerarPagamento, { plano_id: 1, mac: 'xx' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'MAC inválido');
  res = await rodar(mod.gerarPagamento, { plano_id: 1, mac: 'AA:BB:CC:DD:EE:FF' });
  assert.strictEqual(res.statusCode, 404);
  const cartao = { card_number: '4111111111111111', security_code: '123', cardholder_name: 'Ana', identification_number: '52998224725', expiration_month: 12, expiration_year: 2099, plano_id: 1 };
  res = await rodar(mod.gerarPagamentoCartao, { ...cartao, mac: 'xx' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'MAC inválido');
  res = await rodar(mod.gerarPagamentoCartao, { ...cartao, mac: 'AA:BB:CC:DD:EE:FF' });
  assert.strictEqual(res.statusCode, 404);
  assert.ok(!db.calls.some((x) => /INSERT INTO pagamentos/.test(x.sql)));
});

const liberar = async (mod, reqOver = {}) => { const res = criarRes(); const un = silencia(); try { await mod.liberarManual(criarReq({ empresa_id: 5, params: { id: '4' }, ...reqOver }), res); } finally { un(); } return res; };
const PAG = { id: 4, mac: 'aa:bb:cc:dd:ee:ff', ip: '10.0.0.5', nome_plano: 'P', plano_id: 9, cpf: null, cliente_id: null, portal_id: null, telefone: null };

test('liberarManual: so pagamento pendente e nunca liberado, sempre por empresa_id; usa plano_id', async () => {
  for (const extra of [{ status: 'approved' }, { status: 'expirado' }, { status: 'rejected' }, { status: 'aguardando', liberado_em: new Date() }]) {
    const { mod, db } = pagCtrl(async (sql) => (/FROM pagamentos WHERE id/.test(sql) ? [[{ ...PAG, liberado_em: null, ...extra }]] : undefined));
    const res = await liberar(mod);
    assert.strictEqual(res.statusCode, 409, JSON.stringify(extra));
    assert.strictEqual(mod.__lib.length, 0);
    assert.ok(!db.calls.some((x) => /^UPDATE pagamentos/.test(x.sql)));
  }
  const { mod, db } = pagCtrl(async (sql) => {
    if (/FROM pagamentos WHERE id/.test(sql)) return [[{ ...PAG, status: 'aguardando', liberado_em: null }]];
    if (/duracao_minutos FROM planos/.test(sql)) return [[{ duracao_minutos: 30 }]];
    return undefined;
  });
  const res = await liberar(mod);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(mod.__lib[0].plano_id, 9);
  assert.strictEqual(mod.__lib[0].empresa_id, 5);
  assert.ok(db.calls.filter((x) => /FROM pagamentos WHERE id|FROM planos WHERE id|^UPDATE pagamentos/.test(x.sql)).every((x) => /empresa_id = \?/.test(x.sql)));
  assert.strictEqual((await liberar(pagCtrl(async () => [[]]).mod)).statusCode, 404);
});

test('rota POST /liberar/:id exige o modulo configuracoes (so Administrador), nao pagamentos', () => {
  const pedidos = [];
  const passa = (req, res, next) => next();
  const router = carregar('src/routes/pagamentoRoutes.js', {
    db: criarDb(),
    extras: {
      'src/middleware/auth.js': passa, 'src/middleware/tenant.js': passa, 'src/middleware/assinatura.js': passa,
      'src/middleware/checkPermissao.js': (m) => { pedidos.push(m); return passa; },
      'src/controllers/pagamentoController.js': new Proxy({}, { get: () => (req, res) => res.end() }),
    },
  });
  const camada = router.stack.find((l) => l.route && l.route.path === '/liberar/:id' && l.route.methods.post);
  assert.ok(camada);
  assert.ok(pedidos.includes('configuracoes'));
  assert.strictEqual(pedidos.filter((m) => m === 'pagamentos').length, 4, 'aprovados/todos/sincronizar(2) continuam em pagamentos');
});

// ---- voucher: devolve se algo falha depois do claim ----
function voucherCtrl({ falharEm, claim = 1 } = {}) {
  const db = criarDb(async (sql) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ id: 3, empresa_id: 7, ip: '10.0.0.1', end_hotspot: 'hs.local' }]];
    if (/FROM vouchers v WHERE/.test(sql)) return [[{ id: 1, status: 'disponivel', expirado: 0, plano_id: 2 }]];
    if (/FROM planos WHERE id/.test(sql)) return [[{ id: 2, duracao_minutos: 60, velocidade_down: 20, velocidade_up: 10 }]];
    if (/UPDATE vouchers SET status = 'usado'/.test(sql)) return [{ affectedRows: claim }];
    if (falharEm && falharEm.test(sql)) throw new Error('banco caiu');
    return undefined;
  });
  const c = carregar('src/controllers/voucherController.js', {
    db,
    extras: {
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
      'src/utils/leadUtils.js': { verificarSaldoRadius: async () => ({ existe: false }) },
    },
  });
  return { c, db };
}
const resgate = (c, body = {}) => rodar(c.resgatar, { codigo: 'abcd-2345', mikrotik_id: 3, mac: 'AA:BB:CC:DD:EE:01', ip: '10.0.0.9', ...body });

test('voucher: falha depois do claim devolve o voucher a disponivel e limpa o RADIUS', async () => {
  const { c, db } = voucherCtrl({ falharEm: /INSERT INTO radius_users/ });
  const res = await resgate(c);
  assert.strictEqual(res.statusCode, 500);
  const volta = db.calls.find((x) => /UPDATE vouchers SET status = 'disponivel'/.test(x.sql));
  assert.ok(volta, 'devolveu o voucher');
  assert.match(volta.sql, /status = 'usado' AND username = \?/);
  assert.deepStrictEqual(volta.params, [1, 7, 'e7_voucher_abcd2345']);
  const limpezas = db.calls.filter((x, i) => /^DELETE FROM (radcheck|radreply|radusergroup|radius_users)/.test(x.sql) && i > db.calls.findIndex((y) => /INSERT INTO radius_users/.test(y.sql)));
  assert.strictEqual(limpezas.length, 4);
});

test('voucher: claim perdido na corrida NAO devolve nem apaga nada; MAC invalido => 400', async () => {
  const { c, db } = voucherCtrl({ claim: 0 });
  assert.strictEqual((await resgate(c)).statusCode, 403);
  assert.ok(!db.calls.some((x) => /SET status = 'disponivel'|DELETE FROM rad/.test(x.sql)));
  const r2 = await resgate(voucherCtrl().c, { mac: 'lixo' });
  assert.strictEqual(r2.statusCode, 400);
  assert.strictEqual(r2.body.error, 'MAC inválido');
  assert.strictEqual((await resgate(voucherCtrl().c, { mac: '' })).statusCode, 200, 'sem MAC continua valendo');
});

// ---- sessao / login ----
test('desconectar-anterior e login-portal: MAC invalido => 400', async () => {
  const s = carregar('src/controllers/sessaoController.js', { db: dbEmpresa() });
  let res = await rodar(s.desconectarAnterior, { cpf: CPF, data_nascimento: '1990-01-01', username: 'x', mac: 'lixo', mikrotik_id: 3 });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'MAC inválido');
  res = await rodar(s.desconectarAnterior, { username: 'a', password: 'b', mac: 'lixo', mikrotik_id: 3 });
  assert.strictEqual(res.body.message, 'MAC inválido');
  const l = carregar('src/controllers/loginPortalController.js', { db: dbEmpresa() });
  res = await rodar(l.login, { username: 'a', password: 'b', mikrotik_id: 3, mac: 'lixo' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'MAC inválido');
});
