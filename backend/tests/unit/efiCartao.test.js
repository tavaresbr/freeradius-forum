// Efí (cartao, API Cobrancas): confirmacao relendo a cobranca, referencia/valor, recusa, estorno, notificacao e a
// ponte da biblioteca do navegador (so caminhos conhecidos; nada de dado de cartao em claro no servidor).
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarReq, criarRes: criarResBase } = require('../helpers/mocks');
const criarRes = () => { const res = criarResBase(); res.sendStatus = (c) => { res.statusCode = c; return res; }; return res; };

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const limpar = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const rodar = async (fn) => { const un = silencia(); try { return await fn(); } finally { un(); } };

const CONTA = '0123456789abcdef0123456789abcdef';
const CFG = { client_id: 'i', client_secret: 's', payee_code: CONTA, cartao: '1' };
const PAG = { id: 7, empresa_id: 3, plano_id: 9, status: 'aguardando', valor: 500, mp_pagamento_id: '4821', gateway: 'efi', metodo_pagamento: 'cartao',
  mac: 'aa:bb:cc:dd:ee:ff', ip: null, nome_plano: 'Plano 3 horas', cpf: '52998224725', cliente_id: 1, portal_id: 2, telefone: null };
const COB = { charge_id: 4821, status: 'approved', total: 500, custom_id: 'pag_7_emp_3' };

function montarServico({ cobranca = COB, pag = PAG, marcador = 1 } = {}) {
  const estado = { liberou: 0, removeu: 0, contexto: null };
  const db = criarDb(async (sql) => {
    if (/FROM pagamentos WHERE id = \?/.test(sql)) return [[pag]];
    if (/FROM planos/.test(sql)) return [[{ duracao_minutos: 180 }]];
    if (/SET liberado_em = NOW\(\)/.test(sql)) return [{ affectedRows: marcador }];
    if (/UPDATE pagamentos SET status = \?/.test(sql)) return [{ affectedRows: 1 }];
    return undefined;
  });
  limpar();
  const real = carregar('src/utils/efiClient.js', { db });
  limpar();
  const mod = carregar('src/services/efiPagamento.js', {
    db,
    extras: {
      'src/utils/efiClient.js': { ...real, carregarConfig: async () => CFG, obterCobrancaCartao: async () => cobranca },
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async (o) => { estado.liberou++; estado.contexto = o.contexto_tipo; return {}; } },
      'src/utils/cupons.js': { registrarUsoCupom: async () => {} },
      'src/utils/revogarAcessoPagamento.js': { removerAcessoSeSemOutroPagamento: async () => { estado.removeu++; return true; } },
    },
  });
  return { mod, db, estado };
}
const sqlDe = (db, re) => db.calls.find((c) => re.test(c.sql));

test('efi cartao: cobranca approved com referencia e valor certos => aprova e libera', async () => {
  const { mod, db, estado } = montarServico();
  assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'approved');
  assert.ok(sqlDe(db, /SET status = 'approved'/));
  assert.strictEqual(estado.liberou, 1);
  assert.strictEqual(estado.contexto, 'pagamento_cartao');
});

test('efi cartao: referencia de outro pagamento, outra cobranca ou valor diferente => nao aprova', async () => {
  for (const cobranca of [
    { ...COB, custom_id: 'pag_8_emp_3' },
    { ...COB, custom_id: null },
    { ...COB, charge_id: 9999 },
    { ...COB, total: 100 },
    { ...COB, total: 5 },
  ]) {
    const { mod, db, estado } = montarServico({ cobranca });
    assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'ignorado');
    assert.ok(!sqlDe(db, /SET status = 'approved'/));
    assert.strictEqual(estado.liberou, 0);
  }
});

test('efi cartao: waiting => pending; unpaid => rejected sem liberar', async () => {
  let m = montarServico({ cobranca: { ...COB, status: 'waiting' } });
  assert.strictEqual(await rodar(() => m.mod.confirmarPagamentoEfi(7)), 'pending');
  assert.strictEqual(m.estado.liberou, 0);
  m = montarServico({ cobranca: { ...COB, status: 'unpaid' } });
  assert.strictEqual(await rodar(() => m.mod.confirmarPagamentoEfi(7)), 'rejected');
  assert.ok(sqlDe(m.db, /SET status = 'rejected'/));
  assert.strictEqual(m.estado.liberou, 0);
});

