// Correcoes da auditoria (WhatsApp/IA/exportacoes): CSV seguro, config da Evolution, nao perturbe, cota da IA fail-closed, menores.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const axios = require('axios');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '..', '..');
const limpar = () => { for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, 'src'))) delete require.cache[k]; };
const semLog = () => { const w = console.warn, e = console.error; console.warn = console.error = () => {}; return () => { console.warn = w; console.error = e; }; };

// ---------- 3. CSV seguro ----------
test('csvSeguro: neutraliza = + - @ tab CR, dobra aspas e nao mexe em texto comum', () => {
  const { neutralizarFormula, celulaCsv, linhaCsv } = require('../../src/utils/csvSeguro');
  for (const perigo of ['=1+1', '+55', '-1+1', '-2x', '@SUM(A1)', '\tx', '\rx', '+55 cmd|calc']) assert.strictEqual(neutralizarFormula(perigo), `'${perigo}`);
  // telefone puro e numero negativo puro nao sao formula: ficam como estao
  for (const ok of ['+5593992342949', '+55 (93) 99234-2949', '-2', '-10.5']) assert.strictEqual(neutralizarFormula(ok), ok);
  assert.strictEqual(neutralizarFormula('Maria'), 'Maria');
  assert.strictEqual(neutralizarFormula(null), '');
  assert.strictEqual(neutralizarFormula(12), '12');
  assert.strictEqual(celulaCsv('a"b'), '"a""b"');
  assert.strictEqual(linhaCsv(['=HYPERLINK("x")', 'ok', 3]), `"'=HYPERLINK(""x"")","ok","3"`);
});

test('as 3 exportacoes de compliance usam o helper (formula neutralizada no CSV)', async () => {
  const lgpdRow = { nome: '=cmd|calc', email: '', telefone: '', cpf: '', mac: '', ip: '', origem: 'lgpd', ap_mac: '', ssid: '@evil', lgpd_aceite: 1, lgpd_aceite_em: null, lgpd_termo: '-termo', criado_em: null };
  const lgpd = carregar('src/controllers/lgpdController.js', {
    db: criarDb(async () => [[lgpdRow]]),
    extras: {
      'src/utils/leadUtils.js': {}, 'src/utils/schemaCache.js': { temColuna: async () => false },
      'src/utils/apInfo.js': { resolverApDoContexto: async () => ({}) },
      'src/services/whatsappNotify.js': { notificarLiberacao: async () => {}, normalizarTelefone: () => null },
      'src/gateways/gatewayLiberacao.js': { montarGatewayInfo: async () => ({}) },
      'src/utils/sessaoAtiva.js': { tratarSessaoAtiva: async () => ({}) },
    },
  });
  let res = criarRes();
  await lgpd.exportarLgpdCSV(criarReq({ empresa_id: 3, query: {} }), res);
  assert.match(res.body, /"'=cmd\|calc"/);
  assert.match(res.body, /"'@evil"/);
  assert.match(res.body, /"'-termo"/);

  const comp = carregar('src/controllers/complianceController.js', { db: criarDb(async () => [[{ username: '=1+1', cpf: '', mac: '', ip_atribuido: '', nas_ip: '', equipamento: '+x', ssid: '@y', duracao_segundos: 5, bytes_entrada: 0, bytes_saida: 0 }]]) });
  res = criarRes();
  await comp.exportarCSV(criarReq({ empresa_id: 3, query: {} }), res);
  assert.match(res.body, /"'=1\+1"/);
  assert.match(res.body, /"'\+x"/);

  const logs = carregar('src/controllers/radiusLogsController.js', { db: criarDb(async () => [[{ username: '=2+2', mac: '', ip: '', nas_ip: '', nas_nome: '-n', ap_nome: '', ap_mac: '', ssid: '@s', conectado_em: '', desconectado_em: '' }]]), extras: { 'src/utils/apInfo.js': { parseCalledStationId: () => ({ apMac: null, ssid: null }) } } });
  res = criarRes();
  await logs.exportarCSV(criarReq({ empresa_id: 3, query: {} }), res);
  assert.match(res.body, /"'=2\+2"/);
  assert.match(res.body, /"'-n"/);
});

// ---------- 4/5. Evolution: deleteInstance e chave global ----------
const mockAxios = () => {
  const orig = { get: axios.get, post: axios.post, delete: axios.delete };
  const log = [];
  axios.get = async (url) => { log.push(['get', url]); return { data: [] }; };
  axios.post = async (url) => { log.push(['post', url]); return { data: {} }; };
  axios.delete = async (url) => { log.push(['delete', url]); return { data: {} }; };
  return { log, restaura: () => Object.assign(axios, orig) };
};

