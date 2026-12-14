// Varredura 2026-12 (9a leva): erro de socket da node-routeros, limite de download de midia, reenvio duplicado nos jobs,
// contadores em memoria, telefone do lead, chatbot x CPF confirmado, IA (rajada e teto diario), limparTextoVar,
// trava de job com watchdog.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const axios = require('axios');
const { criarDb, carregar } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '../..');
const semLog = () => { const w = console.warn, e = console.error; console.warn = console.error = () => {}; return () => { console.warn = w; console.error = e; }; };
const limparMods = (...fs) => fs.forEach((f) => delete require.cache[require.resolve(path.join(ROOT, f))]);
const notifyReal = require('../../src/services/whatsappNotify');

// ---------- 1. erroDeSocketRouterOS ----------
test('erroDeSocketRouterOS: RosException da node-routeros (SOCKTMOUT, CANTLOGIN...) nao derruba; erro de fora da lib continua fatal', () => {
  const { erroDeSocketRouterOS } = require('../../src/utils/conexaoRouterOS');
  const daLib = (errno, extra = {}) => Object.assign(new Error('x'), { errno, stack: `RosException: x\n    at Connector.onTimeout (/app/node_modules/node-routeros/dist/connector/Connector.js:187:50)`, ...extra });
  for (const errno of ['SOCKTMOUT', 'CANTLOGIN', 'STREAMCLOSD', 'ALRDYCLOSNG', 'ALRDYCONNECTING', 'UNREGISTEREDTAG']) {
    assert.strictEqual(erroDeSocketRouterOS(daLib(errno)), true, errno);
  }
  assert.strictEqual(erroDeSocketRouterOS(daLib('ECONNRESET')), true);
  assert.strictEqual(erroDeSocketRouterOS(daLib('UNKNOWNREPLY')), true);
  // mesmo errno, mas o erro nao nasceu na lib: segue encerrando o processo
  assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('x'), { errno: 'SOCKTMOUT', stack: 'Error: x\n    at Object.<anonymous> (/app/src/server.js:1:1)' })), false);
  assert.strictEqual(erroDeSocketRouterOS(Object.assign(new Error('mysql'), { code: 'ECONNREFUSED', stack: 'Error\n    at Socket (/app/node_modules/mysql2/index.js)' })), false);
  // da lib, mas erro desconhecido (bug de programacao): nao engole
  assert.strictEqual(erroDeSocketRouterOS(daLib('BUGDALIB')), false);
  assert.strictEqual(erroDeSocketRouterOS(null), false);
});

// ---------- 2. midia: semaforo global + cota diaria ----------
test('baixarComLimite: no maximo 3 downloads ao mesmo tempo, fila limitada e excedente nao baixa agora', async () => {
  limparMods('src/utils/whatsappMidia.js');
  const m = require('../../src/utils/whatsappMidia');
  const soltar = [];
  let ativos = 0, pico = 0;
  const tarefa = () => () => new Promise((ok) => { ativos++; pico = Math.max(pico, ativos); soltar.push(() => { ativos--; ok(); }); });
  const res = [];
  for (let i = 0; i < m.MAX_DOWNLOADS_SIMULTANEOS + m.MAX_FILA_DOWNLOAD + 5; i++) res.push(m.baixarComLimite(1000 + (i % 7), tarefa()));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(m.MAX_DOWNLOADS_SIMULTANEOS, 3);
  assert.strictEqual(ativos, 3, 'so 3 rodando');
  assert.deepStrictEqual(res.slice(0, 3).map((r) => r.estado), ['rodando', 'rodando', 'rodando']);
  assert.strictEqual(res[3].estado, 'enfileirada');
  assert.strictEqual(res.filter((r) => r.estado === 'cheia').length, 5, 'alem da fila maxima, nao baixa agora');
  assert.strictEqual(res.at(-1).promessa, undefined);
  // libera todos: a fila anda, nunca passa de 3 simultaneos
  while (soltar.length) { soltar.shift()(); await new Promise((r) => setImmediate(r)); }
  assert.ok(pico <= 3, `pico ${pico}`);
  assert.strictEqual(m._estadoLimite().ativos, 0);
  assert.strictEqual(m._estadoLimite().fila, 0);
});

