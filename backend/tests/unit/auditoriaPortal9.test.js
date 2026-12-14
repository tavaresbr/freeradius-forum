// Achados da auditoria (9a leva) no portal/pagamentos: ip do corpo, variaveis de WhatsApp, teto por IP com
// MACs distintos, teto de trial/PIX por origem, contagem por CPF (nao por MAC alheio), estorno, listas e opt-out.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const express = require('express');
const http = require('node:http');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const limparSrc = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const EXTRAS_BASE = (mais = {}) => ({
  'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}), removerUsuarioPorMac: async () => {} },
  'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => ({ username: 'x', password: 'y', gateway: 'g' }) },
  'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({ tipo: 'mikrotik' }) },
  'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
  ...mais,
});
const CPF = '529.982.247-25';

// ---------- 1. ip do corpo (portais) ----------
function ctrlPortal(rel, { endHotspot = 'hs.local' } = {}) {
  limparSrc();
  const notificacoes = [];
  const db = criarDb(async (sql) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ empresa_id: 5 }]];
    if (/FROM mikrotiks WHERE empresa_id/.test(sql)) return [[{ id: 3, end_hotspot: endHotspot, ip: '10.0.0.1' }]];
    if (/FROM planos/.test(sql)) return [[{ id: 9, duracao_minutos: 60, velocidade_down: 20, velocidade_up: 10, mikrotik_id: 3, shared_users: 1, end_hotspot: endHotspot }]];
    if (/SELECT attribute, value FROM radcheck/.test(sql)) return [[]];
    if (/FROM leads/.test(sql)) return [[]];
    if (/INSERT INTO leads/.test(sql)) return [{ insertId: 1 }];
    return undefined;
  });
  const mod = carregar(rel, {
    db,
    extras: {
      'src/utils/apInfo.js': { resolverApDoContexto: async () => ({ apMac: null, ssid: null }) },
      'src/services/whatsappNotify.js': { notificarLiberacao: async (c) => { notificacoes.push(c); } },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({ tipo: 'mikrotik' }) },
    },
  });
  return { mod, db, notificacoes };
}
const insLead = (db) => db.calls.find((c) => /^INSERT INTO leads/.test(c.sql));
const posIp = (ins) => ins.params[ins.sql.slice(ins.sql.indexOf('(') + 1, ins.sql.indexOf(')')).split(',').map((x) => x.trim()).indexOf('ip')];

test('lgpdLogin: ip invalido do corpo vira NULL (nao e 400), valido segue, e nunca vira host do login_url', async () => {
  for (const [ipIn, esperado] of [['evil.com/x', null], ['javascript:alert(1)', null], ['10.0.0.9', '10.0.0.9']]) {
    const { mod, db, notificacoes } = ctrlPortal('src/controllers/lgpdController.js', { endHotspot: null });
    const res = criarRes(); const un = silencia();
    try { await mod.lgpdLogin(criarReq({ body: { cpf: CPF, aceite: true, mac: 'AA:BB:CC:DD:EE:01', ip: ipIn, mikrotik_id: 3, nome: 'Ana' } }), res); } finally { un(); }
    assert.notStrictEqual(res.statusCode, 400, JSON.stringify(res.body));
    const ins = insLead(db);
    assert.ok(ins, 'gravou o lead');
    assert.strictEqual(posIp(ins), esperado);
    assert.strictEqual(res.body?.gateway ?? null, null, 'gateway nunca sai do ip do corpo');
    assert.strictEqual(notificacoes[0]?.vars?.login_url, '', 'sem end_hotspot nao ha login_url (mesmo com ip valido no corpo)');
  }
});

test('lgpdLogin: com end_hotspot do equipamento o login_url usa ele, nao o ip do corpo', async () => {
  const { mod, notificacoes } = ctrlPortal('src/controllers/lgpdController.js', { endHotspot: 'hs.local' });
  const res = criarRes(); const un = silencia();
  try { await mod.lgpdLogin(criarReq({ body: { cpf: CPF, aceite: true, mac: 'AA:BB:CC:DD:EE:01', ip: '6.6.6.6', mikrotik_id: 3 } }), res); } finally { un(); }
  assert.match(notificacoes[0].vars.login_url, /^http:\/\/hs\.local\/login\?username=/);
  assert.ok(!/6\.6\.6\.6/.test(notificacoes[0].vars.login_url));
});