test('efi cartao: ja aprovado e liberado (notificacao repetida) nao libera de novo', async () => {
  const { mod, estado } = montarServico({ pag: { ...PAG, status: 'approved' }, marcador: 0 });
  assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'approved');
  assert.strictEqual(estado.liberou, 0);
});

test('efi cartao: estorno/contestacao de pagamento aprovado revoga; cobranca ainda paga ou de outra referencia nao', async () => {
  let m = montarServico({ pag: { ...PAG, status: 'approved' }, cobranca: { ...COB, status: 'refunded' } });
  assert.strictEqual(await rodar(() => m.mod.estornarCartaoEfi(7)), 'revogado');
  assert.ok(sqlDe(m.db, /UPDATE pagamentos SET status = \?/).params.includes('refunded'));
  m = montarServico({ pag: { ...PAG, status: 'approved' }, cobranca: { ...COB, status: 'contested' } });
  assert.strictEqual(await rodar(() => m.mod.estornarCartaoEfi(7)), 'revogado');
  assert.ok(sqlDe(m.db, /UPDATE pagamentos SET status = \?/).params.includes('charged_back'));
  m = montarServico({ pag: { ...PAG, status: 'approved' }, cobranca: { ...COB, status: 'paid' } });
  assert.strictEqual(await rodar(() => m.mod.estornarCartaoEfi(7)), 'ignorado');
  m = montarServico({ pag: { ...PAG, status: 'approved' }, cobranca: { ...COB, status: 'refunded', custom_id: 'pag_9_emp_3' } });
  assert.strictEqual(await rodar(() => m.mod.estornarCartaoEfi(7)), 'ignorado');
  assert.strictEqual(m.estado.removeu, 0);
  m = montarServico({ cobranca: { ...COB, status: 'refunded' } }); // ainda aguardando: nada a revogar
  assert.strictEqual(await rodar(() => m.mod.estornarCartaoEfi(7)), 'ignorado');
});

test('efiClient: cartaoAtivo exige credenciais, identificador de conta valido e opcao ligada (sem certificado)', () => {
  limpar();
  const efi = carregar('src/utils/efiClient.js', { db: criarDb() });
  assert.strictEqual(efi.cartaoAtivo(CFG), true);
  assert.strictEqual(efi.cartaoAtivo({ ...CFG, cartao: '0' }), false);
  assert.strictEqual(efi.cartaoAtivo({ ...CFG, payee_code: '' }), false);
  assert.strictEqual(efi.cartaoAtivo({ ...CFG, payee_code: 'abc"><script>' }), false);
  assert.strictEqual(efi.cartaoAtivo({ ...CFG, client_secret: '' }), false);
  assert.strictEqual(efi.pixAtivo({ ...CFG, ativo: '1' }), false, 'cartao ligado nao liga o PIX');
});

function montarClienteHttp(respostas) {
  const chamadas = [];
  const axios = async (o) => {
    chamadas.push(o);
    const r = respostas.find(([re]) => re.test(o.url));
    if (!r) throw new Error('sem resposta para ' + o.url);
    return { status: 200, data: typeof r[1] === 'function' ? r[1](o) : r[1] };
  };
  limpar();
  const efi = carregar('src/utils/efiClient.js', { db: criarDb(), extras: { 'node_modules/axios': axios } });
  return { efi, chamadas };
}