test('cota diaria por empresa (MIDIA_COTA_MB_DIA): acima dela nao baixa automaticamente; poda de dias antigos', () => {
  limparMods('src/utils/whatsappMidia.js');
  const anterior = process.env.MIDIA_COTA_MB_DIA;
  try {
    process.env.MIDIA_COTA_MB_DIA = '1';
    const m = require('../../src/utils/whatsappMidia');
    assert.strictEqual(m.dentroDaCota(5), true);
    m.registrarBytesBaixados(5, 2 * 1024 * 1024);
    assert.strictEqual(m.dentroDaCota(5), false);
    assert.strictEqual(m.baixarComLimite(5, async () => {}).estado, 'cota');
    assert.strictEqual(m.dentroDaCota(6), true, 'outra empresa nao e afetada');
    // dia antigo e podado
    m._estadoLimite().usoDia.set('5|2000-01-01', 123);
    m.registrarBytesBaixados(7, 1);
    assert.ok(!m._estadoLimite().usoDia.has('5|2000-01-01'));
    delete process.env.MIDIA_COTA_MB_DIA;
    limparMods('src/utils/whatsappMidia.js');
    const padrao = require('../../src/utils/whatsappMidia');
    padrao.registrarBytesBaixados(9, 499 * 1024 * 1024);
    assert.strictEqual(padrao.dentroDaCota(9), true, 'padrao 500 MB');
    padrao.registrarBytesBaixados(9, 2 * 1024 * 1024);
    assert.strictEqual(padrao.dentroDaCota(9), false);
  } finally { if (anterior === undefined) delete process.env.MIDIA_COTA_MB_DIA; else process.env.MIDIA_COTA_MB_DIA = anterior; limparMods('src/utils/whatsappMidia.js'); }
});

test('webhook com cota estourada: a mensagem e gravada, a midia nao e baixada (fica para a leitura sob demanda)', async () => {
  const fim = semLog();
  const postOrig = axios.post;
  const wpp = () => ({ getEvolutionConfig: async () => ({ apiUrl: 'http://evo', apiKey: 'k', instanceName: 'empresa_7' }), formatarNumeroComNonoDigito: (n) => n });
  limparMods('src/services/whatsappAtendimento.js', 'src/utils/whatsappMidia.js');
  const db = criarDb((sql) => {
    if (/SELECT id FROM whatsapp_conversas/.test(sql)) return [[{ id: 5 }]];
    if (/INSERT IGNORE INTO whatsapp_mensagens/.test(sql)) return [{ affectedRows: 1, insertId: 40 }];
  });
  try {
    let chamadas = 0;
    axios.post = async () => { chamadas++; throw new Error('nao deveria baixar'); };
    const svc = carregar('src/services/whatsappAtendimento.js', { db, extras: { 'src/controllers/whatsappController.js': wpp() } });
    require('../../src/utils/whatsappMidia').registrarBytesBaixados(7, 10 * 1024 * 1024 * 1024);
    await svc.processarWebhook(7, { event: 'messages.upsert', data: { key: { remoteJid: '5593999990000@s.whatsapp.net', id: 'COTA1' }, message: { audioMessage: { mimetype: 'audio/ogg' } } } });
    assert.strictEqual(chamadas, 0);
    assert.ok(db.calls.some((c) => /INSERT IGNORE INTO whatsapp_mensagens/.test(c.sql)), 'mensagem gravada');
    assert.ok(!db.calls.some((c) => /SET midia_path/.test(c.sql)));
    // sob demanda (rota autenticada) ignora a cota: baixarMidia direto ainda chama a Evolution
    await assert.rejects(svc.baixarMidia(7, { id: 40, wa_id: 'COTA1', midia_mime: 'audio/ogg' }), /nao deveria baixar/);
    assert.strictEqual(chamadas, 1);
  } finally { axios.post = postOrig; fim(); limparMods('src/utils/whatsappMidia.js'); }
});