test('leadLogin: ip invalido vira NULL e o login_url nao usa o ip do corpo', async () => {
  const { mod, db, notificacoes } = ctrlPortal('src/controllers/leadController.js', { endHotspot: null });
  const res = criarRes(); const un = silencia();
  try { await mod.leadLogin(criarReq({ body: { cpf: CPF, nome: 'Ana', telefone: '11988887777', email: 'a@b.com', mac: 'AA:BB:CC:DD:EE:01', ip: 'bit.ly/x', mikrotik_id: 3 } }), res); } finally { un(); }
  assert.notStrictEqual(res.statusCode, 400, JSON.stringify(res.body));
  const ins = insLead(db);
  assert.ok(ins);
  assert.strictEqual(posIp(ins), null);
  assert.strictEqual(notificacoes[0]?.vars?.login_url ?? '', '');
});

test('capturaPassiva, lgpdCadastro e cadastroCliente: ip invalido do corpo vira NULL', async () => {
  const casos = [
    ['src/controllers/leadController.js', 'capturaPassiva', { telefone: '11988887777', nome: 'Ana', mac: 'AA:BB:CC:DD:EE:01', ip: 'x.com', mikrotik_id: 3 }],
    ['src/controllers/lgpdController.js', 'lgpdCadastro', { cpf: CPF, aceite: true, nome: 'Ana', mac: 'AA:BB:CC:DD:EE:01', ip: 'x.com', mikrotik_id: 3 }],
    ['src/controllers/leadController.js', 'cadastroCliente', { cpf: CPF, nome: 'Ana', email: 'a@b.com', telefone: '11988887777', mac: 'AA:BB:CC:DD:EE:01', ip: 'x.com', mikrotik_id: 3, data_nascimento: '1990-01-01' }],
  ];
  for (const [rel, fn, body] of casos) {
    const { mod, db } = ctrlPortal(rel);
    const res = criarRes(); const un = silencia();
    try { await mod[fn](criarReq({ body }), res); } finally { un(); }
    const ins = insLead(db);
    assert.ok(ins, `${fn} gravou o lead (status ${res.statusCode} ${JSON.stringify(res.body)})`);
    assert.strictEqual(posIp(ins), null, fn);
  }
});

// ---------- 1b. whatsappNotify: variaveis do cliente ----------
function notify(template = 'Ola {{nome}}, entre: {{login_url}}') {
  limparSrc();
  const enviados = [];
  const db = criarDb(async (sql) => {
    if (/FROM portais WHERE id/.test(sql)) return [[{ enabled: 1, template }]];
    return undefined;
  });
  const mod = carregar('src/services/whatsappNotify.js', {
    db,
    extras: { 'src/controllers/whatsappController.js': { enviarMensagemDireta: async (tel, msg) => { enviados.push({ tel, msg }); } } },
  });
  return { mod, enviados };
}
async function enviarNotify(vars, template) {
  const { mod, enviados } = notify(template);
  const un = silencia();
  try { await mod.notificarLiberacao({ empresa_id: 5, portal_id: 1, telefone: '11988887777', vars: { username: 'u', password: 'p', ...vars } }); } finally { un(); }
  return enviados[0]?.msg || '';
}

test('whatsapp: {{nome}} sem URL (com ou sem esquema), sem quebra de linha, ate 60 caracteres; vazio vira "Cliente"', async () => {
  for (const nome of ['evil.com/x', 'bit.ly/x', 'www.golpe.com', 'https://golpe.com/a', 'Joao\nhttp://golpe.com', 'x.com.br/p?q=1']) {
    const msg = await enviarNotify({ nome, login_url: '' });
    assert.ok(!/golpe|evil|bit\.ly|x\.com|https?:/.test(msg), `${nome} -> ${msg}`);
    assert.ok(!/\n.*\n/.test(msg.split('entre:')[0]), 'nome sem quebra de linha');
  }
  assert.match(await enviarNotify({ nome: 'evil.com/x', login_url: '' }), /^Ola Cliente,/);
  const longo = await enviarNotify({ nome: 'A'.repeat(200), login_url: '' });
  assert.ok(longo.match(/^Ola (A+),/)[1].length <= 60);
  assert.match(await enviarNotify({ nome: 'Maria J.R. Silva', login_url: '' }), /^Ola Maria J\.R\. Silva,/);
});

