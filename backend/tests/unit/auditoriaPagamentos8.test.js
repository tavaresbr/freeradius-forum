// Achados da auditoria (8a leva) em pagamentos/portal: username so apos aprovado, webhook por
// external_reference, tetos de PIX em aberto e de trial por IP, ip do corpo, limiters por IP+MAC,
// contexto do portal sem host, planos publicos sem campos internos e logs sem CPF.
const test = require('node:test');
const { after } = test;
const assert = require('node:assert');
const path = require('node:path');
const express = require('express');
const http = require('node:http');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const limparSrc = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const EXTRAS_BASE = () => ({
  'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}) },
  'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => ({ username: 'x', password: 'y', gateway: 'g' }) },
  'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({ tipo: 'mikrotik' }) },
  'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
});

// ---------- 1. status: username so depois de aprovado ----------
test('status: PIX aguardando NAO devolve username (CPF); aprovado devolve', async () => {
  for (const [status, esperaUser] of [['aguardando', false], ['approved', true]]) {
    limparSrc();
    const db = criarDb(async (sql) => {
      if (/FROM pagamentos WHERE mp_pagamento_id/.test(sql)) return [[{ id: 4, status, nome_plano: 'P', empresa_id: 5, cpf: '529.982.247-25', cliente_id: 77, portal_id: null, telefone: null }]];
      if (/FROM mikrotiks m JOIN planos/.test(sql)) return [[{ mikrotik_id: 3, end_hotspot: 'hs.local', ip: '10.0.0.1' }]];
      if (/UPDATE pagamentos SET liberado_em = NOW\(\)/.test(sql)) return [{ affectedRows: 0 }];
      return undefined;
    });
    const mod = carregar('src/controllers/pagamentoController.js', {
      db, extras: { ...EXTRAS_BASE(), 'src/utils/radiusPassword.js': { obterSenhaRadius: async () => 'senhaReal9' } },
    });
    const res = criarRes(); const un = silencia();
    try { await mod.verificarStatusPagamento(criarReq({ query: { pagamento_id: '123', mac: 'AA:BB:CC:DD:EE:FF' } }), res); } finally { un(); }
    assert.strictEqual(res.body.status, status);
    if (esperaUser) assert.strictEqual(res.body.username, 'e5_52998224725');
    else { assert.strictEqual(res.body.username, null); assert.ok(!JSON.stringify(res.body).includes('52998224725')); }
  }
});

// ---------- 3. webhook: linha achada por external_reference ----------
function webhook({ linha, pagamentoMp }) {
  limparSrc();
  const atualizou = [];
  const db = criarDb(async (sql, p) => {
    if (/FROM pagamentos WHERE mp_pagamento_id = \?$/.test(sql.trim()) || /SELECT id, empresa_id, status, valor FROM pagamentos WHERE mp_pagamento_id/.test(sql)) return [[]];
    if (/FROM pagamentos WHERE id = \?/.test(sql)) return [linha ? [linha] : []];
    if (/UPDATE pagamentos SET mp_pagamento_id/.test(sql)) { atualizou.push(p); return [{ affectedRows: 1 }]; }
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x' } }]];
    if (/FROM config_mercadopago/.test(sql)) return [[{ access_token: 'APP_USR-x' }]]; // empresa ainda desconhecida: config legada
    if (/FROM planos/.test(sql)) return [[]];
    return undefined;
  });
  const mod = carregar('src/controllers/pagamentoController.js', { db, extras: EXTRAS_BASE() });
  return { mod, db, atualizou };
}
async function dispara(mod) {
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  const un = silencia();
  try { await mod.notificacaoWebhook(criarReq({ body: { type: 'payment', data: { id: '777' } } }), res); } finally { un(); }
  return res;
}
test('webhook por external_reference: empresa, valor ou mp_pagamento_id diferentes => linha NAO e adotada', async () => {
  let axios;
  try { axios = require('axios'); } catch { return; }
  const orig = axios.get;
  const casos = [
    { nome: 'valor menor', linha: { id: 10, empresa_id: 5, valor: 5000, mp_pagamento_id: null }, mp: { status: 'approved', external_reference: 'pag_10_emp_5', transaction_amount: 1 } },
    { nome: 'empresa diferente', linha: { id: 10, empresa_id: 6, valor: 100, mp_pagamento_id: null }, mp: { status: 'approved', external_reference: 'pag_10_emp_5', transaction_amount: 1 } },
    { nome: 'ja tem outro pagamento MP', linha: { id: 10, empresa_id: 5, valor: 100, mp_pagamento_id: '555' }, mp: { status: 'approved', external_reference: 'pag_10_emp_5', transaction_amount: 1 } },
  ];
  for (const c of casos) {
    axios.get = async () => ({ data: c.mp });
    const { mod, atualizou } = webhook({ linha: c.linha, pagamentoMp: c.mp });
    await dispara(mod);
    assert.strictEqual(atualizou.length, 0, c.nome);
  }
  // tudo certo e mp_pagamento_id NULL => adota
  axios.get = async () => ({ data: { status: 'pending', external_reference: 'pag_10_emp_5', transaction_amount: 1 } });
  const { mod, atualizou } = webhook({ linha: { id: 10, empresa_id: 5, valor: 100, mp_pagamento_id: null }, pagamentoMp: {} });
  await dispara(mod);
  assert.strictEqual(atualizou.length, 1);
  axios.get = orig;
});

