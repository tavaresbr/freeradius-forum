// Achados da 10a leva: teto em degraus por IP, estorno revoga so o username do pagamento (MP e Asaas),
// data.id numerico no webhook MP, normalizarIp, limparTextoVar/hostSeguro e contexto do portal por empresa.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const limparSrc = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const CPF = '52998224725';

// ---------- 1. degraus do teto por IP ----------
test('limiters: ate 3 MACs = 10x, 4+ MACs = 5x (nunca 1x)', async () => {
  limparSrc();
  const rl = require('../../src/middleware/rateLimiters');
  const express = require('express');
  const http = require('node:http');
  const app = express();
  app.use(express.json());
  app.post('/', rl.voucherFalhasLimiters[0], rl.voucherFalhasLimiters[1], rl.voucherFalhasLimiters[2], (req, res) => res.status(400).json({}));
  const srv = await new Promise((r) => { const s = http.createServer(app).listen(0, () => r(s)); });
  const post = (mac) => new Promise((resolve, reject) => {
    const data = JSON.stringify({ mac });
    const rq = http.request({ port: srv.address().port, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    rq.on('error', reject); rq.end(data);
  });
  try {
    // 5 MACs distintos, 1 falha cada: passa a ser 5x (limite base 8 => 40); 1 falha por MAC nunca trava o aparelho
    let travou = null;
    for (let i = 0; i < 60; i++) {
      const s = await post(`aa:bb:cc:dd:00:${i.toString(16).padStart(2, '0')}`);
      if (s === 429) { travou = i; break; }
    }
    assert.ok(travou !== null && travou > 8 && travou <= 45, `esperava travar perto de 40, travou em ${travou}`);
  } finally { srv.close(); }
});

// ---------- 2. revogacao so do username do pagamento ----------
function montarRevogacao({ outroVigente = false, sessao = null, desconectaFalha = false } = {}) {
  limparSrc();
  const desconexoes = [];
  const db = criarDb(async (sql) => {
    if (/status = 'approved' AND id <> \?/.test(sql)) return [outroVigente ? [{ id: 11 }] : []];
    return undefined;
  });
  const mod = carregar('src/utils/revogarAcessoPagamento.js', {
    db,
    extras: {
      'src/utils/leadUtils.js': { verificarSaldoRadius: async () => ({ existe: false }) },
      'src/utils/sessaoAtiva.js': {
        buscarSessaoAtiva: async () => sessao,
        desconectarSessao: async (a) => { desconexoes.push(a); if (desconectaFalha) throw new Error('coa fora'); return { ok: true }; },
      },
    },
  });
  return { mod, db, desconexoes };
}
const PAG = { id: 10, mac: 'aa:bb:cc:dd:ee:ff', empresa_id: 5, cpf: '529.982.247-25' };

test('revogar: apaga so o username derivado do pagamento, com empresa_id em radius_users, e derruba a sessao dele', async () => {
  const { mod, db, desconexoes } = montarRevogacao({ sessao: { radacctid: 1 } });
  assert.strictEqual(await mod.removerAcessoSeSemOutroPagamento(PAG), true);
  const dels = db.calls.filter((c) => /^DELETE/.test(c.sql));
  assert.strictEqual(dels.length, 4);
  assert.ok(dels.every((c) => c.params[0] === `e5_${CPF}`));
  assert.deepStrictEqual(dels[3].params, [`e5_${CPF}`, 5]);
  assert.ok(!db.calls.some((c) => /callingstationid|mac = /.test(c.sql) && /^DELETE/.test(c.sql)), 'nada por MAC');
  assert.strictEqual(desconexoes.length, 1);
  assert.strictEqual(desconexoes[0].username, `e5_${CPF}`);
});

test('revogar: sem CPF usa o MAC; username antigo sem prefixo da propria empresa e respeitado', async () => {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/status = 'approved' AND id <> \?/.test(sql)) return [[]];
    if (/FROM radius_users WHERE username/.test(sql)) return [[{ empresa_id: 5 }]];
    return undefined;
  });
  const mod = carregar('src/utils/revogarAcessoPagamento.js', { db, extras: { 'src/utils/leadUtils.js': { verificarSaldoRadius: async () => ({}) }, 'src/utils/sessaoAtiva.js': { buscarSessaoAtiva: async () => null } } });
  await mod.removerAcessoSeSemOutroPagamento({ ...PAG, cpf: null });
  assert.strictEqual(db.calls.find((c) => /^DELETE FROM radcheck/.test(c.sql)).params[0], 'aa:bb:cc:dd:ee:ff');
});