test('remover a instancia principal preserva token do webhook e todas as automacoes (UPDATE, nunca DELETE)', async () => {
  limpar();
  const m = mockAxios();
  try {
    const db = criarDb(async (sql) => { if (/FROM empresa_configs/.test(sql)) return [[{ config_json: JSON.stringify({ instance_name: 'empresa_7' }) }]]; });
    const wpp = carregar('src/controllers/whatsappController.js', { db });
    const res = criarRes();
    await wpp.deleteInstance(criarReq({ empresa_id: 7 }), res);
    assert.strictEqual(res.body.success, true);
    assert.ok(m.log.some((l) => l[0] === 'delete' && /instance\/delete\/empresa_7$/.test(l[1])));
    assert.ok(!db.calls.some((c) => /DELETE FROM empresa_configs/.test(c.sql)));
    const up = db.calls.find((c) => /UPDATE empresa_configs/.test(c.sql));
    assert.match(up.sql, /JSON_REMOVE\(config_json, '\$\.api_url', '\$\.api_key', '\$\.instance_name'\)/);
    assert.doesNotMatch(up.sql, /webhook_token|automacao|chatbot/); // o resto nunca e' tocado
    assert.deepStrictEqual(up.params, [7]);
  } finally { m.restaura(); }
});

test('criar a instancia de novo com a linha existente funciona e nunca grava a chave global', async () => {
  limpar();
  const m = mockAxios();
  const antes = { u: process.env.EVOLUTION_API_URL, k: process.env.EVOLUTION_API_KEY };
  process.env.EVOLUTION_API_URL = 'http://evo-global'; process.env.EVOLUTION_API_KEY = 'GLOBAL-ATUAL';
  try {
    // linha so com o que sobrou depois do delete (token + automacao), sem api_*
    let linha = { webhook_token: 'tok', automacao: { ativo: true } };
    const db = criarDb(async (sql) => {
      if (/SELECT config_json FROM empresa_configs/.test(sql)) return [[{ config_json: JSON.stringify(linha) }]];
      if (/SELECT id FROM empresa_configs/.test(sql)) return [[{ id: 1 }]];
    });
    const wpp = carregar('src/controllers/whatsappController.js', {
      db, extras: { 'src/services/whatsappAtendimento.js': { ativarWebhook: async () => ({}) } },
    });
    const evo = await wpp.getEvolutionConfig(7);
    assert.deepStrictEqual([evo.apiUrl, evo.apiKey, evo.instanceName], ['http://evo-global', 'GLOBAL-ATUAL', 'empresa_7']);
    const res = criarRes();
    await wpp.createInstance(criarReq({ empresa_id: 7 }), res);
    assert.strictEqual(res.body.success, true);
    assert.ok(m.log.some((l) => l[0] === 'post' && /instance\/create$/.test(l[1])));

    // linha nova (empresa sem config): grava so o nome da instancia
    const db2 = criarDb(async (sql) => { if (/SELECT id FROM empresa_configs/.test(sql)) return [[]]; if (/SELECT config_json/.test(sql)) return [[]]; });
    const wpp2 = carregar('src/controllers/whatsappController.js', { db: db2, extras: { 'src/services/whatsappAtendimento.js': { ativarWebhook: async () => ({}) } } });
    await wpp2.createInstance(criarReq({ empresa_id: 8 }), criarRes());
    const ins = db2.calls.find((c) => /INSERT INTO empresa_configs/.test(c.sql));
    assert.deepStrictEqual(JSON.parse(ins.params[1]), { instance_name: 'empresa_8' });
    assert.ok(!JSON.stringify(db2.calls).includes('GLOBAL-ATUAL'));
  } finally {
    m.restaura();
    process.env.EVOLUTION_API_URL = antes.u; process.env.EVOLUTION_API_KEY = antes.k;
    if (antes.u === undefined) delete process.env.EVOLUTION_API_URL;
    if (antes.k === undefined) delete process.env.EVOLUTION_API_KEY;
  }
});