test('whatsapp: login_url so com host valido (IP ou nome simples); senao vazio', async () => {
  const ok = await enviarNotify({ nome: 'Ana', login_url: 'http://hs.local/login?username=1&password=2' });
  assert.match(ok, /http:\/\/hs\.local\/login/);
  const ipOk = await enviarNotify({ nome: 'Ana', login_url: 'http://10.0.0.1/login?username=1&password=2' });
  assert.match(ipOk, /http:\/\/10\.0\.0\.1\/login/);
  for (const ruim of ['javascript:alert(1)', 'http://user@evil.com/login', 'http://exa mple.com/x', 'ftp://a.com/x', 'http:///login']) {
    const msg = await enviarNotify({ nome: 'Ana', login_url: ruim });
    assert.ok(!/evil|javascript|ftp|exa mple/.test(msg), `${ruim} -> ${msg}`);
  }
  const { montarLoginUrl } = require('../../src/utils/textoMensagemSegura');
  assert.strictEqual(montarLoginUrl('evil.com/x?a=b', 'u', 'p'), '');
  assert.strictEqual(montarLoginUrl(null, 'u', 'p'), '');
});

// ---------- 2. rateLimiters.falhasPorIpEAparelho: MACs distintos ----------
function servidor(mw) {
  const app = express();
  app.use(express.json());
  app.post('/x', ...[].concat(mw), (req, res) => (req.body.falha ? res.status(400).json({ erro: 1 }) : res.json({ ok: true })));
  return new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
}
const post = (srv, body) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/x', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
    res.resume(); res.on('end', () => resolve(res.statusCode));
  });
  req.on('error', reject); req.end(data);
});
const macN = (i) => `aa:bb:cc:dd:${String(Math.floor(i / 256)).padStart(2, '0')}:${(i % 256).toString(16).padStart(2, '0')}`;

test('limiters: MAC aleatorio a cada tentativa NAO amplia o teto por IP (cai de 10x para 5x o limite base)', async () => {
  delete require.cache[require.resolve('../../src/middleware/rateLimiters')];
  const { cupomFalhasLimiter } = require('../../src/middleware/rateLimiters'); // limite base 30
  const srv = await servidor(cupomFalhasLimiter);
  try {
    let bloqueadoEm = null;
    for (let i = 0; i < 200; i++) {
      const s = await post(srv, { mac: macN(i), falha: 1 });
      if (s === 429) { bloqueadoEm = i; break; }
    }
    assert.ok(bloqueadoEm !== null && bloqueadoEm > 30 && bloqueadoEm <= 160, `teto por IP deveria ser ~150 (5x), travou na tentativa ${bloqueadoEm}`);
  } finally { srv.close(); }
});

test('limiters: NAT com poucos aparelhos errando (ate 3 MACs) mantem o teto ampliado', async () => {
  delete require.cache[require.resolve('../../src/middleware/rateLimiters')];
  const { voucherFalhasLimiters } = require('../../src/middleware/rateLimiters'); // base 8 => ampliado 80
  const srv = await servidor(voucherFalhasLimiters);
  try {
    // 3 aparelhos x 7 falhas = 21 > 8 do limite base, e nenhum aparelho chega ao proprio limite (8)
    for (const mac of ['aa:aa:aa:aa:aa:01', 'aa:aa:aa:aa:aa:02', 'aa:aa:aa:aa:aa:03']) {
      for (let i = 0; i < 7; i++) assert.strictEqual(await post(srv, { mac, falha: 1 }), 400);
    }
    assert.strictEqual(await post(srv, { mac: 'aa:aa:aa:aa:aa:01', falha: 1 }), 400, 'ainda abaixo do limite do aparelho');
  } finally { srv.close(); }
});