// ---------- 3. envioCertamenteFalhou ----------
test('envioCertamenteFalhou: so "nao enviou" devolve a reserva; timeout e 5xx mantem', () => {
  const { envioCertamenteFalhou } = require('../../src/utils/erroEnvioWhatsapp');
  const ax = (props) => Object.assign(new Error('axios'), { isAxiosError: true, ...props });
  for (const code of ['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET']) assert.strictEqual(envioCertamenteFalhou(ax({ code })), true, code);
  assert.strictEqual(envioCertamenteFalhou(ax({ response: { status: 400, data: {} } })), true);
  assert.strictEqual(envioCertamenteFalhou(ax({ response: { status: 404 } })), true);
  assert.strictEqual(envioCertamenteFalhou(ax({ response: { status: 429 } })), true);
  for (const code of ['ECONNABORTED', 'ETIMEDOUT']) assert.strictEqual(envioCertamenteFalhou(ax({ code, request: {} })), false, code);
  for (const status of [500, 502, 503, 504, 408]) assert.strictEqual(envioCertamenteFalhou(ax({ response: { status } })), false, String(status));
  assert.strictEqual(envioCertamenteFalhou(ax({ request: {} })), false, 'falha de rede sem codigo: incerto');
  // erro local antes da chamada HTTP (chave ausente, instancia/numero invalido): certamente nao enviou
  assert.strictEqual(envioCertamenteFalhou(new Error('WhatsApp sem chave de API configurada')), true);
  assert.strictEqual(envioCertamenteFalhou(Object.assign(new Error('n'), { code: 'NUMERO_WHATSAPP_INVALIDO' })), true);
  assert.strictEqual(envioCertamenteFalhou(null), false);
});

const erroTimeout = () => Object.assign(new Error('timeout of 20000ms exceeded'), { isAxiosError: true, code: 'ECONNABORTED', request: {} });
const erro5xx = () => Object.assign(new Error('Request failed with status code 502'), { isAxiosError: true, response: { status: 502, data: { message: 'bad gateway' } } });
const erro4xx = () => Object.assign(new Error('Request failed with status code 400'), { isAxiosError: true, response: { status: 400, data: { response: { message: ['x'] } } } });
const erroRefused = () => Object.assign(new Error('connect ECONNREFUSED'), { isAxiosError: true, code: 'ECONNREFUSED', request: {} });

async function rodarPos(erro, { lead = { id: 9, nome: 'Maria', telefone: '93988887777', whatsapp_optout: 0 }, pagTel = null } = {}) {
  limparMods('src/jobs/posCompra.js', 'src/services/whatsappPosCompra.js', 'src/services/whatsappAutomacao.js', 'src/utils/naoPerturbe.js', 'src/utils/numeroEnvio.js', 'src/utils/erroEnvioWhatsapp.js');
  const dels = [], logs = [], enviados = [];
  const db = criarDb((sql) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ pos_compra: { ativo: true, horas_apos: 2, msg_agradecimento: 'Oi {{nome}}' } }) }]];
    if (/FROM pagamentos pg/.test(sql)) return [[{ id: 100, cliente_id: 9, cpf: null, telefone: pagTel, nome_plano: 'P' }]];
    if (/FROM leads WHERE id = \?/.test(sql)) return [lead ? [lead] : []];
    if (/SELECT nome FROM empresas/.test(sql)) return [[{ nome: 'Apex' }]];
    if (/INSERT IGNORE INTO whatsapp_pos_compra/.test(sql)) return [{ affectedRows: 1 }];
    if (/DELETE FROM whatsapp_pos_compra/.test(sql)) dels.push(1);
  });
  const job = carregar('src/jobs/posCompra.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async (...a) => { enviados.push(a); if (erro) throw erro(); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async (x) => { logs.push(x); } },
  } });
  const fim = semLog();
  try { for (let i = 0; i < 3; i++) await job({ dormir: async () => {} }); } finally { fim(); }
  return { dels, logs, enviados };
}

test('posCompra: timeout/5xx MANTEM a reserva (nao reenvia 3x); 4xx e conexao recusada devolvem a reserva', async () => {
  for (const mk of [erroTimeout, erro5xx]) {
    const r = await rodarPos(mk);
    assert.strictEqual(r.dels.length, 0, `${mk.name}: nao devolve a reserva`);
    assert.strictEqual(r.logs.filter((l) => l.status === 'erro').length, 3, 'uma linha de erro por rodada simulada (reserva mockada nao persiste)');
    assert.match(r.logs[0].erro_msg, /incerto/);
  }
  for (const mk of [erro4xx, erroRefused]) {
    const r = await rodarPos(mk);
    assert.strictEqual(r.dels.length, 2, `${mk.name}: devolve nas 2 primeiras e trata na 3a`);
  }
});