test('rotacao da chave global: copia antiga na linha da empresa nao quebra; servidor proprio so com URL E chave proprias', async () => {
  limpar();
  const antes = { u: process.env.EVOLUTION_API_URL, k: process.env.EVOLUTION_API_KEY };
  process.env.EVOLUTION_API_URL = 'http://evo-global:8080'; process.env.EVOLUTION_API_KEY = 'GLOBAL-NOVA';
  try {
    const linhas = {
      7: { api_url: 'http://evo-global:8080/', api_key: 'GLOBAL-ANTIGA', instance_name: 'empresa_7' }, // copia da chave global rotacionada
      8: { api_key: 'GLOBAL-ANTIGA', instance_name: 'empresa_8' },                                    // copia sem URL
      9: { api_url: 'https://evo-da-empresa.exemplo', api_key: 'PROPRIA-9', instance_name: 'x9' },       // servidor proprio de verdade
      10: { api_url: 'https://evo-da-empresa.exemplo', instance_name: 'empresa_10' },                   // URL propria sem chave propria
    };
    const db = criarDb(async (sql, p) => (/FROM empresa_configs/.test(sql) ? [[{ config_json: JSON.stringify(linhas[p[0]]) }]] : undefined));
    const wpp = carregar('src/controllers/whatsappController.js', { db });
    for (const id of [7, 8, 10]) {
      const e = await wpp.getEvolutionConfig(id);
      assert.deepStrictEqual([e.apiUrl, e.apiKey], ['http://evo-global:8080', 'GLOBAL-NOVA'], `empresa ${id}`);
    }
    const proprio = await wpp.getEvolutionConfig(9);
    assert.deepStrictEqual([proprio.apiUrl, proprio.apiKey, proprio.instanceName], ['https://evo-da-empresa.exemplo', 'PROPRIA-9', 'x9']);
    // getConfig nunca devolve a chave global nem a copia antiga
    const res = criarRes();
    await wpp.getConfig(criarReq({ empresa_id: 7 }), res);
    assert.strictEqual(res.body.api_key, '');
  } finally {
    process.env.EVOLUTION_API_URL = antes.u; process.env.EVOLUTION_API_KEY = antes.k;
    if (antes.u === undefined) delete process.env.EVOLUTION_API_URL;
    if (antes.k === undefined) delete process.env.EVOLUTION_API_KEY;
  }
});

test('saveConfig: empresa nunca grava a chave global; super_admin nao persiste a global como propria', async () => {
  limpar();
  const antes = { u: process.env.EVOLUTION_API_URL, k: process.env.EVOLUTION_API_KEY };
  process.env.EVOLUTION_API_KEY = 'GLOBAL-NOVA';
  try {
    const db = criarDb(async (sql) => (/SELECT id, config_json/.test(sql) ? [[{ id: 1, config_json: JSON.stringify({ api_key: 'GLOBAL-NOVA', webhook_token: 'tok' }) }]] : undefined));
    const wpp = carregar('src/controllers/whatsappController.js', { db });
    await wpp.saveConfig(criarReq({ empresa_id: 7, user: { role: 'super_admin' }, body: { api_key: 'GLOBAL-NOVA' } }), criarRes());
    const up = db.calls.find((c) => /UPDATE empresa_configs/.test(c.sql));
    const gravado = JSON.parse(up.params[0]);
    assert.strictEqual(gravado.api_key, '');
    assert.strictEqual(gravado.webhook_token, 'tok');
  } finally {
    process.env.EVOLUTION_API_URL = antes.u; process.env.EVOLUTION_API_KEY = antes.k;
    if (antes.u === undefined) delete process.env.EVOLUTION_API_URL;
    if (antes.k === undefined) delete process.env.EVOLUTION_API_KEY;
  }
});

// ---------- 6. Nao perturbe ----------
test('nova conversa: telefone na lista Nao perturbe (sem lead) responde 409 e nao envia', async () => {
  limpar();
  const un = semLog();
  try {
    const enviados = [];
    const db = criarDb(async (sql) => {
      if (/FROM whatsapp_nao_perturbe/.test(sql)) return [[{ id: 1 }]];
    });
    const c = carregar('src/controllers/atendimentoExtrasController.js', {
      db,
      extras: {
        'src/controllers/whatsappController.js': { getEvolutionConfig: async () => ({}), formatarNumeroComNonoDigito: (n) => n },
        'src/services/whatsappAtendimento.js': { MAX_TEXTO: 4000, enviarTexto: async (...a) => { enviados.push(a); } },
      },
    });
    const res = criarRes();
    await c.novaConversa(criarReq({ empresa_id: 7, user: { id: 3 }, body: { telefone: '93999990000', texto: 'oi' } }), res);
    assert.strictEqual(res.statusCode, 409);
    assert.strictEqual(enviados.length, 0);
    assert.ok(!db.calls.some((x) => /INSERT INTO whatsapp_conversas/.test(x.sql)));
  } finally { un(); }
});

