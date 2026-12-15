// Varredura 2026-12 (10a leva): rele de link pelo nome, eco fromMe com marcas, reserva por destinatario na fila de
// promocoes, renovar a trava, alerta de equipamento sem marca falsa, aviso de expiracao (SQL), envio de aviso em
// rascunho e limpeza de pendentes da IA.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const axios = require('axios');
const { criarDb, carregar } = require('../helpers/mocks');

const ROOT = path.resolve(__dirname, '../..');
const semLog = () => { const w = console.warn, e = console.error; console.warn = console.error = () => {}; return () => { console.warn = w; console.error = e; }; };
const limparMods = (...fs) => fs.forEach((f) => delete require.cache[require.resolve(path.join(ROOT, f))]);
const notifyReal = require('../../src/services/whatsappNotify');

// ---------- 1. {{nome}} sem URL/dominio ----------
test('promocao e aviso operacional: o primeiro nome nao carrega link nem dominio', () => {
  const { montarMensagem } = require('../../src/utils/promocaoWhatsapp');
  const { montarMensagemAviso } = require('../../src/utils/avisoOperacional');
  assert.strictEqual(montarMensagem('Oi {{nome}}', 'http://evil.com/x Silva').startsWith('Oi cliente'), true);
  assert.match(montarMensagem('Oi {{nome}}', 'evil.com.br'), /^Oi cliente/);
  assert.match(montarMensagem('Oi {{nome}}', 'Maria Souza'), /^Oi Maria/);
  assert.strictEqual(montarMensagemAviso('Oi {{nome}}', 'www.evil.com'), 'Oi cliente');
  assert.strictEqual(montarMensagemAviso('Oi {{nome}}', 'Joao Pedro'), 'Oi Joao');
  assert.strictEqual(montarMensagemAviso('Oi {{nome}}', ''), 'Oi cliente');
});

// ---------- 3. travaJob.renovar ----------
test('travaJob.renovar: reinicia o relogio so da dona da trava e evita a liberacao do watchdog', () => {
  const { criarTrava } = require('../../src/utils/travaJob');
  let t = 0;
  const trava = criarTrava('x', 1000, { agora: () => t });
  assert.strictEqual(trava.tentar(), true);
  const g = trava.ultima;
  t = 900;
  assert.strictEqual(trava.renovar(g), true);
  t = 1500; // sem renovar ja teria passado de 1000
  const s = semLog();
  try { assert.strictEqual(trava.tentar(), false, 'trava renovada nao e liberada'); } finally { s(); }
  assert.strictEqual(trava.renovar(g + 99), false, 'geracao errada nao renova');
  trava.soltar(g);
  assert.strictEqual(trava.renovar(g), false, 'solta: nada a renovar');
});

// ---------- 3b. enviaPromocoes: reserva antes de enviar ----------
function jobPromo({ reservaAfetada = 1 } = {}) {
  limparMods('src/jobs/enviaPromocoes.js', 'src/utils/naoPerturbe.js', 'src/utils/promocaoWhatsapp.js');
  const ordem = [];
  const db = criarDb((sql) => {
    if (/FROM promocao_envios WHERE status = 'em_andamento'/.test(sql)) return [[{ id: 1, empresa_id: 7, mensagem: 'Oi {{nome}}' }]];
    if (/FROM promocao_destinatarios\s+WHERE envio_id = \? AND status = 'pendente'/.test(sql)) return [[{ id: 11, lead_id: null, telefone: '5511988887777', nome: 'Ana' }]];
    if (/^SELECT status FROM promocao_envios/.test(sql)) return [[{ status: 'em_andamento' }]];
    if (/AND status = 'pendente'$/.test(sql) && /^UPDATE promocao_destinatarios/.test(sql)) { ordem.push('reserva'); return [{ affectedRows: reservaAfetada }]; }
    if (/GROUP BY status/.test(sql)) return [[]];
  });
  const enviados = [];
  const fn = carregar('src/jobs/enviaPromocoes.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/utils/naoPerturbe.js': { estaBloqueado: async () => false, emSilencio: async () => false },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async (...a) => { ordem.push('envio'); enviados.push(a); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
  } });
  return { fn, db, ordem, enviados };
}