// ---------- 3 e 4 e 5. pagamentoController: tetos por origem ----------
function pagCtrl(handler) {
  limparSrc();
  const db = criarDb(handler);
  return { db, mod: carregar('src/controllers/pagamentoController.js', { db, extras: EXTRAS_BASE() }) };
}
function trialDb(over = {}) {
  return async (sql, p) => {
    if (/FROM pagamentos p LEFT JOIN planos/.test(sql)) {
      return [[{ id: p[0], mac: `aa:bb:cc:dd:ee:${String(p[0]).padStart(2, '0')}`, ip: '10.0.0.5', cpf: String(10000000000 + Number(p[0])), cliente_id: null, portal_id: 2, plano_id: 9, empresa_id: 5, status: 'aguardando', trial_liberado_em: null, mikrotik_id: 3, plano_nome: 'P',
        portal_config: JSON.stringify({ pix_trial_enabled: true }) }]];
    }
    if (/trial_liberado_em IS NOT NULL/.test(sql)) return [[]];
    if (/SELECT attribute, value FROM radcheck/.test(sql)) return [[]];
    return over.fallback ? over.fallback(sql, p) : undefined;
  };
}
async function trial(mod, i, ip) {
  const res = criarRes(); const un = silencia();
  try { await mod.liberarPixTrial(criarReq({ ip, body: { pagamento_id: i, mp_pagamento_id: String(i), mac: `aa:bb:cc:dd:ee:${String(i).padStart(2, '0')}` } }), res); } finally { un(); }
  return res;
}

test('pix-trial: teto por IP padrao 60; PIX_TRIAL_TETO_IP (10-1000) ajusta; 429 traz { ok:false, limite_local:true, message }', async () => {
  const antes = process.env.PIX_TRIAL_TETO_IP;
  try {
    process.env.PIX_TRIAL_TETO_IP = '12'; // dentro de 10-1000
    let { mod } = pagCtrl(trialDb());
    for (let i = 1; i <= 12; i++) assert.strictEqual((await trial(mod, i, '200.1.1.1')).body?.ok, true, `liberacao ${i}`);
    const barrado = await trial(mod, 13, '200.1.1.1');
    assert.strictEqual(barrado.statusCode, 429);
    assert.strictEqual(barrado.body.ok, false);
    assert.strictEqual(barrado.body.limite_local, true);
    assert.match(barrado.body.message, /dados móveis|cartão/i);

    // valor fora da faixa (5) cai no padrao 60
    process.env.PIX_TRIAL_TETO_IP = '5';
    ({ mod } = pagCtrl(trialDb()));
    for (let i = 1; i <= 20; i++) assert.strictEqual((await trial(mod, i, '200.2.2.2')).body?.ok, true, `padrao permite a ${i}`);
    delete process.env.PIX_TRIAL_TETO_IP;
    ({ mod } = pagCtrl(trialDb()));
    for (let i = 1; i <= 60; i++) assert.strictEqual((await trial(mod, i, '200.3.3.3')).body?.ok, true, `liberacao ${i}`);
    assert.strictEqual((await trial(mod, 61, '200.3.3.3')).statusCode, 429);
  } finally { if (antes === undefined) delete process.env.PIX_TRIAL_TETO_IP; else process.env.PIX_TRIAL_TETO_IP = antes; }
});

test('pix-trial: IPv6 do mesmo /64 conta junto', async () => {
  process.env.PIX_TRIAL_TETO_IP = '10';
  try {
    const { mod } = pagCtrl(trialDb());
    for (let i = 1; i <= 10; i++) assert.strictEqual((await trial(mod, i, `2001:db8:1:2:aaaa:bbbb:cccc:${i.toString(16)}`)).body?.ok, true);
    assert.strictEqual((await trial(mod, 11, '2001:db8:1:2:ffff:ffff:ffff:ffff')).statusCode, 429);
    assert.notStrictEqual((await trial(mod, 12, '2001:db8:9:9::1')).statusCode, 429, 'outro /64 nao e afetado');
  } finally { delete process.env.PIX_TRIAL_TETO_IP; }
});

test('pix-trial: contagem de 24 h e por CPF e empresa; o MAC de outra pessoa nao entra', async () => {
  let paramsTrials, sqlTrials;
  limparSrc();
  const db = criarDb(async (sql, p) => {
    if (/trial_liberado_em IS NOT NULL/.test(sql)) { paramsTrials = p; sqlTrials = sql; return [[]]; }
    return trialDb()(sql, p);
  });
  const m2 = carregar('src/controllers/pagamentoController.js', { db, extras: EXTRAS_BASE() });
  await trial(m2, 3, '200.7.7.7');
  assert.ok(sqlTrials, 'consultou os trials');
  assert.ok(!/mac/i.test(sqlTrials.replace(/trial_liberado_em/g, '')), 'sem MAC na contagem');
  assert.match(sqlTrials, /empresa_id = \?/);
  assert.deepStrictEqual(paramsTrials, [5, '10000000003']);
});