const rodarAgendada = async ({ bloqueado }) => {
  limpar();
  const enviados = [];
  const fechadas = [];
  const job = carregar('src/jobs/processaAgendadas.js', {
    db: criarDb(async (sql, p) => {
      if (/^SELECT id, empresa_id, conversa_id/.test(sql)) return [[{ id: 1, empresa_id: 7, conversa_id: 10, tipo: 'mensagem', texto: 'promo', enviar_em: new Date(), criado_em: new Date(), admin_id: 3 }]];
      if (/^UPDATE whatsapp_agendadas SET status = 'enviada'/.test(sql)) return [{ affectedRows: 1 }];
      if (/^SELECT \* FROM whatsapp_conversas/.test(sql)) return [[{ id: 10, telefone: '5593999990000', numero_id: 0 }]];
      if (/^UPDATE whatsapp_agendadas SET status = \?, erro/.test(sql)) { fechadas.push(p.slice(0, 2)); return [{}]; }
    }),
    extras: {
      'src/utils/assinatura.js': { temRecurso: async () => true },
      'src/controllers/whatsappController.js': { instanciaConectada: async () => true },
      'src/services/whatsappAtendimento.js': { enviarTexto: async (...a) => { enviados.push(a); } },
      'src/utils/naoPerturbe.js': { estaBloqueado: async () => bloqueado },
    },
  });
  await (job.processaAgendadas || job)();
  return { enviados, fechadas };
};

test('agendada (mensagem) para quem entrou no Nao perturbe vira cancelada sem enviar; livre envia', async () => {
  const bloq = await rodarAgendada({ bloqueado: true });
  assert.strictEqual(bloq.enviados.length, 0);
  assert.deepStrictEqual(bloq.fechadas, [['cancelada', 'Contato na lista Não perturbe']]);
  const livre = await rodarAgendada({ bloqueado: false });
  assert.strictEqual(livre.enviados.length, 1);
  assert.deepStrictEqual(livre.fechadas, []);
});

// ---------- 7. Cota da IA fail-closed ----------
test('iaUso.situacao: sem status do plano nunca e "ilimitado" (restantes 0, indisponivel)', async () => {
  limpar();
  const uso = carregar('src/services/iaUso.js', { db: criarDb(async () => [[{ respostas: 3 }]]), extras: { 'src/utils/assinatura.js': { obterStatus: async () => { throw new Error('banco fora'); } } } });
  const s = await uso.situacao(7);
  assert.strictEqual(s.indisponivel, true);
  assert.strictEqual(s.restantes, 0);
  assert.notStrictEqual(s.limite, undefined);
  await assert.rejects(uso.limiteMensal(7), /banco fora/);
  const ok = carregar('src/services/iaUso.js', { db: criarDb(async () => [[{ respostas: 3 }]]), extras: { 'src/utils/assinatura.js': { obterStatus: async () => ({ ia_respostas_mes: null }) } } });
  assert.strictEqual(await ok.limiteMensal(7), null); // null COM status obtido = ilimitado
  const lim = carregar('src/services/iaUso.js', { db: criarDb(async () => [[{ respostas: 3 }]]), extras: { 'src/utils/assinatura.js': { obterStatus: async () => ({ ia_respostas_mes: 10 }) } } });
  assert.strictEqual((await lim.situacao(7)).restantes, 7);
});

test('copiloto: obterStatus falhando = 503 sem reservar nem chamar o Claude', async () => {
  limpar();
  const un = semLog();
  try {
    const claude = require('../../src/services/claudeClient');
    claude.disponivel = () => true;
    const chamadas = [];
    claude.obterCliente = () => ({ messages: { create: async (r) => { chamadas.push(r); return {}; } } });
    const uso = { reservar: 0 };
    const c = carregar('src/controllers/atendimentoRelatoriosController.js', {
      db: criarDb(async (sql) => { if (/FROM whatsapp_conversas/.test(sql)) return [[{ id: 5, nome: 'M', empresa_id: 7 }]]; }),
      extras: {
        'src/services/whatsappAutomacao.js': { obterAutomacao: async () => ({ ia_sugestao: true }) },
        'src/utils/assinatura.js': { temRecurso: async () => true, obterStatus: async () => { throw new Error('banco fora'); } },
        'src/services/iaUso.js': { reservar: async () => { uso.reservar++; return true; }, devolver: async () => {}, registrarTokens: async () => {}, situacao: async () => ({}) },
      },
    });
    const res = criarRes();
    await c.acaoIa(criarReq({ empresa_id: 7, user: { id: 1 }, params: { id: '5' }, body: { acao: 'melhorar', texto: 'oi tudo bem' } }), res);
    assert.strictEqual(res.statusCode, 503);
    assert.strictEqual(uso.reservar, 0);
    assert.strictEqual(chamadas.length, 0);
  } finally { un(); }
});