test('posCompra: prefere o telefone do LEAD; o do pagamento so quando o lead nao tem telefone valido', async () => {
  let r = await rodarPos(null, { pagTel: '11 91111-2222' });
  assert.strictEqual(r.enviados[0][0], '5593988887777', 'lead tem telefone: usa o dele, nao o do pagamento');
  r = await rodarPos(null, { lead: { id: 9, nome: 'Maria', telefone: '', whatsapp_optout: 0 }, pagTel: '11 91111-2222' });
  assert.strictEqual(r.enviados[0][0], '5511911112222');
  r = await rodarPos(null, { lead: null, pagTel: '11 91111-2222' });
  assert.strictEqual(r.enviados[0][0], '5511911112222', 'sem lead: telefone do pagamento');
});

async function rodarRenovacao(erro, { lead = { id: 9, nome: 'Maria', telefone: '93988887777', whatsapp_optout: 0 }, pagTel = null } = {}) {
  limparMods('src/jobs/renovacaoWhatsapp.js', 'src/services/whatsappAutomacao.js', 'src/utils/naoPerturbe.js', 'src/utils/numeroEnvio.js', 'src/utils/erroEnvioWhatsapp.js');
  const dels = [], upds = [], enviados = [];
  const db = criarDb((sql) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ renovacao: { ativo: true, dias: [3], template: 'Oi {{nome}} {{link}}', cupom: '' } }) }]];
    if (/FROM pagamentos pg/.test(sql)) return [[{ id: 100, cliente_id: 9, cpf: null, telefone: pagTel, nome_plano: 'P', nas_id: 3 }]];
    if (/FROM leads WHERE id = \?/.test(sql)) return [lead ? [lead] : []];
    if (/SELECT nome FROM empresas/.test(sql)) return [[{ nome: 'Apex' }]];
    if (/SELECT id FROM whatsapp_cobrancas WHERE empresa_id = \? AND telefone/.test(sql)) return [[]];
    if (/INSERT IGNORE INTO whatsapp_cobrancas/.test(sql)) return [{ affectedRows: 1 }];
    if (/DELETE FROM whatsapp_cobrancas/.test(sql)) dels.push(1);
    if (/UPDATE whatsapp_cobrancas SET status = 'erro'/.test(sql)) upds.push(1);
  });
  const job = carregar('src/jobs/renovacaoWhatsapp.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async (...a) => { enviados.push(a); if (erro) throw erro(); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
    'src/utils/linkPlanos.js': { linkPlanosDoCliente: async () => 'https://p.x/planos' },
  } });
  const fim = semLog();
  try { for (let i = 0; i < 3; i++) await job({ dormir: async () => {} }); } finally { fim(); }
  return { dels, upds, enviados };
}

test('renovacao: timeout/5xx mantem a reserva (marca erro/incerto); 4xx devolve; telefone do lead antes do pagamento', async () => {
  for (const mk of [erroTimeout, erro5xx]) {
    const r = await rodarRenovacao(mk);
    assert.strictEqual(r.dels.length, 0, mk.name);
    assert.strictEqual(r.upds.length, 3, 'status erro (incerto) gravado, sem reenvio');
  }
  const r4 = await rodarRenovacao(erro4xx);
  assert.strictEqual(r4.dels.length, 2);
  assert.strictEqual(r4.upds.length, 1);
  const t = await rodarRenovacao(null, { pagTel: '11 91111-2222' });
  assert.strictEqual(t.enviados[0][0], '5593988887777');
  const t2 = await rodarRenovacao(null, { lead: { id: 9, nome: 'M', telefone: null, whatsapp_optout: 0 }, pagTel: '11 91111-2222' });
  assert.strictEqual(t2.enviados[0][0], '5511911112222');
});

async function rodarAviso(erro) {
  limparMods('src/jobs/avisaExpiracao.js', 'src/services/whatsappAutomacao.js', 'src/utils/naoPerturbe.js', 'src/utils/numeroEnvio.js', 'src/utils/erroEnvioWhatsapp.js', 'src/utils/telefoneBusca.js', 'src/utils/schemaCache.js', 'src/utils/leadUtils.js', 'src/utils/linkPlanos.js');
  const dels = [], logs = [];
  const db = criarDb((sql) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ aviso_expiracao: { ativo: true, minutos: 10, template: 'Oi {{nome}} {{minutos}} {{link}}' } }) }]];
    if (/FROM radius_users ru0/.test(sql)) return [[{ username: '12345678909', liberado_em: new Date('2026-10-29T10:00:00Z'), nas_id: 3, plano: 'P', restante: 540 }]];
    if (/FROM leads/.test(sql) && !/whatsapp_optout = 1/.test(sql)) return [[{ id: 9, nome: 'Maria', telefone: '93999990000', whatsapp_optout: 0 }]];
    if (/INSERT IGNORE INTO whatsapp_avisos_expiracao/.test(sql)) return [{ affectedRows: 1 }];
    if (/DELETE FROM whatsapp_avisos_expiracao/.test(sql)) dels.push(1);
    if (/FROM empresas/.test(sql)) return [[{ nome: 'Apex' }]];
  });
  const job = carregar('src/jobs/avisaExpiracao.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async () => { if (erro) throw erro(); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async (x) => { logs.push(x); } },
    'src/utils/dominioPortal.js': { portalHostDaEmpresa: async () => 'portal.exemplo.com' },
  } });
  const fim = semLog();
  try { for (let i = 0; i < 3; i++) await job({ dormir: async () => {} }); } finally { fim(); }
  return { dels, logs };
}