test('enviaPromocoes: reserva o destinatario ANTES de enviar e nao envia se outra rodada ja o pegou', async () => {
  const a = jobPromo();
  await a.fn({ dormir: async () => {} });
  assert.deepStrictEqual(a.ordem, ['reserva', 'envio']);
  assert.strictEqual(a.enviados.length, 1);
  const b = jobPromo({ reservaAfetada: 0 });
  await b.fn({ dormir: async () => {} });
  assert.strictEqual(b.enviados.length, 0, 'reserva perdida: nao envia em dobro');
});

test('enviaPromocoes: falha no envio vira erro (nunca volta a pendente)', async () => {
  limparMods('src/jobs/enviaPromocoes.js');
  const db = criarDb((sql) => {
    if (/FROM promocao_envios WHERE status = 'em_andamento'/.test(sql)) return [[{ id: 1, empresa_id: 7, mensagem: 'Oi' }]];
    if (/FROM promocao_destinatarios\s+WHERE envio_id = \? AND status = 'pendente'/.test(sql)) return [[{ id: 11, lead_id: null, telefone: '5511988887777', nome: 'Ana' }]];
    if (/^SELECT status FROM promocao_envios/.test(sql)) return [[{ status: 'em_andamento' }]];
    if (/^UPDATE promocao_destinatarios SET status = 'enviado'/.test(sql)) return [{ affectedRows: 1 }];
    if (/GROUP BY status/.test(sql)) return [[]];
  });
  const fn = carregar('src/jobs/enviaPromocoes.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/utils/naoPerturbe.js': { estaBloqueado: async () => false, emSilencio: async () => false },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async () => { throw new Error('timeout'); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
  } });
  await fn({ dormir: async () => {} });
  assert.ok(db.calls.some((c) => /SET status = 'erro'/.test(c.sql)));
  assert.ok(!db.calls.some((c) => /SET status = 'pendente'/.test(c.sql)));
});

// ---------- 4. alertaEquipamentos: ninguem recebeu = tenta de novo ----------
async function rodarAlerta({ estado, testarOk, falhaEnvio }) {
  limparMods('src/jobs/alertaEquipamentos.js', 'src/services/whatsappAutomacao.js');
  const db = criarDb((sql) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ alerta_equipamentos: { ativo: true, telefones: ['93999990000'], falhas: 3, avisar_volta: true } }) }]];
    if (/FROM mikrotiks WHERE empresa_id/.test(sql)) return [[{ id: 3, empresa_id: 7, nome: 'Roteador', ip: '10.0.0.1', tipo: 'mikrotik' }]];
    if (/FROM equipamento_status WHERE empresa_id/.test(sql)) return [estado ? [{ mikrotik_id: 3, ...estado }] : []];
  });
  const job = carregar('src/jobs/alertaEquipamentos.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async () => { if (falhaEnvio) throw new Error('evolution fora'); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
  } });
  const fim = semLog();
  try { await job({ dormir: async () => {}, testar: async () => (testarOk ? { sucesso: true } : { sucesso: false, erro: 'x' }), agora: new Date('2026-10-29T15:00:00Z') }); } finally { fim(); }
  return db;
}

test('alertaEquipamentos: aviso de queda que ninguem recebeu desfaz alertado; com envio ok mantem', async () => {
  const falhando = { online: 0, falhas: 2, alertado: 0, falha_desde: new Date('2026-10-29T14:00:00Z') };
  const ruim = await rodarAlerta({ estado: falhando, testarOk: false, falhaEnvio: true });
  assert.ok(ruim.calls.some((c) => /UPDATE equipamento_status SET alertado = 0/.test(c.sql)), 'desfaz a marca');
  const bom = await rodarAlerta({ estado: falhando, testarOk: false, falhaEnvio: false });
  assert.ok(!bom.calls.some((c) => /UPDATE equipamento_status SET alertado = 0/.test(c.sql)), 'recebeu: nao repete');
});

