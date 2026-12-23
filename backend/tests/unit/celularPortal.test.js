// Portal "Cadastro por celular": config, codigo por WhatsApp (envio, limites, confirmacao) e liberacao pelo leadLogin.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'x'.repeat(40);
const cel = require('../../src/utils/celularPortal');

const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const MAC = 'AA:BB:CC:DD:EE:FF';

test('celularPortal utils: config higienizada, codigo de 6 digitos e hash conferido', () => {
  assert.deepStrictEqual(cel.sanitizarConfig({}), { ...cel.CONFIG_PADRAO });
  const c = cel.sanitizarConfig({ titulo: ' Oi ', exigir_codigo: false, pedir_nome: 'x', lixo: 1, texto_botao: 'a'.repeat(99) });
  assert.strictEqual(c.titulo, 'Oi');
  assert.strictEqual(c.exigir_codigo, false);
  assert.strictEqual(c.pedir_nome, true);          // so "false" de verdade desliga
  assert.strictEqual(c.texto_botao.length, 30);
  assert.ok(!('lixo' in c));
  for (let i = 0; i < 200; i++) assert.match(cel.gerarCodigo(), /^\d{6}$/);
  const h = cel.hashCodigo(7, '5593991935695', '123456');
  assert.ok(cel.codigoConfere(7, '5593991935695', '123456', h));
  assert.ok(!cel.codigoConfere(7, '5593991935695', '123457', h));
  assert.ok(!cel.codigoConfere(8, '5593991935695', '123456', h));   // outra empresa
  assert.ok(!cel.codigoConfere(7, '5593991935695', { $ne: 1 }, h));
});

function montar({ cfg = {}, linha, contagem = 0, envioFalha = false, recurso = true } = {}) {
  const enviados = []; const leadCalls = [];
  const db = criarDb(async (sql, p) => {
    if (/FROM mikrotiks WHERE id/.test(sql)) return [[{ empresa_id: 7 }]];
    if (/FROM portais/.test(sql)) return [[{ id: 3, configuracoes: JSON.stringify(cfg) }]];
    if (/SELECT COUNT\(\*\) n FROM celular_codigos/.test(sql)) return [[{ n: contagem }]];
    if (/INSERT INTO celular_codigos/.test(sql)) return [{ insertId: 11 }];
    if (/SELECT id, mac, codigo_hash, tentativas FROM celular_codigos/.test(sql)) return [linha ? [linha] : []];
    if (/UPDATE celular_codigos SET usado_em = NOW\(\) WHERE id = \? AND usado_em IS NULL/.test(sql)) return [{ affectedRows: 1 }];
    if (/FROM empresas/.test(sql)) return [[{ nome: 'Provedor X' }]];
    return undefined;
  });
  const c = carregar('src/controllers/celularPortalController.js', { db, extras: {
    'src/services/whatsappNotify.js': { normalizarTelefone: (t) => { const d = String(t || '').replace(/\D/g, ''); return d.length === 11 ? '55' + d : d.length === 13 ? d : null; } },
    'src/utils/assinatura.js': { temRecurso: async () => recurso },
    'src/utils/numeroEnvio.js': { numeroPadrao: async () => 0 },
    'src/controllers/whatsappController.js': { enviarMensagemEstrita: async (tel, msg) => { if (envioFalha) throw new Error('evo fora'); enviados.push({ tel, msg }); } },
    'src/controllers/leadController.js': { leadLogin: async (req, res) => { leadCalls.push(req.body); res.json({ success: true, username: 'e7_x' }); } },
  } });
  return { c, db, enviados, leadCalls };
}

test('celularPortal utils: fundo (tipo, cores, escurecer) higienizado e imagem so de upload proprio', () => {
  const pad = cel.sanitizarConfig({});
  assert.strictEqual(pad.fundo_tipo, 'padrao');
  assert.ok(!('fundo_imagem' in pad));
  const c = cel.sanitizarConfig({ fundo_tipo: 'degrade', fundo_cor1: '#112233', fundo_cor2: 'red', fundo_escurecer: 99 });
  assert.strictEqual(c.fundo_tipo, 'degrade');
  assert.strictEqual(c.fundo_cor1, '#112233');
  assert.strictEqual(c.fundo_cor2, cel.CONFIG_PADRAO.fundo_cor2);      // cor invalida volta ao padrao
  assert.strictEqual(c.fundo_escurecer, cel.CONFIG_PADRAO.fundo_escurecer);
  assert.strictEqual(cel.sanitizarConfig({ fundo_tipo: 'javascript' }).fundo_tipo, 'padrao');
  const boa = '/uploads/logos/portal-fundo-9-1700000000000.jpg';
  assert.strictEqual(cel.sanitizarConfig({ fundo_imagem: boa }).fundo_imagem, boa);
  for (const ruim of ['https://x.com/a.jpg', '/uploads/logos/../../etc/passwd', '/uploads/logos/portal-9-1.jpg', 'url(javascript:1)', '/uploads/logos/portal-fundo-9-1.svg']) {
    assert.ok(!('fundo_imagem' in cel.sanitizarConfig({ fundo_imagem: ruim })), ruim);
  }
});