test('avisaExpiracao: timeout/5xx mantem a reserva; 4xx e conexao recusada devolvem', async () => {
  for (const mk of [erroTimeout, erro5xx]) {
    const r = await rodarAviso(mk);
    assert.strictEqual(r.dels.length, 0, mk.name);
    assert.match(r.logs[0].erro_msg, /incerto/);
  }
  for (const mk of [erro4xx, erroRefused]) assert.strictEqual((await rodarAviso(mk)).dels.length, 2, mk.name);
});

async function rodarAssinaturas(erro) {
  limparMods('src/jobs/verificaAssinaturas.js', 'src/utils/erroEnvioWhatsapp.js');
  const marcados = [];
  const db = criarDb((sql, params) => {
    if (/SELECT a\.id, e\.nome, e\.telefone/.test(sql)) return [[{ id: 1, nome: 'Empresa', telefone: '93999990000', fim: new Date() }]];
    if (/UPDATE assinaturas SET ultimo_aviso/.test(sql)) marcados.push(params[0]);
    if (/UPDATE assinaturas a SET a\.status/.test(sql)) return [{ affectedRows: 0 }];
  });
  const job = carregar('src/jobs/verificaAssinaturas.js', { db, extras: {
    'src/utils/assinatura.js': { invalidar() {}, tabelaInexistente: () => false },
    'src/controllers/whatsappController.js': { enviarMensagemEstrita: async () => { throw erro(); } },
  } });
  const fim = semLog();
  try { await job(); } finally { fim(); }
  return marcados;
}

test('verificaAssinaturas: timeout/5xx marca o aviso como tratado (nao reenvia); conexao recusada tenta de novo', async () => {
  // d3 e d0 usam a mesma linha mockada: 2 avisos por rodada
  assert.strictEqual((await rodarAssinaturas(erroTimeout)).length, 2);
  assert.strictEqual((await rodarAssinaturas(erro5xx)).length, 2);
  assert.strictEqual((await rodarAssinaturas(erroRefused)).length, 0, '1a falha certa: nao grava, tenta na proxima rodada');
});

// ---------- 4. contadores em memoria ----------
test('criarContadorTentativas: limite de chaves (descarta as mais antigas), validade e limpar', () => {
  const { criarContadorTentativas } = require('../../src/utils/erroEnvioWhatsapp');
  let agora = 1_000_000;
  const c = criarContadorTentativas({ max: 5000, validadeMs: 1000, agora: () => agora });
  assert.strictEqual(c.incrementar('a'), 1);
  assert.strictEqual(c.incrementar('a'), 2);
  c.limpar('a');
  assert.strictEqual(c.tamanho(), 0);
  const g = criarContadorTentativas({ max: 5000, agora: () => agora });
  for (let i = 0; i < 6000; i++) g.incrementar(`k${i}`);
  assert.strictEqual(g.tamanho(), 5000);
  assert.ok(!g._mapa.has('k0') && g._mapa.has('k5999'), 'as mais antigas saem');
  c.incrementar('velha'); agora += 2000; c.incrementar('nova');
  assert.ok(!c._mapa.has('velha'), 'passou da validade');
  assert.ok(c._mapa.has('nova'));
});

test('boasVindasEmpresa: enviadosPorTelefone poda entradas com mais de 24 h', () => {
  limparMods('src/services/boasVindasEmpresa.js');
  const svc = carregar('src/services/boasVindasEmpresa.js', { db: criarDb() });
  const mapa = svc._enviadosPorTelefone;
  mapa.set('1111111111', Date.now() - 25 * 3600 * 1000);
  mapa.set('2222222222', Date.now() - 3600 * 1000);
  svc.podarEnviados();
  assert.ok(!mapa.has('1111111111'));
  assert.ok(mapa.has('2222222222'));
});