test('efiClient: cobranca de cartao usa a API Cobrancas sem certificado, valor em centavos e so o token do cartao', async () => {
  const { efi, chamadas } = montarClienteHttp([
    [/\/v1\/authorize$/, { access_token: 'tk', expires_in: 600 }],
    [/\/v1\/charge\/one-step$/, { code: 200, data: { charge_id: 4821, status: 'approved', total: 500 } }],
  ]);
  const r = await efi.criarCobrancaCartao({ ...CFG, ambiente: 'homologacao' }, {
    valorCentavos: 500, descricao: 'Plano 3 horas', referencia: 'pag_7_emp_3', paymentToken: 'a'.repeat(40),
    titular: { nome: 'JOAO DA SILVA', cpf: '529.982.247-25', email: 'j@exemplo.com', telefone: '5593992342949' },
    notificationUrl: 'https://painel.exemplo/api/pagamentos/efi/notificacao/x',
  });
  assert.deepStrictEqual(r, { id: '4821', status: 'approved', motivo: null });
  assert.ok(chamadas[0].url.startsWith('https://cobrancas-h.api.efipay.com.br/'));
  assert.ok(!chamadas[0].httpsAgent && !chamadas[1].httpsAgent, 'API Cobrancas nao usa o certificado do Pix');
  const corpo = chamadas[1].data;
  assert.deepStrictEqual(corpo.items, [{ name: 'Plano 3 horas', value: 500, amount: 1 }]);
  assert.strictEqual(corpo.metadata.custom_id, 'pag_7_emp_3');
  const cc = corpo.payment.credit_card;
  assert.strictEqual(cc.installments, 1);
  assert.strictEqual(cc.payment_token, 'a'.repeat(40));
  assert.deepStrictEqual(cc.customer, { name: 'JOAO DA SILVA', cpf: '52998224725', email: 'j@exemplo.com', phone_number: '93992342949' });
  assert.ok(!/card_number|cvv|"number"|expiration/i.test(JSON.stringify(corpo)), 'nenhum dado de cartao em claro');
});

test('efiClient: token de cartao malformado nem chama a Efí; recusa devolve o motivo', async () => {
  const { efi, chamadas } = montarClienteHttp([
    [/\/v1\/authorize$/, { access_token: 'tk', expires_in: 600 }],
    [/\/v1\/charge\/one-step$/, { code: 200, data: { charge_id: 5, status: 'unpaid', refusal: { reason: 'Cartao recusado', retry: true } } }],
  ]);
  await assert.rejects(() => efi.criarCobrancaCartao(CFG, { valorCentavos: 500, referencia: 'r', paymentToken: '../x', titular: {} }), /inválidos/);
  assert.strictEqual(chamadas.length, 0);
  const r = await efi.criarCobrancaCartao(CFG, { valorCentavos: 500, referencia: 'r', paymentToken: 'b'.repeat(40), titular: { nome: 'A B', cpf: '52998224725' } });
  assert.deepStrictEqual(r, { id: '5', status: 'unpaid', motivo: 'Cartao recusado' });
});

function montarControlador({ dono = { empresaId: 3, cfg: CFG }, eventos = [], pag = { id: 7, status: 'aguardando' }, http } = {}) {
  const estado = { confirmou: [], estornou: [], http: [] };
  const db = criarDb(async (sql) => (/FROM pagamentos WHERE mp_pagamento_id/.test(sql) ? [[pag].filter(Boolean)] : undefined));
  limpar();
  const real = carregar('src/utils/efiClient.js', { db });
  limpar();
  const axios = async (o) => { estado.http.push(o); return http ? http(o) : { status: 200, data: '{"code":200,"data":"ok"}' }; };
  const ctrl = carregar('src/controllers/efiController.js', {
    db,
    extras: {
      'node_modules/axios': axios,
      'src/utils/efiClient.js': { ...real, empresaPorWebhookToken: async () => dono, obterNotificacao: async () => eventos },
      'src/services/efiPagamento.js': {
        confirmarPagamentoEfi: async (id) => { estado.confirmou.push(id); return 'approved'; },
        estornarCartaoEfi: async (id) => { estado.estornou.push(id); return 'revogado'; },
      },
    },
  });
  return { ctrl, db, estado };
}

test('notificacao efi: token desconhecido => 404; corpo sem aviso valido => 200 sem consultar nada', async () => {
  let m = montarControlador({ dono: null });
  let res = criarRes();
  await rodar(() => m.ctrl.notificacaoCartao(criarReq({ params: { token: 'x' }, body: { notification: 'abc-123-def-456' } }), res));
  assert.strictEqual(res.statusCode, 404);
  m = montarControlador();
  res = criarRes();
  await rodar(() => m.ctrl.notificacaoCartao(criarReq({ params: { token: 't' }, body: { notification: '../../etc' } }), res));
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(m.db.calls.length, 0);
});