test('enviarCodigo: manda 6 digitos pelo WhatsApp, grava so o hash e nunca devolve o codigo', async () => {
  const fim = silencia();
  const { c, db, enviados } = montar();
  const res = criarRes();
  await c.enviarCodigo(criarReq({ ip: '10.1.1.5', body: { mikrotik_id: 1, portal_id: 3, telefone: '(93) 99193-5695', mac: MAC } }), res);
  fim();
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(Object.keys(res.body).sort(), ['success', 'validade_minutos']);
  assert.strictEqual(enviados.length, 1);
  assert.strictEqual(enviados[0].tel, '5593991935695');
  const codigo = enviados[0].msg.match(/\b(\d{6})\b/)[1];
  const ins = db.calls.find((x) => /INSERT INTO celular_codigos/.test(x.sql));
  assert.ok(!ins.params.includes(codigo));                       // nunca o codigo em claro
  assert.ok(cel.codigoConfere(7, '5593991935695', codigo, ins.params[4]));
  assert.strictEqual(ins.params[0], 7);                           // empresa vem do equipamento
});

test('enviarCodigo: limite de pedidos (429), MAC/celular invalidos (400), portal sem codigo (400) e envio falho desfaz', async () => {
  const fim = silencia();
  let r = montar({ contagem: 3 }); let res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC } }), res);
  assert.strictEqual(res.statusCode, 429); assert.strictEqual(r.enviados.length, 0);
  r = montar(); res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: 'lixo' } }), res);
  assert.strictEqual(res.statusCode, 400);
  res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '123', mac: MAC } }), res);
  assert.strictEqual(res.statusCode, 400);
  r = montar({ cfg: { exigir_codigo: false } }); res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC } }), res);
  assert.strictEqual(res.statusCode, 400);
  r = montar({ recurso: false }); res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC } }), res);
  assert.strictEqual(res.statusCode, 503);
  r = montar({ envioFalha: true }); res = criarRes();
  await r.c.enviarCodigo(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC } }), res);
  fim();
  assert.strictEqual(res.statusCode, 502);
  assert.ok(r.db.calls.some((x) => /DELETE FROM celular_codigos WHERE id/.test(x.sql)));   // nao deixa codigo que ninguem recebeu
});

test('entrar: codigo certo libera pelo leadLogin (celular normalizado, sem CPF); errado, de outro aparelho ou sem aceite nao', async () => {
  const fim = silencia();
  const tel = '5593991935695';
  const linha = { id: 11, mac: MAC, codigo_hash: cel.hashCodigo(7, tel, '123456'), tentativas: 0 };
  let r = montar({ linha }); let res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, portal_id: 3, nome: 'Ana', telefone: '(93) 99193-5695', codigo: '123456', mac: MAC, aceite: true, cpf: '11111111111' } }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(r.leadCalls.length, 1);
  assert.strictEqual(r.leadCalls[0].telefone, tel);
  assert.ok(!('cpf' in r.leadCalls[0]));                          // CPF do corpo nao passa
  assert.strictEqual(r.leadCalls[0].mikrotik_id, 1);

  r = montar({ linha }); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, nome: 'Ana', telefone: tel.slice(2), codigo: '000000', mac: MAC, aceite: true } }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(r.leadCalls.length, 0);
  assert.ok(r.db.calls.some((x) => /tentativas = tentativas \+ 1/.test(x.sql)));

  r = montar({ linha }); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, nome: 'Ana', telefone: tel.slice(2), codigo: '123456', mac: '11:22:33:44:55:66', aceite: true } }), res);
  assert.strictEqual(res.statusCode, 400);                        // codigo pedido por outro aparelho
  assert.strictEqual(r.leadCalls.length, 0);

  r = montar({ linha: { ...linha, tentativas: 5 } }); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, nome: 'Ana', telefone: tel.slice(2), codigo: '123456', mac: MAC, aceite: true } }), res);
  assert.strictEqual(res.statusCode, 400);                        // estourou as tentativas: nem o certo vale
  assert.strictEqual(r.leadCalls.length, 0);

  r = montar({ linha }); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, nome: 'Ana', telefone: tel.slice(2), codigo: '123456', mac: MAC } }), res);
  assert.strictEqual(res.statusCode, 400);                        // sem aceite LGPD
  assert.strictEqual(r.leadCalls.length, 0);

  r = montar({}); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, nome: 'Ana', telefone: tel.slice(2), codigo: '123456', mac: MAC, aceite: true } }), res);
  fim();
  assert.strictEqual(res.statusCode, 400);                        // nenhum codigo pendente
});

test('entrar: portal sem codigo libera direto; nome so e exigido quando a config pede', async () => {
  const fim = silencia();
  let r = montar({ cfg: { exigir_codigo: false, pedir_nome: false } }); let res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC, aceite: true } }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(r.leadCalls[0].nome, null);
  r = montar({ cfg: { exigir_codigo: false } }); res = criarRes();
  await r.c.entrar(criarReq({ body: { mikrotik_id: 1, telefone: '93991935695', mac: MAC, aceite: true } }), res);
  fim();
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(r.leadCalls.length, 0);
});