// ---------- 6. chatbot x CPF confirmado ----------
test('chatbot: saldo e planos so usam o cadastro com CPF confirmado (sem isso: "nao localizei" e link generico)', async () => {
  limparMods('src/services/whatsappChatbot.js', 'src/services/whatsappAutomacao.js', 'src/utils/schemaCache.js', 'src/utils/leadAutorizadoConversa.js');
  const bot = require('../../src/utils/chatbot');
  const cfg = { ...bot.padrao(), ativo: true };
  const rodar = async (tecla, confirmado) => {
    limparMods('src/services/whatsappChatbot.js', 'src/services/whatsappAutomacao.js', 'src/utils/schemaCache.js');
    const enviados = [], links = [];
    let consultouSaldo = 0;
    const db = criarDb((sql) => {
      if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [[{ n: 1 }]];
      if (/FROM empresa_configs/.test(sql)) return [[{ config_json: JSON.stringify({ chatbot: cfg }) }]];
      if (/SELECT \* FROM whatsapp_conversas/.test(sql)) return [[{ id: 5, nome: 'Maria', telefone: '5593999990000', lead_id: 9, atendente_id: null, chatbot_estado: 'menu', chatbot_em: new Date() }]];
      if (/direcao = 'out'/.test(sql)) return [[{ n: 0 }]];
      if (/SELECT id, cpf FROM leads/.test(sql)) return [[{ id: 9, cpf: '123.456.789-09' }]];
      if (/SELECT nas_id FROM radius_users/.test(sql)) return [[{ nas_id: 3 }]];
    });
    const mod = carregar('src/services/whatsappChatbot.js', { db, extras: {
      'src/utils/assinatura.js': { temRecurso: async () => true },
      'src/utils/telefoneBusca.js': { exprTelefoneFim10: async () => 'x' },
      'src/utils/leadUtils.js': { cpfConfirmado: async () => confirmado, verificarSaldoRadius: async () => { consultouSaldo++; return { existe: true, temSaldo: true, tempoRestante: 1500 }; } },
      'src/utils/linkPlanos.js': { linkPlanosDoCliente: async (emp, o) => { links.push(o); return 'https://p.x/planos'; } },
      'src/services/whatsappAtendimento.js': { enviarTexto: async (...a) => { enviados.push(a[3]); } },
    } });
    await mod.processar(7, 5, { fromMe: false, tipo: 'texto', texto: tecla }, new Date());
    return { enviados, links, consultouSaldo };
  };
  let r = await rodar('1', false);
  assert.match(r.enviados[0], /Não encontrei um cadastro ligado a este número/);
  assert.strictEqual(r.consultouSaldo, 0, 'nem consulta o saldo');
  r = await rodar('1', true);
  assert.match(r.enviados[0], /cerca de 25 minutos/);
  r = await rodar('2', false);
  assert.deepStrictEqual(r.links[0], { clienteId: undefined, nasId: null }, 'link generico, sem cliente_id');
  r = await rodar('2', true);
  assert.deepStrictEqual(r.links[0], { clienteId: 9, nasId: 3 });
});

// ---------- 7. IA: rajada e teto diario ----------
const claude = require('../../src/services/claudeClient');
const cfgIa = require('../../src/utils/iaAtendente');
const resp = (t) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: t }], usage: { input_tokens: 1, output_tokens: 1 } });