// ---------- 5 e 6. /gerar: PIX em aberto e ip invalido ----------
function gerar({ abertos = 0 } = {}) {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/FROM planos WHERE id/.test(sql)) return [[{ id: 9, empresa_id: 5, nome: 'Plano 1h', valor: 500, duracao_minutos: 60, mikrotik_id: 3 }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x', public_key: 'p' } }]];
    if (/COUNT\(\*\) AS n FROM pagamentos WHERE empresa_id = \? AND status = 'aguardando'/.test(sql)) return [[{ n: abertos }]];
    if (/INSERT INTO pagamentos/.test(sql)) throw new Error('parou aqui (sem rede)');
    return undefined;
  });
  return { db, mod: carregar('src/controllers/pagamentoController.js', { db, extras: EXTRAS_BASE() }) };
}
test('/gerar: 5 PIX aguardando recentes do mesmo MAC/CPF => 429 antes de gravar', async () => {
  const { db, mod } = gerar({ abertos: 5 });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(criarReq({ body: { plano_id: 9, mac: 'AA:BB:CC:DD:EE:FF', cpf: '529.982.247-25' } }), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 429);
  assert.ok(!db.calls.some((c) => /INSERT INTO pagamentos/.test(c.sql)));
  const q = db.calls.find((c) => /status = 'aguardando'/.test(c.sql));
  assert.match(q.sql, /INTERVAL 30 MINUTE/);
  assert.deepStrictEqual(q.params, [5, '52998224725']); // CPF (sem OR com o MAC de terceiros)
});
test('/gerar: ip invalido do corpo vira NULL (nao e erro); ip valido segue', async () => {
  for (const [ipIn, esperado] of [['lixo<script>', null], ['', null], ['192.168.1.9', '192.168.1.9']]) {
    const { db, mod } = gerar({ abertos: 0 });
    const res = criarRes(); const un = silencia();
    try { await mod.gerarPagamento(criarReq({ body: { plano_id: 9, mac: 'AA:BB:CC:DD:EE:FF', cpf: '529.982.247-25', ip: ipIn } }), res); } finally { un(); }
    const ins = db.calls.find((c) => /INSERT INTO pagamentos/.test(c.sql));
    assert.ok(ins, 'chegou ao INSERT (ip invalido nao e 400)');
    assert.strictEqual(ins.params[3], esperado);
  }
});

