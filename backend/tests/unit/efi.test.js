// Efí (PIX): confirmacao pela API (nunca pelo corpo do webhook), txid/referencia/valor, idempotencia, webhook e config.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const limpar = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const rodar = async (fn) => { const un = silencia(); try { return await fn(); } finally { un(); } };

const TXID = 'pag7e3x0123456789abcdef012345678';
const PAG = { id: 7, empresa_id: 3, plano_id: 9, status: 'aguardando', valor: 500, mp_pagamento_id: TXID, gateway: 'efi',
  mac: 'aa:bb:cc:dd:ee:ff', ip: '10.0.0.5', nome_plano: 'Plano 3 horas', cpf: '52998224725', cliente_id: 1, portal_id: 2, telefone: null };
const PAGA = { status: 'CONCLUIDA', txid: TXID, valor: { original: '5.00' }, infoAdicionais: [{ nome: 'ref', valor: 'pag_7_emp_3' }],
  pix: [{ endToEndId: 'E1', txid: TXID, valor: '5.00' }] };
const CFG = { client_id: 'i', client_secret: 's', chave_pix: 'k', certificado_nome: 'efi_emp3.p12', ativo: '1' };

function montarServico({ cobranca = PAGA, pag = PAG, marcador = 1 } = {}) {
  const estado = { liberou: 0, usoCupom: 0 };
  const db = criarDb(async (sql) => {
    if (/FROM pagamentos WHERE id = \?/.test(sql)) return [[pag]];
    if (/FROM planos/.test(sql)) return [[{ duracao_minutos: 180 }]];
    if (/SET liberado_em = NOW\(\)/.test(sql)) return [{ affectedRows: marcador }];
    return undefined;
  });
  limpar();
  const mod = carregar('src/services/efiPagamento.js', {
    db,
    extras: {
      'src/utils/efiClient.js': { carregarConfig: async () => CFG, completa: () => true, obterCobranca: async () => cobranca,
        referenciaDe: (p, e) => `pag_${p}_emp_${e}` },
      'src/controllers/mikrotikAPIController.js': { liberarUsuario: async () => { estado.liberou++; return {}; } },
      'src/utils/cupons.js': { registrarUsoCupom: async () => { estado.usoCupom++; } },
    },
  });
  return { mod, db, estado };
}
const aprovou = (db) => db.calls.find((c) => /SET status = 'approved'/.test(c.sql));

test('efi: cobranca CONCLUIDA com txid, referencia e valor certos => aprova e libera uma vez', async () => {
  const { mod, db, estado } = montarServico();
  assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'approved');
  const upd = aprovou(db);
  assert.ok(upd);
  assert.ok(upd.params.includes(180));
  assert.ok(upd.params.includes('DESCONHECIDO'), 'sem pagador informado nao confirma o CPF');
  assert.strictEqual(estado.liberou, 1);
  assert.strictEqual(estado.usoCupom, 1);
});

test('efi: CPF do pagador informado pela Efí e gravado', async () => {
  const cobranca = { ...PAGA, pix: [{ ...PAGA.pix[0], gnExtras: { pagador: { cpf: '***.982.247-**' } } }] };
  const { mod, db } = montarServico({ cobranca });
  await rodar(() => mod.confirmarPagamentoEfi(7));
  assert.ok(aprovou(db).params.includes('***982247**'));
});

test('efi: cobranca ATIVA (nao paga) => pending, nada gravado nem liberado', async () => {
  const { mod, db, estado } = montarServico({ cobranca: { ...PAGA, status: 'ATIVA', pix: [] } });
  assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'pending');
  assert.ok(!aprovou(db));
  assert.strictEqual(estado.liberou, 0);
});