test('alertaEquipamentos: aviso de volta que ninguem recebeu volta a marcar alertado para tentar de novo', async () => {
  const caido = { online: 0, falhas: 5, alertado: 1, falha_desde: new Date('2026-10-29T14:00:00Z') };
  const ruim = await rodarAlerta({ estado: caido, testarOk: true, falhaEnvio: true });
  assert.ok(ruim.calls.some((c) => /UPDATE equipamento_status SET alertado = 1, falha_desde/.test(c.sql)));
  const bom = await rodarAlerta({ estado: caido, testarOk: true, falhaEnvio: false });
  assert.ok(!bom.calls.some((c) => /UPDATE equipamento_status SET alertado = 1/.test(c.sql)));
});

// ---------- 5. avisaExpiracao: SQL ----------
test('avisaExpiracao: SQL exclui aviso ja reservado, so aceita CPF e ordena pelo menor tempo restante; nome sem link', async () => {
  limparMods('src/jobs/avisaExpiracao.js', 'src/services/whatsappAutomacao.js', 'src/utils/naoPerturbe.js', 'src/utils/numeroEnvio.js', 'src/utils/erroEnvioWhatsapp.js', 'src/utils/telefoneBusca.js', 'src/utils/schemaCache.js', 'src/utils/leadUtils.js', 'src/utils/linkPlanos.js');
  const msgs = [];
  let sqlSessoes = '';
  const db = criarDb((sql) => {
    if (/FROM empresa_configs WHERE config_type = 'whatsapp'/.test(sql)) return [[{ empresa_id: 7, config_json: JSON.stringify({ aviso_expiracao: { ativo: true, minutos: 10, template: 'Oi {{nome}} {{minutos}}' } }) }]];
    if (/FROM radius_users ru0/.test(sql)) { sqlSessoes = sql; return [[{ username: '12345678909', liberado_em: new Date('2026-10-29T10:00:00Z'), nas_id: 3, plano: 'P', restante: 540 }]]; }
    if (/FROM leads/.test(sql) && !/whatsapp_optout = 1/.test(sql)) return [[{ id: 9, nome: 'evil.com', telefone: '93999990000', whatsapp_optout: 0 }]];
    if (/INSERT IGNORE INTO whatsapp_avisos_expiracao/.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM empresas/.test(sql)) return [[{ nome: 'Apex' }]];
  });
  const job = carregar('src/jobs/avisaExpiracao.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true },
    'src/controllers/whatsappController.js': { instanciaConectada: async () => true, enviarMensagemEstrita: async (_t, m) => { msgs.push(m); } },
    'src/services/whatsappNotify.js': { ...notifyReal, gravarLog: async () => {} },
    'src/utils/dominioPortal.js': { portalHostDaEmpresa: async () => 'portal.exemplo.com' },
  } });
  const fim = semLog();
  try { for (let i = 0; i < 3; i++) await job({ dormir: async () => {} }); } finally { fim(); } // mesmo padrao do auditoriaJobs9
  assert.match(sqlSessoes, /NOT EXISTS \(SELECT 1 FROM whatsapp_avisos_expiracao/);
  assert.match(sqlSessoes, /wa\.liberado_em = COALESCE\(ru\.liberado_em, '1970-01-01 00:00:00'\)/);
  assert.match(sqlSessoes, /REGEXP '\^\(e\[0-9\]\+_\)\?\[0-9\]\{11\}\$'/);
  assert.match(sqlSessoes, /ORDER BY t\.restante ASC\s+LIMIT 50/);
  assert.strictEqual(msgs[0], 'Oi cliente 9');
});