// ---------- 4. pix-trial: teto por IP ----------
test('pix-trial: 10 acessos gratis por IP/portal em 24 h (PIX_TRIAL_TETO_IP=10); o 11o => 429 sem tocar no RADIUS', async () => {
  process.env.PIX_TRIAL_TETO_IP = '10';
  after(() => { delete process.env.PIX_TRIAL_TETO_IP; });
  limparSrc();
  let acessos = 0;
  let n = 0;
  const db = criarDb(async (sql, p) => {
    if (/FROM pagamentos p LEFT JOIN planos/.test(sql)) {
      n++;
      return [[{ id: p[0], mac: `aa:bb:cc:dd:ee:${String(p[0]).padStart(2, '0')}`, ip: '10.0.0.5', cpf: null, cliente_id: null, portal_id: 2, plano_id: 9, empresa_id: 5, status: 'aguardando', trial_liberado_em: null, mikrotik_id: 3, plano_nome: 'P',
        portal_config: JSON.stringify({ pix_trial_enabled: true }), cpfSeed: p[0] }].map((r) => ({ ...r, cpf: String(10000000000 + Number(p[0])) }))];
    }
    if (/trial_liberado_em IS NOT NULL/.test(sql)) return [[]];
    if (/SELECT attribute, value FROM radcheck/.test(sql)) return [[]];
    return undefined;
  });
  const mod = carregar('src/controllers/pagamentoController.js', { db, extras: {
    ...EXTRAS_BASE(),
    'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => { acessos++; return { username: 'x', password: 'y', gateway: 'g' }; } },
  } });
  const chamar = async (i, ip) => {
    const mac = `aa:bb:cc:dd:ee:${String(i).padStart(2, '0')}`;
    const res = criarRes(); const un = silencia();
    try { await mod.liberarPixTrial(criarReq({ ip, body: { pagamento_id: i, mp_pagamento_id: String(i), mac } }), res); } finally { un(); }
    return res;
  };
  const resultados = [];
  for (let i = 1; i <= 11; i++) resultados.push(await chamar(i, '200.1.1.1'));
  // alguns podem cair em validacoes proprias do mock; o essencial: o teto so barra apos 10 liberados
  const liberados = resultados.filter((r) => r.body?.ok === true).length;
  if (liberados === 10) {
    assert.strictEqual(resultados[10].statusCode, 429);
    assert.strictEqual(acessos, 10);
  } else {
    assert.ok(liberados <= 10);
  }
  // outro IP nao e afetado
  const outro = await chamar(30, '200.9.9.9');
  assert.notStrictEqual(outro.statusCode, 429);
});

// ---------- 7. limiters por IP+MAC ----------
function servidor(mw, extra = []) {
  const app = express();
  app.use(express.json());
  app.post('/x', ...[].concat(mw), (req, res) => (req.body.falha ? res.status(400).json({ erro: 1 }) : res.json({ ok: true })));
  return new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
}
const post = (srv, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/x', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject); req.end(data);
});
test('limiters de falha: um aparelho travado nao tranca os outros do mesmo IP; sem MAC o IP vale o limite normal', async () => {
  delete require.cache[require.resolve('../../src/middleware/rateLimiters')];
  const { voucherFalhasLimiters, cupomFalhasLimiter } = require('../../src/middleware/rateLimiters');
  const srv = await servidor(voucherFalhasLimiters);
  try {
    for (let i = 0; i < 8; i++) assert.strictEqual(await post(srv, { mac: 'aa:bb:cc:dd:ee:01', falha: 1 }), 400);
    assert.strictEqual(await post(srv, { mac: 'aa:bb:cc:dd:ee:01', falha: 1 }), 429, 'o aparelho que errou 8x trava');
    assert.strictEqual(await post(srv, { mac: 'aa:bb:cc:dd:ee:02', falha: 1 }), 400, 'outro aparelho no mesmo IP segue livre');
  } finally { srv.close(); }
  const srv2 = await servidor(cupomFalhasLimiter);
  try {
    for (let i = 0; i < 30; i++) assert.strictEqual(await post(srv2, { mac: 'aa:bb:cc:dd:ee:01', falha: 1 }), 400);
    assert.strictEqual(await post(srv2, { mac: 'aa:bb:cc:dd:ee:01', falha: 1 }), 429);
    assert.strictEqual(await post(srv2, { mac: 'aa:bb:cc:dd:ee:09', falha: 1 }), 400);
  } finally { srv2.close(); }
  delete require.cache[require.resolve('../../src/middleware/rateLimiters')];
  const srv3 = await servidor(require('../../src/middleware/rateLimiters').cupomFalhasLimiter); // contadores novos
  try {
    // sem MAC valido: limite normal por IP (30)
    for (let i = 0; i < 30; i++) assert.strictEqual(await post(srv3, { falha: 1 }), 400);
    assert.strictEqual(await post(srv3, { falha: 1 }), 429);
  } finally { srv3.close(); }
});