test('notificacao efi: aponta a cobranca; pagamento pendente e confirmado e aprovado vai para o estorno (sempre relendo)', async () => {
  const eventos = [{ identifiers: { charge_id: 4821 }, status: { current: 'paid' }, custom_id: 'pag_999_emp_1' }];
  let m = montarControlador({ eventos });
  let res = criarRes();
  await rodar(() => m.ctrl.notificacaoCartao(criarReq({ params: { token: 't' }, body: { notification: '7dd52fed-3d0a-42c8-b3fb-fc24f1d75303' } }), res));
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(m.estado.confirmou, [7]);
  const busca = m.db.calls.find((c) => /FROM pagamentos WHERE mp_pagamento_id/.test(c.sql));
  assert.deepStrictEqual(busca.params, ['4821', 3], 'so na empresa do token');
  m = montarControlador({ eventos, pag: { id: 7, status: 'approved' } });
  await rodar(() => m.ctrl.notificacaoCartao(criarReq({ params: { token: 't' }, body: { notification: '7dd52fed-3d0a-42c8-b3fb-fc24f1d75303' } }), criarRes()));
  assert.deepStrictEqual(m.estado.estornou, [7]);
  m = montarControlador({ eventos, pag: null });
  await rodar(() => m.ctrl.notificacaoCartao(criarReq({ params: { token: 't' }, body: { notification: '7dd52fed-3d0a-42c8-b3fb-fc24f1d75303' } }), criarRes()));
  assert.deepStrictEqual([m.estado.confirmou, m.estado.estornou], [[], []]);
});

const pedido = (method, alvo, caminho, extra = {}) => {
  const req = criarReq({ params: { alvo, caminho: caminho.split('/') }, ...extra });
  req.method = method;
  const cab = extra.cabecalhos || {};
  req.get = (h) => cab[h.toLowerCase()];
  req.query = extra.query || {};
  return req;
};
const resPonte = () => { const res = criarRes(); res.set = () => res; res.type = () => res; res.send = (b) => { res.body = b; return res; }; return res; };

test('ponte da biblioteca efi: so repassa os caminhos conhecidos, para o host certo', async () => {
  const m = montarControlador();
  const recusados = [
    ['GET', 'cob', 'v1/charge/1'], ['POST', 'cob', 'v1/charge/one-step'], ['GET', 'cob', 'v1/card/' + CONTA + '/jsonp'],
    ['GET', 'tok', 'card'], ['POST', 'tok', 'salt'], ['GET', 'outro', 'v1/pubkey'], ['GET', 'cob', '../v1/pubkey'],
    ['GET', 'cob', 'v1/pubkey/extra'], ['GET', '__proto__', 'v1/pubkey'], ['GET', 'cobh', 'v1/card/x/jsonp'],
  ];
  for (const [metodo, alvo, caminho] of recusados) {
    const res = resPonte();
    await rodar(() => m.ctrl.proxyLib(pedido(metodo, alvo, caminho), res));
    assert.strictEqual(res.statusCode, 404, `${metodo} ${alvo}/${caminho}`);
  }
  assert.strictEqual(m.estado.http.length, 0);

  let res = resPonte();
  await rodar(() => m.ctrl.proxyLib(pedido('GET', 'cob', 'v1/pubkey', { query: { code: CONTA, callback: 'x' } }), res));
  assert.strictEqual(m.estado.http[0].url, 'https://cobrancas.api.efipay.com.br/v1/pubkey');
  assert.deepStrictEqual(m.estado.http[0].params, { code: CONTA }, 'so parametros conhecidos');
  res = resPonte();
  await rodar(() => m.ctrl.proxyLib(pedido('GET', 'tok', 'salt', { cabecalhos: { 'account-code': CONTA, cookie: 'a=b', authorization: 'Bearer x' } }), res));
  assert.strictEqual(m.estado.http[1].url, 'https://tokenizer.sejaefi.com.br/salt');
  assert.strictEqual(m.estado.http[1].headers['Account-code'], CONTA);
  assert.ok(!('cookie' in m.estado.http[1].headers) && !('authorization' in m.estado.http[1].headers) && !m.estado.http[1].headers.Authorization);
  res = resPonte();
  await rodar(() => m.ctrl.proxyLib(pedido('POST', 'tok', 'card', { body: { data: 'CIFRADO==', number: '4111111111111111' } }), res));
  assert.deepStrictEqual(m.estado.http[2].data, { data: 'CIFRADO==' }, 'so o texto cifrado segue');
  res = resPonte();
  await rodar(() => m.ctrl.proxyLib(pedido('POST', 'tok', 'card', { body: { data: { a: 1 } } }), res));
  assert.strictEqual(res.statusCode, 400);
});