// ---------- 8. Menores ----------
test('vCard: ; e , escapados, CR/LF removidos de todos os campos (sem injetar propriedades)', () => {
  const { gerarContatos } = require('../../src/utils/exportarContatos');
  const v = gerarContatos([{ nome: 'Ana;Lima\r\nTEL:999', email: 'a@x.com\nX-EVIL:1', telefone: '(11) 98888-7777' }], 'vcard').conteudo;
  assert.match(v, /FN:Ana\\;Lima TEL:999/);
  const linhas = v.split('\r\n');
  assert.ok(!linhas.some((l) => /^(TEL:999|X-EVIL)/.test(l)), 'linha injetada');
  assert.ok(linhas.some((l) => l.startsWith('EMAIL;TYPE=INTERNET:a@x.com X-EVIL:1')));
});

test('expurgaMidia: arquivo que nao da para apagar nao e relido pelos lotes seguintes (pagina por id)', async () => {
  limpar();
  const fs = require('fs');
  const unlinkOrig = fs.promises.unlink;
  const un = semLog();
  const consultas = [];
  try {
    fs.promises.unlink = async () => { throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); };
    const LOTE = 500;
    const lote1 = Array.from({ length: LOTE }, (_, i) => ({ id: i + 1, empresa_id: 7, midia_path: `7/2026-01/f${i}.jpg` }));
    const job = carregar('src/jobs/expurgaMidia.js', {
      db: criarDb(async (sql, p) => {
        if (/^SELECT id, empresa_id, midia_path/.test(sql)) { consultas.push(p); return [consultas.length === 1 ? lote1 : []]; }
      }),
      extras: {
        'src/utils/schemaCache.js': { temColuna: async () => true },
        'src/utils/whatsappMidia.js': { caminhoAbsoluto: (p) => `/tmp/x/${p}` },
      },
    });
    const r = await job();
    assert.strictEqual(r.apagadas, 0);
    assert.strictEqual(consultas.length, 2);
    assert.strictEqual(consultas[0][0], 0);
    assert.strictEqual(consultas[1][0], LOTE); // 2a leitura comeca depois do ultimo id visto
  } finally { fs.promises.unlink = unlinkOrig; un(); }
});

test('rota de exportar membros de grupo exige configuracoes + recurso exportacao', () => {
  limpar();
  const express = require('express');
  const routes = require('../../src/routes/atendimentoRoutes');
  const camada = routes.stack.find((l) => l.route && l.route.path === '/grupos/:jid/membros/export');
  assert.ok(camada, 'rota existe');
  const handlers = camada.route.stack.map((s) => s.handle);
  assert.strictEqual(handlers.length, 3); // cfg, exigeRecurso, controller
  void express;
});

test('listarAtendentes nao devolve e-mail; nome vazio vira "Usuario <id>"', async () => {
  limpar();
  const db = criarDb(async () => [[{ id: 4, nome: 'Ana' }]]);
  const c = carregar('src/controllers/atendimentoExtrasController.js', {
    db, extras: { 'src/controllers/whatsappController.js': { getEvolutionConfig: async () => ({}), formatarNumeroComNonoDigito: (n) => n }, 'src/services/whatsappAtendimento.js': { MAX_TEXTO: 4000 } },
  });
  const res = criarRes();
  await c.listarAtendentes(criarReq({ empresa_id: 7, user: { id: 3 } }), res);
  assert.doesNotMatch(db.calls[0].sql, /email/);
  assert.match(db.calls[0].sql, /COALESCE\(NULLIF\(TRIM\(a\.nome\), ''\), CONCAT\('Usuário ', a\.id\)\)/);
  assert.deepStrictEqual(res.body.atendentes, [{ id: 4, nome: 'Ana' }]);
});