function gerarDb({ abertos = 0 } = {}) {
  return async (sql) => {
    if (/FROM planos WHERE id/.test(sql)) return [[{ id: 9, empresa_id: 5, nome: 'Plano 1h', valor: 500, duracao_minutos: 60, mikrotik_id: 3 }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x', public_key: 'p' } }]];
    if (/COUNT\(\*\) AS n FROM pagamentos WHERE empresa_id = \? AND status = 'aguardando'/.test(sql)) return [[{ n: abertos }]];
    if (/INSERT INTO pagamentos/.test(sql)) return [{ insertId: 77 }];
    if (/axios-nao/.test(sql)) return undefined;
    return undefined;
  };
}
async function gerar(mod, { cpf = CPF, mac = 'AA:BB:CC:DD:EE:FF', ip = '200.5.5.5' } = {}) {
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(criarReq({ ip, body: { plano_id: 9, mac, cpf } }), res); } finally { un(); }
  return res;
}

test('PIX em aberto: conta por CPF (quando ha) ou, sem CPF, por MAC; sempre com empresa_id; sem OR', async () => {
  let { db, mod } = pagCtrl(gerarDb({ abertos: 5 }));
  assert.strictEqual((await gerar(mod)).statusCode, 429);
  let q = db.calls.find((c) => /status = 'aguardando'/.test(c.sql));
  assert.match(q.sql, /empresa_id = \?/);
  assert.ok(!/\bOR\b/.test(q.sql));
  assert.deepStrictEqual(q.params, [5, '52998224725']);
  ({ db, mod } = pagCtrl(gerarDb({ abertos: 5 })));
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(criarReq({ body: { plano_id: 9, mac: 'AA:BB:CC:DD:EE:FF' } }), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 429);
  q = db.calls.find((c) => /status = 'aguardando'/.test(c.sql));
  assert.ok(!/\bOR\b/.test(q.sql));
  assert.deepStrictEqual(q.params, [5, 'aabbccddeeff']);
});

test('gerarPagamento: no maximo 30 PIX criados em 30 min por empresa+IP (IPv6 por /64) => 429 generico', async () => {
  const { db, mod } = pagCtrl(gerarDb());
  // a chamada real ao Mercado Pago falha (sem rede) depois do INSERT: o que importa e' o INSERT contar para o teto
  for (let i = 0; i < 30; i++) {
    await gerar(mod, { cpf: CPF, ip: '200.5.5.5' });
  }
  const inseridos = db.calls.filter((c) => /^INSERT INTO pagamentos/.test(c.sql)).length;
  assert.strictEqual(inseridos, 30);
  const barrado = await gerar(mod, { cpf: CPF, ip: '200.5.5.5' });
  assert.strictEqual(barrado.statusCode, 429);
  assert.ok(barrado.body.message && !/\d{3}\.\d{3}/.test(barrado.body.message), 'mensagem generica');
  assert.strictEqual(db.calls.filter((c) => /^INSERT INTO pagamentos/.test(c.sql)).length, 30, 'o 31o nao gravou');
});

test('gerarPagamento: teto por IP e por empresa+IP; IPv6 do mesmo /64 conta junto', async () => {
  const { db, mod } = pagCtrl(gerarDb());
  for (let i = 0; i < 30; i++) await gerar(mod, { ip: `2001:db8:5:5:1:2:3:${(i + 1).toString(16)}` });
  assert.strictEqual((await gerar(mod, { ip: '2001:db8:5:5:ffff::1' })).statusCode, 429);
  assert.notStrictEqual((await gerar(mod, { ip: '2001:db8:6:6::1' })).statusCode, 429, 'outro /64 livre');
  assert.ok(db.calls.length > 0);
});

// ---------- 6. estorno ----------
function webhookEstorno({ statusMp = 'refunded', statusAnterior = 'approved', outroVigente = false, refMp = 'pag_10_emp_5', valorMp = 5, linhaValor = 500, affected = 1 } = {}) {
  limparSrc();
  const removidos = [];
  const db = criarDb(async (sql) => {
    if (/SELECT id, empresa_id, status, valor FROM pagamentos WHERE mp_pagamento_id/.test(sql)) return [[{ id: 10, empresa_id: 5, status: statusAnterior, valor: linhaValor }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x' } }]];
    if (/^UPDATE pagamentos SET status = \?/.test(sql)) return [{ affectedRows: affected }];
    if (/SELECT id, mac, empresa_id, cpf FROM pagamentos WHERE id/.test(sql)) return [[{ id: 10, mac: 'aa:bb:cc:dd:ee:ff', empresa_id: 5, cpf: CPF }]];
    if (/status = 'approved' AND id <> \?/.test(sql)) return [outroVigente ? [{ id: 11 }] : []];
    return undefined;
  });
  const mod = carregar('src/controllers/pagamentoController.js', {
    db,
    extras: EXTRAS_BASE({ 'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}), removerUsuarioPorMac: async (...a) => { removidos.push(a); } } }),
  });
  const axios = require('axios');
  axios.get = async () => ({ data: { status: statusMp, external_reference: refMp, transaction_amount: valorMp } });
  return { mod, db, removidos };
}
async function disparaEstorno(mod) {
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  const un = silencia();
  try { await mod.notificacaoWebhook(criarReq({ body: { type: 'payment', data: { id: '777' } } }), res); } finally { un(); }
  return res;
}

test('estorno: refunded/charged_back de pagamento approved marca o status e remove o acesso (sem outro pagamento vigente)', async () => {
  for (const st of ['refunded', 'charged_back']) {
    const { mod, db, removidos } = webhookEstorno({ statusMp: st });
    const res = await disparaEstorno(mod);
    assert.strictEqual(res.statusCode, 200);
    const up = db.calls.find((c) => /^UPDATE pagamentos SET status = \?/.test(c.sql));
    assert.deepStrictEqual(up.params, [st, 10, 5]);
    assert.match(up.sql, /status = 'approved'/, 'so age em approved (idempotente)');
    assert.strictEqual(removidos.length, 0, 'nao usa mais a remocao por MAC');
    const dels = db.calls.filter((c) => /^DELETE FROM (radcheck|radreply|radusergroup|radius_users)/.test(c.sql));
    assert.strictEqual(dels.length, 4);
    assert.ok(dels.every((c) => c.params[0] === 'e5_52998224725'), 'so o username do pagamento');
  }
});

test('estorno: outro pagamento aprovado vigente do cliente => marca o status mas NAO remove o acesso', async () => {
  const { mod, db, removidos } = webhookEstorno({ outroVigente: true });
  await disparaEstorno(mod);
  assert.ok(db.calls.some((c) => /^UPDATE pagamentos SET status = \?/.test(c.sql)));
  assert.strictEqual(removidos.length, 0);
  assert.ok(!db.calls.some((c) => /^DELETE FROM rad/.test(c.sql)), 'nada apagado');
});

test('estorno: idempotente (webhook repetido, ja marcado) e conferencias de referencia/valor', async () => {
  let r = webhookEstorno({ affected: 0 });
  await disparaEstorno(r.mod);
  assert.ok(!r.db.calls.some((c) => /^DELETE FROM rad/.test(c.sql)), 'segunda entrega nao age de novo');
  r = webhookEstorno({ refMp: 'pag_99_emp_5' });
  await disparaEstorno(r.mod);
  assert.ok(!r.db.calls.some((c) => /^UPDATE pagamentos SET status = \?/.test(c.sql)), 'referencia de outro pagamento');
  r = webhookEstorno({ valorMp: 1 });
  await disparaEstorno(r.mod);
  assert.ok(!r.db.calls.some((c) => /^UPDATE pagamentos SET status = \?/.test(c.sql)), 'valor diferente');
});

// ---------- 7. listas de pagamentos ----------
test('listas de pagamentos: sem limit = 500 mais recentes; limit ate 200 e page; segue devolvendo array', async () => {
  limparSrc();
  const db = criarDb(async (sql) => (/FROM pagamentos/.test(sql) ? [[{ id: 1 }]] : undefined));
  const mod = carregar('src/controllers/pagamentoController.js', { db, extras: EXTRAS_BASE() });
  for (const fn of ['listarTodosPagamentos', 'listarPagamentosAprovados']) {
    const res = criarRes();
    await mod[fn](criarReq({ empresa_id: 5, query: {} }), res);
    assert.ok(Array.isArray(res.body));
    let c = db.calls.pop();
    assert.match(c.sql, /ORDER BY criado_em DESC/);
    assert.match(c.sql, /LIMIT \? OFFSET \?/);
    assert.deepStrictEqual(c.params, [5, 500, 0]);
    await mod[fn](criarReq({ empresa_id: 5, query: { limit: '9999', page: '3' } }), criarRes());
    c = db.calls.pop();
    assert.deepStrictEqual(c.params, [5, 200, 400]);
    await mod[fn](criarReq({ empresa_id: 5, query: { limit: 'abc', page: '-2' } }), criarRes());
    c = db.calls.pop();
    assert.deepStrictEqual(c.params, [5, 50, 0]);
  }
});

// ---------- 8. opt-out ----------
function ctrlLeads(db) {
  limparSrc();
  return carregar('src/controllers/leadController.js', {
    db,
    extras: {
      'src/utils/apInfo.js': { resolverApDoContexto: async () => ({}) },
      'src/services/whatsappNotify.js': { notificarLiberacao: async () => {} },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
      'src/controllers/grupoPermissaoController.js': { getPermissoesConsolidadas: async (id) => (id === 1 ? { configuracoes: { editar: true } } : { leads: { editar: true } }) },
    },
  });
}
const dbLeads = ({ optoutAtual = 1 } = {}) => criarDb(async (sql) => {
  if (/SELECT whatsapp_optout FROM leads/.test(sql)) return [[{ whatsapp_optout: optoutAtual }]];
  if (/COUNT\(\*\) AS n FROM leads/.test(sql)) return [[{ n: optoutAtual ? 2 : 0 }]];
  if (/^UPDATE leads/.test(sql)) return [{ affectedRows: 1 }];
  return undefined;
});
const updates = (db) => db.calls.filter((c) => /^UPDATE leads/.test(c.sql));

test('opt-out: desfazer (1 -> 0) so com permissao configuracoes ou super_admin; marcar (0 -> 1) segue livre', async () => {
  // usuario padrao
  let db = dbLeads();
  let c = ctrlLeads(db);
  let res = criarRes();
  await c.atualizarLead(criarReq({ empresa_id: 5, user: { id: 2, role: 'operator' }, params: { id: '7' }, body: { whatsapp_optout: false } }), res);
  assert.strictEqual(res.statusCode, 403);
  assert.match(res.body.message, /Administrador/);
  assert.strictEqual(updates(db).length, 0);
  res = criarRes();
  await c.atualizarLeadsEmMassa(criarReq({ empresa_id: 5, user: { id: 2, role: 'operator' }, body: { ids: [1, 2], whatsapp_optout: false } }), res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(updates(db).length, 0);

  // marcar opt-out continua liberado
  res = criarRes();
  await c.atualizarLead(criarReq({ empresa_id: 5, user: { id: 2, role: 'operator' }, params: { id: '7' }, body: { whatsapp_optout: true } }), res);
  assert.strictEqual(res.statusCode, 200);
  res = criarRes();
  await c.atualizarLeadsEmMassa(criarReq({ empresa_id: 5, user: { id: 2, role: 'operator' }, body: { ids: [1, 2], whatsapp_optout: true } }), res);
  assert.strictEqual(res.statusCode, 200);

  // quem ja esta sem opt-out: "voltar" a 0 e inofensivo (nao bloqueia edicao comum)
  db = dbLeads({ optoutAtual: 0 });
  c = ctrlLeads(db);
  res = criarRes();
  await c.atualizarLead(criarReq({ empresa_id: 5, user: { id: 2, role: 'operator' }, params: { id: '7' }, body: { whatsapp_optout: false } }), res);
  assert.strictEqual(res.statusCode, 200);

  // administrador (permissao configuracoes) e super_admin desfazem
  for (const user of [{ id: 1, role: 'owner' }, { id: 99, role: 'super_admin' }]) {
    db = dbLeads();
    c = ctrlLeads(db);
    res = criarRes();
    await c.atualizarLead(criarReq({ empresa_id: 5, user, params: { id: '7' }, body: { whatsapp_optout: false } }), res);
    assert.strictEqual(res.statusCode, 200, JSON.stringify(user));
    res = criarRes();
    await c.atualizarLeadsEmMassa(criarReq({ empresa_id: 5, user, body: { ids: [1, 2], whatsapp_optout: false } }), res);
    assert.strictEqual(res.statusCode, 200, JSON.stringify(user));
  }
});