test('empresa-config efi: identificador de conta invalido => 400; cartao vira "1"/"0"', async () => {
  let gravado = null;
  const db = criarDb(async (sql, params) => {
    if (/SELECT config_json/.test(sql)) return [[{ config_json: JSON.stringify({ client_id: 'i', client_secret: 's' }) }]];
    if (/INSERT INTO empresa_configs/.test(sql)) { gravado = JSON.parse(params[2]); return [{}]; }
    return undefined;
  });
  limpar();
  const ctrl = carregar('src/controllers/empresaConfigController.js', { db });
  const chamar = async (body) => { const res = criarRes(); await rodar(() => ctrl.salvarConfig(criarReq({ params: { tipo: "efi" }, body, empresa_id: 3, user: {} }), res)); return res; };
  let res = await chamar({ payee_code: 'abc"><script>alert(1)</script>' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(gravado, null);
  res = await chamar({ payee_code: CONTA, cartao: 'sim' });
  assert.strictEqual(gravado.payee_code, CONTA);
  assert.strictEqual(gravado.cartao, '0');
  await chamar({ cartao: '1' });
  assert.strictEqual(gravado.cartao, '1');
});

// ---------- checkout do portal (gerarPagamentoCartao) ----------
function montarCheckout({ ligado = true, resposta = { id: '4821', status: 'approved', motivo: null }, erro = null, confirmacao = 'approved' } = {}) {
  const estado = { criou: [], confirmou: [] };
  const db = criarDb(async (sql) => {
    if (/FROM planos WHERE id/.test(sql)) return [[{ id: 9, empresa_id: 3, nome: 'Plano 3 horas', valor: 500, duracao_minutos: 180, mikrotik_id: 2 }]];
    if (/FROM leads WHERE id/.test(sql)) return [[{ id: 1, nome: 'Ana', email: 'ana@x.com', cpf: '529.982.247-25', telefone: '(93) 99234-2949' }]];
    if (/INSERT INTO pagamentos/.test(sql)) return [{ insertId: 7 }];
    if (/FROM mikrotiks m WHERE/.test(sql)) return [[{ end_hotspot: 'hs.local', ip: '10.0.0.1' }]];
    return undefined;
  });
  limpar();
  const real = carregar('src/utils/efiClient.js', { db });
  limpar();
  const mod = carregar('src/controllers/pagamentoController.js', {
    db,
    extras: {
      'src/utils/efiClient.js': {
        ...real,
        carregarConfig: async () => ({ ...CFG, cartao: ligado ? '1' : '0' }),
        obterOuCriarWebhookToken: async () => 'f'.repeat(48),
        criarCobrancaCartao: async (cfg, args) => { estado.criou.push(args); if (erro) throw erro; return resposta; },
      },
      'src/services/efiPagamento.js': {
        confirmarPagamentoEfi: async () => confirmacao,
        confirmarComCredencial: async (id) => { estado.confirmou.push(id); return { resultado: confirmacao, cred: confirmacao === 'approved' ? { username: 'e3_52998224725', password: 'senhaReal9' } : null }; },
      },
      'src/utils/asaasClient.js': { carregarConfig: async () => null, cartaoAtivo: () => false, pixAtivo: () => false, STATUS_PAGO: [] },
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => ({}) },
      'src/utils/radiusPassword.js': { obterSenhaRadius: async () => null },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({ tipo: 'mikrotik' }) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
      'src/utils/leadUtils.js': { bloqueiaPagamentoAlheio: async () => false, MSG_PAGAMENTO_ALHEIO: 'x', planoEhInterno: () => false, macJaConectado: async () => false },
    },
  });
  return { mod, db, estado };
}
const TOKEN = 'c'.repeat(40);
const CORPO = { payment_token: TOKEN, cardholder_name: 'ANA SOUZA', identification_number: '52998224725', plano_id: 9, mac: 'aa:bb:cc:dd:ee:ff', cliente_id: 1 };
const pagar = async (mod, body = CORPO) => { const res = criarRes(); await rodar(() => mod.gerarPagamentoCartao(criarReq({ body, ip: '200.1.2.3', headers: { host: 'painel.exemplo' } }), res)); return res; };

test('checkout efi: aprovado => cobra em centavos com o token, confirma relendo e devolve as credenciais', async () => {
  const { mod, db, estado } = montarCheckout();
  const res = await pagar(mod);
  assert.strictEqual(res.body.status, 'approved');
  assert.strictEqual(res.body.password, 'senhaReal9');
  assert.strictEqual(res.body.mp_pagamento_id, '4821');
  assert.deepStrictEqual(estado.confirmou, [7]);
  const a = estado.criou[0];
  assert.strictEqual(a.valorCentavos, 500);
  assert.strictEqual(a.referencia, 'pag_7_emp_3');
  assert.strictEqual(a.paymentToken, TOKEN);
  assert.deepStrictEqual(a.titular, { nome: 'ANA SOUZA', cpf: '52998224725', email: 'ana@x.com', telefone: '93992342949' });
  assert.match(a.notificationUrl, /\/api\/pagamentos\/efi\/notificacao\/f{48}$/);
  assert.ok(db.calls.some((c) => /gateway = 'efi'/.test(c.sql) && c.params.includes('4821')));
  assert.ok(!JSON.stringify(db.calls).includes(TOKEN), 'o token do cartao nao vai ao banco');
});

test('checkout efi: recusado => 400 rejected com o motivo; em analise => pending sem liberar', async () => {
  let m = montarCheckout({ resposta: { id: '4822', status: 'unpaid', motivo: 'Transacao nao autorizada' } });
  let res = await pagar(m.mod);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.status, 'rejected');
  assert.strictEqual(res.body.message, 'Transacao nao autorizada');
  assert.ok(m.db.calls.some((c) => /SET status = 'rejected'/.test(c.sql)));
  assert.deepStrictEqual(m.estado.confirmou, []);
  m = montarCheckout({ resposta: { id: '4823', status: 'waiting', motivo: null } });
  res = await pagar(m.mod);
  assert.strictEqual(res.body.status, 'pending');
  assert.deepStrictEqual(m.estado.confirmou, []);
});