test('auditoria: novas regras casam e nao guardam username (CPF) como id', () => {
  limpar();
  const { classificar } = require('../../src/utils/auditoria');
  const esperado = [
    ['POST', '/api/pagamentos/liberar/9', 'pagamento.liberar', '9'],
    ['POST', '/api/radius/criar-usuario', 'radius.criar_usuario', null],
    ['POST', '/api/radius/vincular-plano', 'radius.vincular_plano', null],
    ['DELETE', '/api/radius/usuarios/52998224725', 'radius.excluir_usuario', null],
    ['POST', '/api/vouchers', 'voucher.gerar', null],
    ['POST', '/api/vouchers/12/cancelar', 'voucher.cancelar', '12'],
    ['DELETE', '/api/vouchers/12', 'voucher.excluir', '12'],
    ['POST', '/api/wireguard/clients', 'vpn.criar', null],
    ['PUT', '/api/wireguard/clients/abc-1', 'vpn.renomear', 'abc-1'],
    ['DELETE', '/api/wireguard/clients/abc-1', 'vpn.excluir', 'abc-1'],
    ['DELETE', '/api/campanhas/4', 'campanha.excluir', '4'],
    ['PUT', '/api/portais/6', 'portal.editar', '6'],
    ['PUT', '/api/leads/8', 'cliente.editar', '8'],
    ['POST', '/api/mikrotiks/aplicar-padroes', 'equipamento.aplicar_padroes', null],
    ['POST', '/api/mikrotiks/3/enviar-hotspot', 'equipamento.enviar_hotspot', '3'],
  ];
  for (const [m, url, acao, id] of esperado) {
    const r = classificar(m, url);
    assert.ok(r, `${m} ${url}`);
    assert.strictEqual(r.acao, acao, `${m} ${url}`);
    assert.strictEqual(r.id, id, `${m} ${url}`);
  }
  assert.strictEqual(classificar('GET', '/api/vouchers'), null);
  assert.strictEqual(classificar('PUT', '/api/leads/massa').acao, 'cliente.editar_massa'); // a regra de massa vem antes de /:id
});

// ---------- varredura 2026-12 (8a leva) ----------
test('limpeza: exige confirmar = "LIMPAR" no servidor (corpo ou query)', async () => {
  const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');
  const db = criarDb(async () => [[]]);
  const c = carregar('src/controllers/limpezaController.js', { db });
  const sem = criarRes();
  await c.limparPagamentos(criarReq({ empresa_id: 3, body: {}, query: {} }), sem);
  assert.strictEqual(sem.statusCode, 400);
  assert.strictEqual(db.calls.length, 0);
  const errado = criarRes();
  await c.limparLGPD(criarReq({ empresa_id: 3, body: { confirmar: 'limpar' }, query: {} }), errado);
  assert.strictEqual(errado.statusCode, 400);
  const ok = criarRes();
  await c.limparPagamentos(criarReq({ empresa_id: 3, body: {}, query: { confirmar: 'LIMPAR' } }), ok);
  assert.strictEqual(ok.statusCode, 200);
  assert.deepStrictEqual(db.calls[0].params, [3]);
});

test('reloadRadius: falha tenta de novo 1 vez e descarregar executa o pendente na saida', async () => {
  const { criarReloader } = require('../../src/utils/reloadRadius');
  const timers = [];
  let n = 0;
  const r = criarReloader({
    janelaMs: 0, retryMs: 30000,
    setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {},
    executar: async () => { n++; throw new Error('falhou'); },
  });
  r.pedir(); await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  assert.strictEqual(n, 1);
  assert.strictEqual(timers.length, 1);
  assert.strictEqual(timers[0].ms, 30000, 'repete depois de 30 s');
  timers[0].fn(); await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  assert.strictEqual(n, 2);
  assert.strictEqual(timers.length, 1, 'so uma repeticao');
  assert.strictEqual(r._estado().pendente, false);

  let sync = 0;
  const r2 = criarReloader({
    janelaMs: 30000, agora: () => 1000,
    setTimer: (fn, ms) => ({ fn, ms }), clearTimer: () => {},
    executar: async () => {}, executarSync: () => { sync++; },
  });
  r2.pedir(); await new Promise((res) => setImmediate(res));
  r2.pedir(); // dentro da janela: pendente
  assert.strictEqual(r2.descarregar(), true);
  assert.strictEqual(sync, 1);
  assert.strictEqual(r2.descarregar(), false, 'nada pendente');
});