test('revogar: outro pagamento vigente poupa; falha ao desconectar nao impede a revogacao', async () => {
  let r = montarRevogacao({ outroVigente: true });
  assert.strictEqual(await r.mod.removerAcessoSeSemOutroPagamento(PAG), false);
  assert.ok(!r.db.calls.some((c) => /^DELETE/.test(c.sql)));
  r = montarRevogacao({ sessao: { radacctid: 1 }, desconectaFalha: true });
  const un = silencia();
  try { assert.strictEqual(await r.mod.removerAcessoSeSemOutroPagamento(PAG), true); } finally { un(); }
  assert.strictEqual(r.db.calls.filter((c) => /^DELETE/.test(c.sql)).length, 4);
});

// ---------- 3. Asaas estorno ----------
function montarAsaas({ statusPag = 'approved', cobranca = { status: 'REFUNDED', externalReference: 'pag_7_emp_3' }, affected = 1, outroVigente = false } = {}) {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/FROM pagamentos WHERE id = \?/.test(sql)) return [[{ id: 7, empresa_id: 3, status: statusPag, mp_pagamento_id: 'pay_abc', gateway: 'asaas', mac: 'aa:bb:cc:dd:ee:ff', cpf: CPF }]];
    if (/^UPDATE pagamentos SET status = \?/.test(sql)) return [{ affectedRows: affected }];
    if (/status = 'approved' AND id <> \?/.test(sql)) return [outroVigente ? [{ id: 8 }] : []];
    return undefined;
  });
  const mod = carregar('src/services/asaasPagamento.js', {
    db,
    extras: {
      'src/utils/asaasClient.js': { carregarConfig: async () => ({ api_key: 'k' }), obterCobranca: async () => cobranca, STATUS_PAGO: ['CONFIRMED', 'RECEIVED'] },
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}) },
      'src/utils/cupons.js': { registrarUsoCupom: async () => {} },
      'src/utils/leadUtils.js': { verificarSaldoRadius: async () => ({}) },
      'src/utils/sessaoAtiva.js': { buscarSessaoAtiva: async () => null },
    },
  });
  return { mod, db };
}

test('asaas estorno: REFUNDED/chargeback relidos na API marcam o status e revogam so o username', async () => {
  for (const [st, esperado] of [['REFUNDED', 'refunded'], ['CHARGEBACK_REQUESTED', 'charged_back'], ['CHARGEBACK_DISPUTE', 'charged_back']]) {
    const { mod, db } = montarAsaas({ cobranca: { status: st, externalReference: 'pag_7_emp_3' } });
    assert.strictEqual(await mod.estornarPagamentoAsaas(7), 'revogado');
    const up = db.calls.find((c) => /^UPDATE pagamentos SET status = \?/.test(c.sql));
    assert.deepStrictEqual(up.params, [esperado, 7, 3]);
    assert.match(up.sql, /status = 'approved'/);
    assert.strictEqual(db.calls.find((c) => /^DELETE FROM radcheck/.test(c.sql)).params[0], `e3_${CPF}`);
  }
});

test('asaas estorno: so approved, referencia certa, status real da API, idempotente, outro vigente poupa', async () => {
  let r = montarAsaas({ statusPag: 'aguardando' });
  assert.strictEqual(await r.mod.estornarPagamentoAsaas(7), 'ignorado');
  r = montarAsaas({ cobranca: { status: 'REFUNDED', externalReference: 'pag_99_emp_3' } });
  const un = silencia();
  try { assert.strictEqual(await r.mod.estornarPagamentoAsaas(7), 'ignorado'); } finally { un(); }
  assert.ok(!r.db.calls.some((c) => /^UPDATE pagamentos SET status/.test(c.sql)));
  r = montarAsaas({ cobranca: { status: 'RECEIVED', externalReference: 'pag_7_emp_3' } }); // webhook diz estorno mas a API nao
  assert.strictEqual(await r.mod.estornarPagamentoAsaas(7), 'ignorado');
  r = montarAsaas({ affected: 0 });
  assert.strictEqual(await r.mod.estornarPagamentoAsaas(7), 'ignorado');
  assert.ok(!r.db.calls.some((c) => /^DELETE/.test(c.sql)));
  r = montarAsaas({ outroVigente: true });
  assert.strictEqual(await r.mod.estornarPagamentoAsaas(7), 'mantido');
});