// ---------- 6. avisoClientes: rascunho -> destinatarios -> em_andamento ----------
function avisoMod(falhaDest) {
  limparMods('src/services/avisoClientes.js');
  const calls = [];
  const db = criarDb((sql) => {
    calls.push(sql);
    if (/^INSERT INTO promocao_envios/.test(sql)) return [{ insertId: 50 }];
    if (/^INSERT INTO promocao_destinatarios/.test(sql) && falhaDest) throw new Error('banco caiu');
    return [{ affectedRows: 1 }];
  });
  const mod = carregar('src/services/avisoClientes.js', { db, extras: {
    'src/utils/manutencaoPublico.js': { selecionarPublico: async () => ({ destinatarios: [{ lead_id: 1, telefone: '5593999990000', nome: 'Ana' }] }) },
    'src/utils/numeroEnvio.js': { numeroPadrao: async () => 0 },
  } });
  return { mod, db, calls };
}

test('avisoClientes: cria rascunho, insere destinatarios e so entao libera; falha apaga o envio e relanca', async () => {
  const ok = avisoMod(false);
  const id = await ok.mod.criarEnvioAviso(ok.db, { empresaId: 7, equipamentoId: null, nome: 'n', mensagem: 'm', filtros: {} });
  assert.strictEqual(id, 50);
  const ins = ok.calls.findIndex((s) => /^INSERT INTO promocao_envios/.test(s));
  const dest = ok.calls.findIndex((s) => /^INSERT INTO promocao_destinatarios/.test(s));
  const lib = ok.calls.findIndex((s) => /SET status = 'em_andamento'/.test(s));
  assert.ok(ins >= 0 && ins < dest && dest < lib, 'ordem rascunho, destinatarios, liberar');
  assert.match(ok.calls[ins], /'rascunho'/);
  const ruim = avisoMod(true);
  await assert.rejects(() => ruim.mod.criarEnvioAviso(ruim.db, { empresaId: 7, equipamentoId: null, nome: 'n', mensagem: 'm' }), /banco caiu/);
  assert.ok(ruim.calls.some((s) => /^DELETE FROM promocao_envios WHERE id = \?/.test(s)));
  assert.ok(!ruim.calls.some((s) => /SET status = 'em_andamento'/.test(s)));
});

// ---------- 2. eco fromMe antes da resposta HTTP ----------
test('enviarMensagem: eco fromMe chegou antes (ER_DUP_ENTRY) copia automatica, autor e ia para a linha real', async () => {
  limparMods('src/services/whatsappAtendimento.js', 'src/utils/schemaCache.js');
  const db = criarDb((sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [[{ n: 1 }]];
    if (/^INSERT INTO whatsapp_mensagens/.test(sql)) return [{ insertId: 90 }];
    if (/SET wa_id = \?, status = 'enviada'/.test(sql)) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
  });
  const svc = carregar('src/services/whatsappAtendimento.js', { db, extras: { 'src/controllers/whatsappController.js': {
    getEvolutionConfig: async () => ({ apiUrl: 'http://evo', apiKey: 'k', instanceName: 'empresa_7' }), formatarNumeroComNonoDigito: (n) => n,
  } } });
  const postOrig = axios.post;
  axios.post = async () => ({ data: { key: { id: 'WAID9' } } });
  try {
    const r = await svc.enviarTexto(7, 3, { id: 5, jid: '5593999990000@s.whatsapp.net', telefone: '5593999990000', numero_id: 0 }, 'oi', { automatica: true, ia: true });
    assert.deepStrictEqual([r.id, r.duplicada, r.wa_id], [null, true, 'WAID9']);
  } finally { axios.post = postOrig; }
  const up = db.calls.find((c) => /^UPDATE whatsapp_mensagens SET admin_id = COALESCE/.test(c.sql));
  assert.ok(up, 'copia as marcas para a linha real');
  assert.match(up.sql, /automatica = 1/);
  assert.match(up.sql, /ia = 1/);
  assert.match(up.sql, /WHERE empresa_id = \? AND wa_id = \?/);
  assert.deepStrictEqual(up.params, [3, 7, 'WAID9']);
  const iUp = db.calls.indexOf(up);
  const iDel = db.calls.findIndex((c) => /^DELETE FROM whatsapp_mensagens WHERE id = \?/.test(c.sql));
  assert.ok(iUp < iDel, 'copia antes de apagar a tmp');
});