test('efi: txid/referencia de outro pagamento, valor menor ou Pix devolvido => ignora', async () => {
  const ruins = [
    { ...PAGA, txid: 'outro0123456789abcdef0123456789ab' },
    { ...PAGA, infoAdicionais: [{ nome: 'ref', valor: 'pag_8_emp_3' }] },
    { ...PAGA, infoAdicionais: [] },
    { ...PAGA, valor: { original: '1.00' } },
    { ...PAGA, pix: [{ ...PAGA.pix[0], valor: '1.00' }] },
    { ...PAGA, pix: [] },
    { ...PAGA, pix: [{ ...PAGA.pix[0], devolucoes: [{ id: 'd1', status: 'DEVOLVIDO' }] }] },
  ];
  for (const cobranca of ruins) {
    const { mod, db, estado } = montarServico({ cobranca });
    assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'ignorado');
    assert.ok(!aprovou(db));
    assert.strictEqual(estado.liberou, 0);
  }
});

test('efi: pagamento de outro gateway nunca e tocado', async () => {
  for (const gateway of [null, 'asaas']) {
    const { mod, db, estado } = montarServico({ pag: { ...PAG, gateway } });
    assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'ignorado');
    assert.ok(!aprovou(db));
    assert.strictEqual(estado.liberou, 0);
  }
});

test('efi: ja aprovado e ja liberado (webhook repetido) => nao libera de novo', async () => {
  const { mod, db, estado } = montarServico({ pag: { ...PAG, status: 'approved' }, marcador: 0 });
  assert.strictEqual(await rodar(() => mod.confirmarPagamentoEfi(7)), 'approved');
  assert.ok(!aprovou(db));
  assert.strictEqual(estado.liberou, 0);
});

function montarWebhook({ dono = { empresaId: 3, cfg: CFG }, pagamento = { id: 7 } } = {}) {
  const estado = { confirmados: [] };
  const db = criarDb(async (sql) => (/FROM pagamentos WHERE mp_pagamento_id/.test(sql) ? [[pagamento].filter(Boolean)] : undefined));
  limpar();
  const mod = carregar('src/controllers/efiController.js', {
    db,
    extras: {
      'src/utils/efiClient.js': { TXID: /^[a-zA-Z0-9]{26,35}$/, empresaPorWebhookToken: async () => dono,
        URLS_COBRANCAS: { producao: 'https://c', homologacao: 'https://ch' }, URL_TOKENIZADOR: 'https://t', PAYEE_CODE: /^x$/ },
      'src/services/efiPagamento.js': { confirmarPagamentoEfi: async (id) => { estado.confirmados.push(id); return 'approved'; } },
    },
  });
  return { mod, db, estado };
}

test('webhook efi: token desconhecido => 404 sem consultar pagamento', async () => {
  const { mod, db } = montarWebhook({ dono: null });
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  await rodar(() => mod.webhook(criarReq({ params: { token: 'x' }, body: { pix: [{ txid: TXID }] } }), res));
  assert.strictEqual(res.statusCode, 404);
  assert.strictEqual(db.calls.length, 0);
});

test('webhook efi: teste de registro (corpo sem pix) e txid malformado => 200 sem confirmar nada', async () => {
  for (const body of [{}, { pix: 'x' }, { pix: [{ txid: "a' OR 1=1" }, { txid: { $gt: '' } }] }]) {
    const { mod, estado } = montarWebhook();
    const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
    await rodar(() => mod.webhook(criarReq({ params: { token: 't' }, body }), res));
    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(estado.confirmados, []);
  }
});

test('webhook efi: Pix recebido procura o pagamento na empresa do token e confirma pela API', async () => {
  const { mod, db, estado } = montarWebhook();
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  await rodar(() => mod.webhook(criarReq({ params: { token: 't' }, body: { pix: [{ txid: TXID }, { txid: TXID }] } }), res));
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(estado.confirmados, [7], 'txid repetido no corpo confirma uma vez');
  assert.deepStrictEqual(db.calls[0].params, [TXID, 3]);
  assert.match(db.calls[0].sql, /gateway = 'efi'/);
});