function montarIa({ create, ultimaDirecao = 'in', tetoEnv } = {}) {
  limparMods('src/services/whatsappIaAtendente.js', 'src/services/whatsappAutomacao.js', 'src/utils/schemaCache.js', 'src/utils/tetoDiarioIa.js');
  if (tetoEnv !== undefined) process.env.IA_TETO_DIA_EMPRESA = String(tetoEnv); else delete process.env.IA_TETO_DIA_EMPRESA;
  const enviados = [], uso = { reservar: 0, devolver: 0 };
  const cfg = { ...cfgIa.padrao(), ativo: true, base_conhecimento: 'Plano 1h: R$ 5', quando: 'sempre' };
  const db = criarDb((sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [[{ n: 1 }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: JSON.stringify({ ia_atendente: cfg }) }]];
    if (/SELECT \* FROM whatsapp_conversas/.test(sql)) return [[{ id: 5, nome: 'Maria', telefone: '5593999990000', lead_id: null, atendente_id: null, chatbot_estado: null, chatbot_em: null }]];
    if (/direcao = 'out' AND automatica = 0/.test(sql)) return [[{ n: 0 }]];
    if (/AND ia = 1 AND criado_em/.test(sql)) return [[{ n: 0 }]];
    if (/AND ia = 1$/.test(sql)) return [[{ n: 1 }]];
    if (/SELECT nome FROM empresas/.test(sql)) return [[{ nome: 'Acme' }]];
    if (/SELECT direcao, texto FROM whatsapp_mensagens/.test(sql)) return [[{ direcao: 'in', texto: 'oi' }]];
    if (/SELECT direcao FROM whatsapp_mensagens/.test(sql)) return [[{ direcao: ultimaDirecao }]];
  });
  const mod = carregar('src/services/whatsappIaAtendente.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true, obterStatus: async () => ({ ia_respostas_mes: null }) }, // plano ILIMITADO
    'src/utils/naoPerturbe.js': { estaBloqueado: async () => false },
    'src/utils/telefoneBusca.js': { exprTelefoneFim10: async () => 'x' },
    'src/utils/leadUtils.js': { cpfConfirmado: async () => true, verificarSaldoRadius: async () => ({ existe: false }) },
    'src/utils/linkPlanos.js': { linkPlanosDoCliente: async () => 'https://p.x' },
    'src/services/iaUso.js': { reservar: async () => { uso.reservar++; return true; }, devolver: async () => { uso.devolver++; }, registrarTokens: async () => {} },
    'src/services/whatsappAtendimento.js': { enviarTexto: async (...a) => { enviados.push(a); } },
  } });
  claude.disponivel = () => true;
  claude.obterCliente = () => ({ messages: { create } });
  return { mod, enviados, uso, db };
}
const msg = (t) => ({ fromMe: false, tipo: 'texto', texto: t });

test('IA rajada: mensagem que chega com a conversa ocupada fica pendente e a conversa e processada UMA vez de novo', async () => {
  let liberar; let chamadas = 0;
  const create = async () => { chamadas++; if (chamadas === 1) await new Promise((r) => { liberar = r; }); return resp(`resposta ${chamadas}`); };
  const { mod, enviados } = montarIa({ create });
  const a = mod.processar(7, 5, msg('primeira'));
  await new Promise((r) => setTimeout(r, 20));
  const b = await mod.processar(7, 5, msg('segunda'));
  assert.deepStrictEqual([b.tratada, b.motivo], [true, 'em_andamento'], 'a automatica nao dispara para a 2a');
  liberar();
  const ra = await a;
  assert.strictEqual(ra.motivo, 'respondida');
  assert.strictEqual(chamadas, 2, 'reprocessada uma vez');
  assert.strictEqual(enviados.length, 2);
  // nada fica pendente depois: nova mensagem isolada = 1 chamada so
  chamadas = 10;
  await mod.processar(7, 5, msg('terceira'));
  assert.strictEqual(chamadas, 11);
});

test('IA rajada: se a ultima mensagem ja e nossa (a resposta em curso ja viu a rajada), nao responde de novo', async () => {
  let liberar; let chamadas = 0;
  const create = async () => { chamadas++; if (chamadas === 1) await new Promise((r) => { liberar = r; }); return resp('ok'); };
  const { mod, enviados } = montarIa({ create, ultimaDirecao: 'out' });
  const a = mod.processar(7, 5, msg('1'));
  await new Promise((r) => setTimeout(r, 20));
  await mod.processar(7, 5, msg('2'));
  liberar(); await a;
  assert.strictEqual(chamadas, 1);
  assert.strictEqual(enviados.length, 1);
});