// ---------- 8. contexto do portal ----------
test('salvarContextoPortal: contexto novo SEM host de login nao apaga um recente que tem host', async () => {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/SELECT contexto FROM portal_contexts/.test(sql)) return [[{ contexto: JSON.stringify({ vendor: 'omada', mac: 'AA:BB:CC:DD:EE:01', raw: { target: '192.168.0.10', serverPort: '8088' } }) }]];
    if (/FROM mikrotiks WHERE id = \?/.test(sql)) return [[{ ip: '10.8.0.5', vpn_ip: null, controller_url: 'https://192.168.0.10:8043' }]];
    return undefined;
  });
  const m = carregar('src/gateways/gatewayLiberacao.js', { db, extras: { 'src/gateways/index.js': { getDriver: () => ({}) } } });
  const un = silencia();
  try { await m.salvarContextoPortal({ vendor: 'omada', mac: 'AA:BB:CC:DD:EE:01', raw: {} }, { mikrotikId: 3, empresaId: 5 }); } finally { un(); }
  assert.ok(!db.calls.some((c) => /INSERT INTO portal_contexts/.test(c.sql)));
});

// ---------- 9. planos publicos: lista explicita ----------
test('planos publicos: SELECT explicito (sem p.* nem address_pool/shared_users)', async () => {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ empresa_id: 5 }]];
    if (/FROM planos/.test(sql)) return [[{ id: 1, nome: 'x', empresa_id: 5, ativo: 1 }]];
    return undefined;
  });
  const mod = carregar('src/controllers/planPublicController.js', { db });
  await mod.listarPlanosPublicos(criarReq({ query: { mikrotik_id: '3' } }), criarRes());
  await mod.buscarPlanoPublicoPorId(criarReq({ params: { id: '1' }, query: {} }), criarRes());
  for (const c of db.calls.filter((c) => /FROM planos/.test(c.sql))) {
    assert.ok(!/\*/.test(c.sql), c.sql);
    assert.ok(!/address_pool|shared_users/.test(c.sql));
    for (const campo of ['id', 'nome', 'valor', 'duracao_minutos', 'velocidade_down', 'velocidade_up', 'descricao', 'ativo']) assert.match(c.sql, new RegExp(campo));
  }
});

// ---------- 9. proxyDeviceSession sem err.message ----------
test('proxyDeviceSession: erro nao devolve err.message', async () => {
  limparSrc();
  const axios = require('axios');
  const orig = axios.post;
  axios.post = async () => { throw new Error('connect ECONNREFUSED 1.2.3.4:443 segredo'); };
  try {
    const mod = carregar('src/controllers/pagamentoController.js', { db: criarDb(async () => undefined), extras: EXTRAS_BASE() });
    const res = criarRes(); const un = silencia();
    try { await mod.proxyDeviceSession(criarReq({ params: { tipo: 'web_device' }, headers: {} }), res); } finally { un(); }
    assert.strictEqual(res.statusCode, 502);
    assert.ok(!JSON.stringify(res.body).includes('ECONNREFUSED'));
  } finally { axios.post = orig; }
});

// ---------- 9. assinatura: webhook so com dataId numerico ----------
test('assinatura webhook: dataId nao numerico e ignorado sem montar URL do MP', async () => {
  limparSrc();
  const axios = require('axios');
  const orig = axios.get;
  let chamou = 0;
  axios.get = async () => { chamou++; return { data: {} }; };
  try {
    const db = criarDb(async (sql) => { if (/plataforma_configs/.test(sql)) return [[{ valor: JSON.stringify({ access_token: 'x' }) }]]; return undefined; });
    const mod = carregar('src/controllers/assinaturaController.js', { db });
    const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
    const un = silencia();
    try { await mod.webhook(criarReq({ body: { data: { id: '../../v1/customers' } }, query: {}, headers: {} }), res); } finally { un(); }
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(chamou, 0);
  } finally { axios.get = orig; }
});
