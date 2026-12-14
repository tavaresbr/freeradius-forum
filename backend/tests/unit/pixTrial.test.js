// pix-trial: prova de posse (IDOR) e aviso de sessao aberta em outro aparelho.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };

const PAG = { id: 4, mac: 'aa:bb:cc:dd:ee:ff', ip: '10.0.0.5', cpf: '529.982.247-25', cliente_id: 77, portal_id: 2, plano_id: 9, empresa_id: 5, status: 'aguardando', trial_liberado_em: null,
  mikrotik_id: 3, plano_nome: 'Plano 1h', portal_config: JSON.stringify({ pix_trial_enabled: true, pix_trial_duracao_minutos: 5 }) };

function montar({ sessaoResp = {}, pagExtra = {}, trials = [], saldo = false, saldoErro = false } = {}) {
  const estado = { acesso: 0, tratar: [] };
  const db = criarDb(async (sql, p) => {
    if (/FROM pagamentos p LEFT JOIN planos/.test(sql)) {
      // so devolve o registro se a prova de posse bater (id + mp_pagamento_id + mac)
      return [[(p[0] === 4 && p[1] === '999' && String(p[2]).toLowerCase() === PAG.mac) ? { ...PAG, ...pagExtra } : undefined]];
    }
    if (/trial_liberado_em IS NOT NULL/.test(sql)) { estado.paramsTrials = p; return [trials]; }
    if (/SELECT attribute, value FROM radcheck/.test(sql)) {
      if (saldoErro) throw new Error('db fora');
      return [saldo ? [{ attribute: 'Cleartext-Password', value: 'senhaPaga' }, { attribute: 'Max-All-Session', value: '3600' }] : []];
    }
    if (/COALESCE\(SUM/.test(sql)) return [[{ usado: 600 }]];
    return undefined;
  });
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k];
  const mod = carregar('src/controllers/pagamentoController.js', {
    db,
    extras: {
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}) },
      'src/controllers/authTempController.js': { gerarAcessoTemporario: async () => { estado.acesso++; return { username: '52998224725', password: 'senhaNova1', gateway: 'hs.local' }; } },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({ tipo: 'mikrotik' }) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async (a) => { estado.tratar.push(a); return sessaoResp; } },
    },
  });
  return { mod, db, estado };
}
const chamar = async (mod, body) => { const res = criarRes(); const un = silencia(); try { await mod.liberarPixTrial(criarReq({ body }), res); } finally { un(); } return res; };
const gravouTrial = (db) => db.calls.some((c) => /SET trial_liberado_em = NOW\(\)/.test(c.sql));
const BOM = { pagamento_id: 4, mp_pagamento_id: '999', mac: 'AA:BB:CC:DD:EE:FF' };

test('pix-trial: sem mp_pagamento_id ou mac => 400 (so o id interno nao basta)', async () => {
  const { mod, estado } = montar();
  assert.strictEqual((await chamar(mod, { pagamento_id: 4 })).statusCode, 400);
  assert.strictEqual((await chamar(mod, { pagamento_id: 4, mp_pagamento_id: '999' })).statusCode, 400);
  assert.strictEqual(estado.acesso, 0);
});

test('pix-trial: id certo com mp_pagamento_id ou MAC de outro => 404 e o RADIUS NAO e tocado (IDOR)', async () => {
  const { mod, db, estado } = montar();
  assert.strictEqual((await chamar(mod, { ...BOM, mp_pagamento_id: '123' })).statusCode, 404);
  assert.strictEqual((await chamar(mod, { ...BOM, mac: '11:22:33:44:55:66' })).statusCode, 404);
  assert.strictEqual(estado.acesso, 0);
  assert.ok(!gravouTrial(db));
});

test('pix-trial: prova certa e sem sessao aberta => credenciais como antes e trial gravado', async () => {
  const { mod, db, estado } = montar();
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.ok, true);
  assert.strictEqual(res.body.password, 'senhaNova1');
  assert.strictEqual(estado.acesso, 1);
  assert.ok(gravouTrial(db));
  assert.deepStrictEqual(estado.tratar, [{ username: 'e5_52998224725', mac: PAG.mac, empresaId: 5, manterMesmoAparelho: true }]);
});

test('pix-trial: CPF conectado em OUTRO aparelho => requer_desconexao, sem tocar no RADIUS nem gastar trial', async () => {
  const { mod, db, estado } = montar({ sessaoResp: { requer_desconexao: true, sessao_ativa: { desde: null, aparelho: '…64:F4' } } });
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.ok, false);
  assert.strictEqual(res.body.requer_desconexao, true);
  assert.strictEqual(res.body.username, 'e5_52998224725');
  assert.ok(!res.body.password, 'nenhuma senha antes de o titular decidir');
  assert.strictEqual(estado.acesso, 0);
  assert.ok(!gravouTrial(db));
});