test('IA: teto diario por empresa (IA_TETO_DIA_EMPRESA) vale mesmo com plano ilimitado e entrega a um humano', async () => {
  const create = async () => resp('ola');
  const { mod, enviados, uso, db } = montarIa({ create, tetoEnv: 2 });
  const r = [];
  for (let i = 0; i < 3; i++) r.push(await mod.processar(7, 5, msg(`m${i}`)));
  assert.deepStrictEqual(r.map((x) => x.motivo), ['respondida', 'respondida', 'teto_diario']);
  assert.ok(db.calls.some((c) => /SET chatbot_estado = 'humano'/.test(c.sql)), 'conversa entregue a humano');
  assert.ok(db.calls.some((c) => /teto di/.test(JSON.stringify(c.params))), 'nota interna com o motivo');
  assert.strictEqual(uso.devolver, 1, 'a reserva mensal da 3a e devolvida');
  assert.strictEqual(enviados.length, 3, '2 respostas + aviso de transferencia');
  // outra empresa tem teto proprio
  const ok = await mod.processar(8, 5, msg('outra')).catch(() => null);
  assert.ok(ok);
  delete process.env.IA_TETO_DIA_EMPRESA;
});

test('tetoDiarioIa: padrao 500, invalido volta ao padrao, devolver libera e dias antigos sao podados', () => {
  limparMods('src/utils/tetoDiarioIa.js');
  delete process.env.IA_TETO_DIA_EMPRESA;
  const t = require('../../src/utils/tetoDiarioIa');
  assert.strictEqual(t.teto(), 500);
  process.env.IA_TETO_DIA_EMPRESA = 'abc'; assert.strictEqual(t.teto(), 500);
  process.env.IA_TETO_DIA_EMPRESA = '1';
  assert.strictEqual(t.reservar(1), true);
  assert.strictEqual(t.reservar(1), false);
  t.devolver(1);
  assert.strictEqual(t.reservar(1), true);
  t._usoDia.set('1|2000-01-01', 9);
  t.reservar(2);
  assert.ok(!t._usoDia.has('1|2000-01-01'));
  delete process.env.IA_TETO_DIA_EMPRESA;
});

// ---------- 8. limparTextoVar ----------
test('limparTextoVar: remove URL com esquema e dominio sem esquema, preserva abreviacoes de nome', () => {
  limparMods('src/services/boasVindasEmpresa.js');
  const { limparTextoVar } = carregar('src/services/boasVindasEmpresa.js', { db: criarDb() });
  for (const [entrada, saida] of [
    ['Sr. Joao', 'Sr. Joao'],
    ['Provedor Ltda.', 'Provedor Ltda.'],
    ['S.A. Telecom', 'S.A. Telecom'],
    ['Joao & Cia.', 'Joao & Cia.'],
    ['Net Fibra bit.ly/promo', 'Net Fibra'],
    ['Loja loja.com.br/oferta', 'Loja'],
    ['Acesse exemplo.com agora', 'Acesse agora'],
    ['Clique goo.gl/abc e ganhe', 'Clique e ganhe'],
    ['https://evil.com/x Fulano', 'Fulano'],
    ['www.evil.com Fulano', 'Fulano'],
    ['Fulano\nde\tTal', 'Fulano de Tal'],
  ]) assert.strictEqual(limparTextoVar(entrada), saida, entrada);
  assert.strictEqual(limparTextoVar('a'.repeat(80)).length, 60);
});

// ---------- 9. trava com watchdog ----------
test('criarTrava: bloqueia a 2a rodada, solta no finally e libera trava presa alem do maximo (com aviso)', () => {
  const { criarTrava } = require('../../src/utils/travaJob');
  let t = 0;
  const trava = criarTrava('teste', 1000, { agora: () => t });
  assert.strictEqual(trava.tentar(), true);
  const g1 = trava.ultima;
  assert.strictEqual(trava.tentar(), false);
  t = 900; assert.strictEqual(trava.tentar(), false);
  const logs = []; const w = console.warn; console.warn = (m) => logs.push(m);
  try {
    t = 1400;
    assert.strictEqual(trava.tentar(), true, 'presa ha mais de maxMs: libera');
  } finally { console.warn = w; }
  assert.match(logs[0], /\[job\] trava de teste presa ha 1s, liberando/);
  const g2 = trava.ultima;
  trava.soltar(g1); // a rodada antiga acordando depois nao solta a trava da nova
  assert.strictEqual(trava.ocupada(), true);
  trava.soltar(g2);
  assert.strictEqual(trava.ocupada(), false);
  assert.strictEqual(trava.tentar(), true);
});

test('jobs usam a trava com watchdog (nenhum emExecucao solto sobrou)', () => {
  const fs = require('node:fs');
  const dir = path.join(ROOT, 'src/jobs');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /emExecucao/, f);
    if (/trava\./.test(src)) assert.match(src, /criarTrava\(/, f);
  }
});