test('checkout efi: resposta "approved" que a releitura nao confirma NAO libera (fica pending)', async () => {
  const { mod } = montarCheckout({ confirmacao: 'ignorado' });
  const res = await pagar(mod);
  assert.strictEqual(res.body.status, 'pending');
  assert.ok(!res.body.password);
});

test('checkout efi: erro 4xx da Efí => mensagem dela; rede fora => 502 generico; nada de dado do cartao exigido', async () => {
  let m = montarCheckout({ erro: Object.assign(new Error('Valor abaixo do minimo'), { name: 'EfiError', status: 400 }) });
  let res = await pagar(m.mod);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'Valor abaixo do minimo');
  m = montarCheckout({ erro: new Error('ECONNRESET') });
  res = await pagar(m.mod);
  assert.strictEqual(res.statusCode, 502);
});

test('checkout efi: formulario do provedor errado e recusado antes de cobrar', async () => {
  // Efí ligada e chega numero de cartao (pagina antiga em cache): nao cobra por outro provedor nem aceita o numero.
  let m = montarCheckout();
  let res = await pagar(m.mod, { ...CORPO, payment_token: undefined, card_number: '4111111111111111', expiration_month: '12', expiration_year: '30', security_code: '123' });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(m.estado.criou.length, 0);
  assert.ok(!m.db.calls.some((c) => /INSERT INTO pagamentos/.test(c.sql)));
  // Token malformado
  m = montarCheckout();
  res = await pagar(m.mod, { ...CORPO, payment_token: { $gt: '' } });
  assert.strictEqual(res.statusCode, 400);
  res = await pagar(m.mod, { ...CORPO, payment_token: "x' OR 1=1" });
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(m.estado.criou.length, 0);
});