// ---------- 7. IA: excecao limpa pendentes ----------
test('IA processar: excecao em processarUnico nao deixa entrada presa em pendentes (nao reprocessa depois)', async () => {
  limparMods('src/services/whatsappIaAtendente.js', 'src/services/whatsappAutomacao.js', 'src/utils/schemaCache.js');
  const claude = require('../../src/services/claudeClient');
  const cfgIa = require('../../src/utils/iaAtendente');
  const cfg = { ...cfgIa.padrao(), ativo: true, base_conhecimento: 'Plano', quando: 'sempre' };
  let soltar; const portao = new Promise((r) => { soltar = r; });
  let quebrar = true;
  const enviados = [];
  const db = criarDb(async (sql) => {
    if (/INFORMATION_SCHEMA\.COLUMNS/.test(sql)) return [[{ n: 1 }]];
    if (/FROM empresa_configs/.test(sql)) return [[{ config_json: JSON.stringify({ ia_atendente: cfg, automacao: {} }) }]];
    if (/SELECT \* FROM whatsapp_conversas/.test(sql)) return [[{ id: 5, nome: 'Maria', telefone: '5593999990000', lead_id: 9, atendente_id: null, chatbot_estado: null, chatbot_em: null }]];
    if (/direcao = 'out' AND automatica = 0/.test(sql)) return [[{ n: 0 }]];
    if (/AND ia = 1 AND criado_em/.test(sql)) return [[{ n: 0 }]];
    if (/AND ia = 1$/.test(sql)) return [[{ n: 0 }]];
    if (/SELECT nome FROM empresas/.test(sql)) return [[{ nome: 'Acme' }]];
    if (/SELECT direcao FROM whatsapp_mensagens/.test(sql)) return [[{ direcao: 'in' }]];
    if (/SELECT direcao, texto FROM whatsapp_mensagens/.test(sql)) {
      if (quebrar) { quebrar = false; await portao; throw new Error('banco caiu'); }
      return [[{ direcao: 'in', texto: 'oi' }]];
    }
  });
  const mod = carregar('src/services/whatsappIaAtendente.js', { db, extras: {
    'src/utils/assinatura.js': { temRecurso: async () => true, obterStatus: async () => ({ ia_respostas_mes: 100 }) },
    'src/utils/naoPerturbe.js': { estaBloqueado: async () => false },
    'src/utils/telefoneBusca.js': { exprTelefoneFim10: async () => 'x' },
    'src/utils/leadUtils.js': { cpfConfirmado: async () => true, verificarSaldoRadius: async () => ({ existe: false }) },
    'src/utils/linkPlanos.js': { linkPlanosDoCliente: async () => 'https://p/x' },
    'src/services/iaUso.js': { reservar: async () => true, devolver: async () => {}, registrarTokens: async () => {} },
    'src/services/whatsappAtendimento.js': { enviarTexto: async (...a) => { enviados.push(a); } },
  } });
  let chamadasClaude = 0;
  claude.disponivel = () => true;
  claude.obterCliente = () => ({ messages: { create: async () => { chamadasClaude++; return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }; } } });
  const msg = { fromMe: false, tipo: 'texto', texto: 'oi' };
  const fim = semLog();
  try {
    const p1 = mod.processar(7, 5, msg);
    await new Promise((r) => setImmediate(r));
    const r2 = await mod.processar(7, 5, msg); // chega durante a resposta: vira pendente
    assert.strictEqual(r2.motivo, 'em_andamento');
    soltar();
    await assert.rejects(p1, /banco caiu/);
    assert.strictEqual(chamadasClaude, 0);
    const r3 = await mod.processar(7, 5, msg); // se sobrou pendente, reprocessaria e chamaria o Claude 2x
    assert.strictEqual(r3.motivo, 'respondida');
    assert.strictEqual(chamadasClaude, 1, 'sem pendente preso: so a resposta atual');
  } finally { fim(); }
});