test('pix-trial: CPF com saldo ativo => ja_tem_acesso, NADA regravado (radcheck, trial_liberado_em), sem credenciais', async () => {
  const { mod, db, estado } = montar({ saldo: true });
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(res.body.ok, false);
  assert.strictEqual(res.body.ja_tem_acesso, true);
  assert.ok(!res.body.password && !res.body.username && !res.body.gateway);
  assert.strictEqual(estado.acesso, 0, 'gerarAcessoTemporario (que apaga radcheck/radreply) nao roda');
  assert.ok(!gravouTrial(db), 'nao gasta o limite de trials');
  assert.deepStrictEqual(estado.tratar, [], 'nem chega a olhar sessao aberta');
  assert.ok(!db.calls.some((c) => /^(DELETE|INSERT|UPDATE)/.test(c.sql)));
});

test('pix-trial: erro de banco ao conferir o saldo => 503 e o trial NAO e liberado', async () => {
  const { mod, db, estado } = montar({ saldoErro: true });
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 503);
  assert.strictEqual(estado.acesso, 0);
  assert.ok(!gravouTrial(db));
});

test('pix-trial: 1 vez por pagamento — trial_liberado_em preenchido => 409 ja_liberado e o RADIUS NAO e tocado', async () => {
  const { mod, db, estado } = montar({ pagExtra: { trial_liberado_em: new Date() } });
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 409);
  assert.strictEqual(res.body.ja_liberado, true);
  assert.strictEqual(estado.acesso, 0);
  assert.ok(!gravouTrial(db));
});

test('pix-trial: pagamento ja aprovado ou expirado => 409 sem tocar no RADIUS', async () => {
  for (const status of ['approved', 'expirado']) {
    const { mod, estado } = montar({ pagExtra: { status } });
    const res = await chamar(mod, BOM);
    assert.strictEqual(res.statusCode, 409);
    assert.ok(!res.body.ja_liberado);
    assert.strictEqual(estado.acesso, 0);
  }
});

test('pix-trial: a 2a chamada do MESMO pagamento (depois de liberado) nao regrava credenciais', async () => {
  const { mod, estado } = montar();
  assert.strictEqual((await chamar(mod, BOM)).statusCode, 200);
  assert.strictEqual(estado.acesso, 1);
  // o banco real passaria a ter trial_liberado_em; simulado com um 2o modulo ja marcado
  const { mod: mod2, estado: estado2 } = montar({ pagExtra: { trial_liberado_em: new Date() } });
  assert.strictEqual((await chamar(mod2, BOM)).statusCode, 409);
  assert.strictEqual(estado2.acesso, 0);
});

test('pix-trial: o limite de 2 trials/24h tambem vale por MAC (trocar de CPF nao contorna)', async () => {
  const agora = new Date().toISOString();
  const { mod, estado } = montar({ trials: [{ id: 1, status: 'aguardando', trial_liberado_em: agora }, { id: 2, status: 'aguardando', trial_liberado_em: agora }] });
  const res = await chamar(mod, BOM);
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(estado.acesso, 0);
  assert.deepStrictEqual(estado.paramsTrials, ['52998224725', 'aa:bb:cc:dd:ee:ff']);
});

test('PIX gerar: CPF com digitos verificadores invalidos => 400 antes de qualquer cobranca', async () => {
  const db = criarDb(async (sql) => {
    if (/FROM planos WHERE id/.test(sql)) return [[{ id: 9, empresa_id: 5, valor: 5, nome: 'P', mikrotik_id: 3 }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: { access_token: 'APP_USR-x' } }]];
    return undefined;
  });
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k];
  const mod = carregar('src/controllers/pagamentoController.js', { db });
  const res = criarRes(); const un = silencia();
  try { await mod.gerarPagamento(criarReq({ body: { plano_id: 9, mac: 'aa:bb:cc:dd:ee:ff', ip: '10.0.0.5', cpf: '111.111.111-11' } }), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 400);
  assert.ok(!db.calls.some((c) => /^INSERT INTO pagamentos/.test(c.sql)));
});

test('baseUrlPublica ignora X-Forwarded-Host (o host do webhook nao e escolhido pelo cliente)', () => {
  const { baseUrlPublica } = require('../../src/utils/baseUrl');
  const antes = process.env.SYSTEM_DOMAIN;
  delete process.env.SYSTEM_DOMAIN;
  assert.strictEqual(baseUrlPublica({ headers: { host: 'hotspot.exemplo.com', 'x-forwarded-host': 'evil.com' } }), 'https://hotspot.exemplo.com');
  process.env.SYSTEM_DOMAIN = 'fixo.exemplo.com';
  assert.strictEqual(baseUrlPublica({ headers: { host: 'outro.com', 'x-forwarded-host': 'evil.com' } }), 'https://fixo.exemplo.com');
  assert.strictEqual(baseUrlPublica({ headers: { host: 'a.com"><x' } }).includes('"'), false);
  if (antes === undefined) delete process.env.SYSTEM_DOMAIN; else process.env.SYSTEM_DOMAIN = antes;
});