test('webhook efi: cobranca de outra empresa (nao achada) => 200 sem confirmar', async () => {
  const { mod, estado } = montarWebhook({ pagamento: null });
  const res = criarRes(); res.sendStatus = (c) => { res.statusCode = c; return res; };
  await rodar(() => mod.webhook(criarReq({ params: { token: 't' }, body: { pix: [{ txid: TXID }] } }), res));
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(estado.confirmados, []);
});

test('efiClient: pixAtivo exige credenciais, chave, certificado com nome do servidor e opcao ligada', () => {
  limpar();
  const efi = carregar('src/utils/efiClient.js', { db: criarDb() });
  assert.strictEqual(efi.pixAtivo(CFG), true);
  assert.strictEqual(efi.pixAtivo({ ...CFG, ativo: '0' }), false);
  assert.strictEqual(efi.pixAtivo({ ...CFG, chave_pix: '' }), false);
  assert.strictEqual(efi.pixAtivo({ ...CFG, certificado_nome: '../../.env' }), false);
  assert.strictEqual(efi.pixAtivo({ ...CFG, certificado_nome: undefined }), false);
  assert.strictEqual(efi.pixAtivo(null), false);
});

test('efiClient: txid gerado e valido, unico e amarrado ao pagamento', () => {
  limpar();
  const efi = carregar('src/utils/efiClient.js', { db: criarDb() });
  const a = efi.gerarTxid(7, 3), b = efi.gerarTxid(7, 3);
  assert.match(a, efi.TXID);
  assert.ok(a.startsWith('pag7e3x'));
  assert.notStrictEqual(a, b);
  assert.match(efi.gerarTxid(123456789, 98765), efi.TXID);
  assert.strictEqual(efi.certificadoValido(Buffer.from('nao e certificado'), 'p12'), false);
});

test('empresa-config efi: certificado_nome e webhook_token do corpo sao ignorados; ambiente invalido => 400', async () => {
  const atual = { client_id: 'i', client_secret: 'segredo-antigo', certificado_nome: 'efi_emp3.p12', webhook_token: 'tok' };
  const db = criarDb(async (sql) => (/SELECT config_json/.test(sql) ? [[{ config_json: JSON.stringify(atual) }]] : undefined));
  limpar();
  const mod = carregar('src/controllers/empresaConfigController.js', { db });
  const res = criarRes();
  await rodar(() => mod.salvarConfig(criarReq({ params: { tipo: 'efi' }, empresa_id: 3, user: {},
    body: { client_id: 'novo', client_secret: 'segr...', chave_pix: 'chave', ambiente: 'producao', ativo: '1', certificado_nome: '../../.env', webhook_token: 'x' } }), res));
  assert.strictEqual(res.statusCode, 200);
  const gravado = JSON.parse(db.calls.find((c) => /INSERT INTO empresa_configs/.test(c.sql)).params[2]);
  assert.strictEqual(gravado.certificado_nome, 'efi_emp3.p12');
  assert.strictEqual(gravado.webhook_token, 'tok');
  assert.strictEqual(gravado.client_secret, 'segredo-antigo', 'segredo mascarado mantem o gravado');
  assert.strictEqual(gravado.client_id, 'novo');
  assert.strictEqual(gravado.ativo, '1');

  const res2 = criarRes();
  await rodar(() => mod.salvarConfig(criarReq({ params: { tipo: 'efi' }, empresa_id: 3, user: {}, body: { ambiente: 'sandbox' } }), res2));
  assert.strictEqual(res2.statusCode, 400);
});

test('efiClient: 403 sem corpo JSON vira orientacao, nao "Request failed"', async () => {
  limpar();
  const axios = async () => { const e = new Error('Request failed with status code 403'); e.response = { status: 403, data: '<html>forbidden</html>' }; throw e; };
  const efi = carregar('src/utils/efiClient.js', { db: criarDb(), extras: { 'node_modules/axios': axios } });
  await assert.rejects(() => efi.testarCartao({ client_id: 'i', client_secret: 's' }), (e) => e.name === 'EfiError' && e.status === 403 && /recusou o acesso/.test(e.message));
});