test('webhook asaas: eventos de estorno chamam a rotina de estorno, nao a de confirmacao', async () => {
  limparSrc();
  const TOKEN = 'a'.repeat(48);
  const chamadas = [];
  const db = criarDb(async (sql) => (/FROM pagamentos WHERE mp_pagamento_id/.test(sql) ? [[{ id: 7 }]] : undefined));
  const mod = carregar('src/controllers/asaasController.js', {
    db,
    extras: {
      'src/utils/asaasClient.js': { empresaPorWebhookToken: async () => ({ empresaId: 3 }) },
      'src/services/asaasPagamento.js': {
        confirmarPagamentoAsaas: async (id) => { chamadas.push(['conf', id]); return 'approved'; },
        estornarPagamentoAsaas: async (id) => { chamadas.push(['est', id]); return 'revogado'; },
      },
    },
  });
  for (const event of ['PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE']) {
    const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
    const un = silencia();
    try { await mod.webhook(criarReq({ params: { token: TOKEN }, body: { event, payment: { id: 'pay_abc' } } }), res); } finally { un(); }
    assert.strictEqual(res.statusCode, 200);
  }
  assert.deepStrictEqual(chamadas, [['est', 7], ['est', 7], ['est', 7]]);
});

// ---------- 4. webhook MP com data.id nao numerico ----------
test('webhook MP: data.id nao numerico => 200 sem chamar a API do MP', async () => {
  limparSrc();
  const db = criarDb();
  const mod = carregar('src/controllers/pagamentoController.js', {
    db,
    extras: {
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}), removerUsuarioPorMac: async () => {} },
      'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => ({}) },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
    },
  });
  const axios = require('axios');
  let chamou = false;
  axios.get = async () => { chamou = true; return { data: {} }; };
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  const un = silencia();
  try { await mod.notificacaoWebhook(criarReq({ body: { type: 'payment', data: { id: '1/../../x?y=1' } } }), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(chamou, false);
  assert.strictEqual(db.calls.length, 0);
});

// ---------- 5. normalizarIp ----------
test('normalizarIp: zone id e texto longo viram vazio; IPs validos seguem', () => {
  const { normalizarIp } = require('../../src/utils/entradaSegura');
  assert.strictEqual(normalizarIp('fe80::1%eth0'), '');
  assert.strictEqual(normalizarIp('10.0.0.9'), '10.0.0.9');
  assert.strictEqual(normalizarIp('2001:db8::1'), '2001:db8::1');
  assert.strictEqual(normalizarIp('::ffff:' + '1'.repeat(50)), '');
});

// ---------- 6. limparTextoVar / hostSeguro ----------
test('limparTextoVar: nomes com ponto sem espaco ficam; dominios e links continuam bloqueados', () => {
  const { limparTextoVar, hostSeguro } = require('../../src/utils/textoMensagemSegura');
  assert.strictEqual(limparTextoVar('Ana.Paula'), 'Ana.Paula');
  assert.strictEqual(limparTextoVar('Dr.Carlos'), 'Dr.Carlos');
  assert.strictEqual(limparTextoVar('J.R. Silva'), 'J.R. Silva');
  for (const ruim of ['bit.ly/x', 'site.com', 'www.x.com.br', 'evil.COM/x', 'https://a.b']) assert.strictEqual(limparTextoVar(ruim), 'Cliente', ruim);
  assert.strictEqual(limparTextoVar('Ana site.com ok'), 'Ana ok');
  assert.strictEqual(hostSeguro('hotspot_1.lan'), true);
  assert.strictEqual(hostSeguro('hs.local:8080'), true);
  for (const ruim of ['a b', 'a/b', 'a@b', 'a:b:c', 'x.com:80/y', '']) assert.strictEqual(hostSeguro(ruim), false, ruim);
});

// ---------- 7. contexto do portal por empresa ----------
test('carregarContextoPortal: o fallback por MAC so olha equipamentos da mesma empresa', async () => {
  limparSrc();
  const db = criarDb(async (sql) => {
    if (/FROM portal_contexts WHERE mikrotik_id/.test(sql)) return [[]];
    if (/FROM portal_contexts pc/.test(sql)) return [[{ contexto: '{"a":1}' }]];
    return undefined;
  });
  const mod = carregar('src/gateways/gatewayLiberacao.js', { db });
  const ctx = await mod.carregarContextoPortal(4, 'aa:bb:cc:dd:ee:ff');
  assert.deepStrictEqual(ctx, { a: 1 });
  const fb = db.calls.find((c) => /FROM portal_contexts pc/.test(c.sql));
  assert.match(fb.sql, /empresa_id = mk\.empresa_id/);
  assert.strictEqual(fb.params[0], 4);
});
