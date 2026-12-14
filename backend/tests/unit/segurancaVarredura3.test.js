// Varredura de seguranca (2026-12, 3a): permissao da config do atendimento, IP de equipamento unico global,
// credenciais_padrao sem senha, politica de senha, super admin x dono da plataforma, papel atual no tenant.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const lerSrc = (p) => fs.readFileSync(path.join(__dirname, '../..', p), 'utf8');

// ---- 1. /api/atendimento: config e envio em massa exigem 'configuracoes' ----
test('atendimentoRoutes: rotas de configuracao/envio em massa passam por checkPermissao("configuracoes")', () => {
  const src = lerSrc('src/routes/atendimentoRoutes.js');
  assert.match(src, /const cfg = checkPermissao\("configuracoes"\)/);
  const linhas = src.split('\n').filter((l) => /^router\.(get|put|post|delete)\(/.test(l));
  const comCfg = (l) => /^router\.\w+\("[^"]+", cfg,/.test(l);
  const restritos = ['/automacao', '/chatbot', '/alerta-espera', '/ia-atendente', '/pos-compra', '/renovacao', '/aviso-expiracao', '/nao-perturbe', '/manutencoes', '/alertas-tecnicos', '/indicacoes', '/respostas-rapidas/padrao', '/grupos/:jid/membros/export', '/grupos/:jid/importar'];
  for (const l of linhas) {
    const rota = /\("([^"]+)"/.exec(l)[1];
    const deveRestringir = restritos.some((r) => rota === r || rota.startsWith(r + '/'));
    assert.strictEqual(comCfg(l), deveRestringir, l);
  }
  // O que o atendente (so 'leads') usa na tela de Conversas continua livre
  for (const livre of ['/numeros', '/conversas', '/etiquetas', '/respostas-rapidas', '/atendentes', '/ia-status', '/nao-lidas', '/relatorios', '/webhook/garantir']) {
    assert.ok(linhas.some((l) => l.includes(`"${livre}"`) && !comCfg(l)), livre);
  }
});

test('atendimentoRoutes: o router carrega e as rotas de config tem o middleware antes do handler', () => {
  const router = carregar('src/routes/atendimentoRoutes.js', { db: criarDb() });
  const rota = (metodo, p) => router.stack.find((l) => l.route && l.route.path === p && l.route.methods[metodo]);
  assert.ok(rota('put', '/ia-atendente').route.stack.length >= 2);
  assert.ok(rota('get', '/alerta-espera').route.stack.length >= 2);
  assert.strictEqual(rota('get', '/ia-status').route.stack.length, 1);
});

// ---- 2. IP do equipamento unico GLOBALMENTE ----
function rotasMikrotik(handler) {
  const db = criarDb(handler);
  const router = carregar('src/routes/mikrotikRoutes.js', { db });
  const h = (metodo, p) => router.stack.find((l) => l.route && l.route.path === p && l.route.methods[metodo]).route.stack.slice(-1)[0].handle;
  return { db, post: h('post', '/'), put: h('put', '/:id'), vpn: h('get', '/vpn-disponiveis') };
}

test('POST /api/mikrotiks: IP ja usado por QUALQUER empresa (inclusive UniFi) => 409 generico, sem inserir', async () => {
  const { db, post } = rotasMikrotik(async (sql) => (/FROM mikrotiks WHERE ip = \?/.test(sql) ? [[{ id: 9 }]] : [[]]));
  const res = criarRes();
  await post(criarReq({ empresa_id: 7, body: { tipo: 'unifi', nome: 'U', ip: '203.0.113.50', controller_url: '203.0.113.50', api_user: 'a', api_pass: 'b' } }), res);
  assert.strictEqual(res.statusCode, 409);
  assert.doesNotMatch(res.body.message, /empresa/i);
  const sqlIp = db.calls.find((c) => /FROM mikrotiks WHERE ip = \?/.test(c.sql));
  assert.ok(sqlIp && !/empresa_id/.test(sqlIp.sql), 'a checagem do IP nao pode ser escopada por empresa');
  assert.ok(!db.calls.some((c) => /^INSERT INTO mikrotiks/.test(c.sql)));
});

test('PUT /api/mikrotiks/:id: trocar para IP de outro equipamento (qualquer empresa) => 409; manter o IP nao reavalia', async () => {
  const atual = { id: 4, empresa_id: 7, tipo: 'unifi', ip: '203.0.113.60', nome: 'U', controller_url: '203.0.113.60', api_user: 'a', api_pass: 'b' };
  const { put } = rotasMikrotik(async (sql) => {
    if (/FROM mikrotiks WHERE id = \? AND empresa_id = \?/.test(sql)) return [[atual]];
    if (/FROM mikrotiks WHERE ip = \? AND id <> \?/.test(sql)) return [[{ id: 99 }]];
    return [[]];
  });
  const res = criarRes();
  await put(criarReq({ empresa_id: 7, params: { id: '4' }, body: { nome: 'U', ip: '203.0.113.99', controller_url: '203.0.113.60', api_user: 'a', api_pass: 'b' } }), res);
  assert.strictEqual(res.statusCode, 409);

  const { db, put: put2 } = rotasMikrotik(async (sql) => (/FROM mikrotiks WHERE id = \? AND empresa_id = \?/.test(sql) ? [[atual]] : [[]]));
  const res2 = criarRes();
  await put2(criarReq({ empresa_id: 7, params: { id: '4' }, body: { nome: 'U2', ip: '203.0.113.60', controller_url: '203.0.113.60', api_user: 'a', api_pass: 'b' } }), res2);
  assert.notStrictEqual(res2.statusCode, 409);
  assert.ok(!db.calls.some((c) => /WHERE ip = \? AND id <> \?/.test(c.sql)));
});

// ---- 3. credenciais_padrao so com o usuario ----
test('GET /vpn-disponiveis: devolve so o usuario padrao, nunca ROUTER_ADMIN_PASSWORD', async () => {
  const antes = { u: process.env.ROUTER_ADMIN_USER, p: process.env.ROUTER_ADMIN_PASSWORD };
  process.env.ROUTER_ADMIN_USER = 'painel'; process.env.ROUTER_ADMIN_PASSWORD = 'segredo-do-env';
  try {
    const { vpn } = rotasMikrotik(async () => [[]]);
    const res = criarRes();
    await vpn(criarReq({ empresa_id: 7 }), res);
    const corpo = JSON.stringify(res.body);
    assert.ok(!corpo.includes('segredo-do-env'));
    if (res.body.credenciais_padrao) assert.deepStrictEqual(res.body.credenciais_padrao, { usuario: 'painel' });
  } finally {
    for (const [k, v] of [['ROUTER_ADMIN_USER', antes.u], ['ROUTER_ADMIN_PASSWORD', antes.p]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('GatewayWizard: nao preenche senha a partir de credenciais_padrao', () => {
  const src = lerSrc('../frontend/src/components/admin/GatewayWizard.jsx');
  assert.ok(!/credPadrao\.senha/.test(src));
});

// ---- 7. super admin x dono; grupos/branding exigem dono ----
test('grupos-permissao (escrita) e branding global exigem exigeDonoPlataforma', () => {
  const g = lerSrc('src/routes/grupoPermissaoRoutes.js');
  assert.match(g, /exigeDonoPlataforma/);
  assert.match(g, /\["GET", "HEAD", "OPTIONS"\]\.includes\(req\.method\)/);
  const b = lerSrc('src/routes/brandingRoutes.js');
  for (const l of b.split('\n').filter((x) => /^router\.(put|post|delete)\(/.test(x))) assert.match(l, /exigeDonoPlataforma/, l);
  assert.ok(!/^router\.get\("\/", .*exigeDono/m.test(b), 'GET publico continua publico');
});

function adminCtrl({ alvo, dono = false, totalEmpresa = 1 } = {}) {
  const db = criarDb(async (sql) => (/COUNT\(\*\) AS total/.test(sql) ? [[{ total: totalEmpresa }]] : /dono_plataforma/.test(sql) ? [[{ n: 1 }]] : /FROM admin_empresas WHERE admin_id/.test(sql) ? [[{ n: 0 }]] : [{ insertId: 5, affectedRows: 1 }]));
  const modelo = {
    findById: async () => alvo, findAll: async () => [], create: async () => 5, update: async () => ({ affectedRows: 1 }),
    updatePassword: async () => {}, updateRole: async () => {}, remove: async () => ({ affectedRows: 1 }),
  };
  const ctrl = carregar('src/controllers/adminController.js', {
    db,
    extras: {
      'src/models/Admin.js': modelo,
      'src/utils/assinatura.js': { checarLimiteSeguro: async () => ({ ok: true }) },
      'src/utils/perfis.js': { PERFIS: {}, perfilValido: () => true, atribuirPerfil: async () => {}, contarAdministradores: async () => 2, perfilDoAdmin: async () => 'padrao' },
      'src/utils/donoPlataforma.js': { ehDonoPlataforma: async () => dono, limparCacheDono() {} },
    },
  });
  return { ctrl, modelo };
}

test('adminController: super admin que NAO e dono nao edita/exclui outro super_admin (nem o dono); a propria conta pode', async () => {
  const alvo = { id: 2, email: 'dono@x.com', role: 'super_admin', empresa_id: 1 };
  const { ctrl } = adminCtrl({ alvo, dono: false });
  let res = criarRes();
  await ctrl.atualizarAdmin(criarReq({ user: { id: 9, role: 'super_admin' }, empresa_id: 1, params: { id: '2' }, body: { email: 'dono@x.com', senha: 'novasenha123' } }), res);
  assert.strictEqual(res.statusCode, 403);
  res = criarRes();
  await ctrl.deletarAdmin(criarReq({ user: { id: 9, role: 'super_admin' }, empresa_id: 1, params: { id: '2' } }), res);
  assert.strictEqual(res.statusCode, 403);
  res = criarRes();
  await ctrl.atualizarAdmin(criarReq({ user: { id: 2, role: 'super_admin' }, empresa_id: 1, params: { id: '2' }, body: { email: 'dono@x.com', senha: 'novasenha123' } }), res);
  assert.strictEqual(res.statusCode, 200);
  // dono pode
  const d = adminCtrl({ alvo, dono: true });
  res = criarRes();
  await d.ctrl.deletarAdmin(criarReq({ user: { id: 9, role: 'super_admin' }, empresa_id: 1, params: { id: '2' } }), res);
  assert.strictEqual(res.statusCode, 200);
});

test('adminController: owner da empresa continua gerindo usuarios da propria empresa', async () => {
  const alvo = { id: 3, email: 'op@x.com', role: 'operator', empresa_id: 5 };
  const { ctrl } = adminCtrl({ alvo });
  let res = criarRes();
  await ctrl.atualizarAdmin(criarReq({ user: { id: 1, role: 'owner' }, empresa_id: 5, params: { id: '3' }, body: { email: 'op@x.com', nome: 'Op' } }), res);
  assert.strictEqual(res.statusCode, 200);
  res = criarRes();
  await ctrl.deletarAdmin(criarReq({ user: { id: 1, role: 'owner' }, empresa_id: 5, params: { id: '3' } }), res);
  assert.strictEqual(res.statusCode, 200);
});

test('adminController: so o dono cria super_admin', async () => {
  const { ctrl } = adminCtrl({ alvo: null, dono: false, totalEmpresa: 3 });
  const res = criarRes();
  await ctrl.criarAdmin(criarReq({ user: { id: 9, role: 'super_admin' }, empresa_id: 1, body: { email: 's@x.com', senha: 'senhaforte1', role: 'super_admin' } }), res);
  assert.strictEqual(res.statusCode, 403);
});

// ---- 8. politica de senha ----
test('politica de senha: minimo 8 caracteres (helper, criarAdmin, atualizarAdmin, registro)', async () => {
  const { senhaValida, MSG_SENHA_CURTA } = require('../../src/utils/politicaSenha');
  assert.strictEqual(MSG_SENHA_CURTA, 'A senha deve ter pelo menos 8 caracteres');
  assert.ok(!senhaValida('1234567') && !senhaValida(12345678) && !senhaValida(null) && senhaValida('12345678'));

  const { ctrl } = adminCtrl({ alvo: { id: 3, email: 'a@x.com', role: 'operator', empresa_id: 5 }, totalEmpresa: 2 });
  let res = criarRes();
  await ctrl.criarAdmin(criarReq({ user: { id: 1, role: 'owner' }, empresa_id: 5, body: { email: 'a@x.com', senha: 'curta1' } }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'A senha deve ter pelo menos 8 caracteres');
  res = criarRes();
  await ctrl.atualizarAdmin(criarReq({ user: { id: 1, role: 'owner' }, empresa_id: 5, params: { id: '3' }, body: { email: 'a@x.com', senha: 'curta1' } }), res);
  assert.strictEqual(res.statusCode, 400);
  // atualizar sem senha continua valendo
  res = criarRes();
  await ctrl.atualizarAdmin(criarReq({ user: { id: 1, role: 'owner' }, empresa_id: 5, params: { id: '3' }, body: { email: 'a@x.com' } }), res);
  assert.strictEqual(res.statusCode, 200);

  const conn = { release() {}, execute: async () => [[]], beginTransaction: async () => {}, rollback: async () => {}, commit: async () => {} };
  const db = criarDb(); db.getConnection = async () => conn;
  const reg = carregar('src/controllers/registroController.js', { db });
  res = criarRes();
  await reg.registrarEmpresa(criarReq({ body: { nome: 'E', email: 'e@x.com', senha: 'curta1' } }), res);
  assert.strictEqual(res.statusCode, 400);
  assert.strictEqual(res.body.message, 'A senha deve ter pelo menos 8 caracteres');
});

// ---- 9. papel atual do banco no tenant ----
test('tenant: papel rebaixado no banco vale antes de o token vencer; sem papel conhecido mantem o do token', async () => {
  const { limparCacheSessaoAdmin } = require('../../src/utils/sessaoAdmin');
  limparCacheSessaoAdmin();
  const db = criarDb(async () => [[{ papel: 'operator' }]]);
  const tenant = carregar('src/middleware/tenant.js', { db });
  const sessao = require('../../src/utils/sessaoAdmin');
  sessao.limparCacheSessaoAdmin();
  const req = criarReq({ user: { id: 21, role: 'owner', empresa_id: 5 } });
  let next = false;
  await tenant(req, criarRes(), () => { next = true; });
  assert.ok(next);
  assert.strictEqual(req.user.role, 'operator');
  assert.strictEqual(db.calls.length, 1, 'uma consulta so (vinculo + papel)');

  const db2 = criarDb(async () => [[{ papel: 'super_admin' }]]); // nunca eleva a super_admin
  const tenant2 = carregar('src/middleware/tenant.js', { db: db2 });
  sessao.limparCacheSessaoAdmin();
  const req2 = criarReq({ user: { id: 22, role: 'manager', empresa_id: 5 } });
  await tenant2(req2, criarRes(), () => {});
  assert.strictEqual(req2.user.role, 'manager');
});

// ---- 8a leva: admin role, vincularAdmin, vpnIp, wireguard nome, portal upload ----
test('atualizarAdmin: role desconhecida = 400; promover a super_admin exige dono da plataforma', async () => {
  const src = lerSrc('src/controllers/adminController.js');
  assert.match(src, /hasOwnProperty\.call\(ROLE_RANK, role\)/);
  assert.match(src, /Apenas o dono da plataforma pode promover a super admin/);
  const emp = lerSrc('src/controllers/empresaController.js');
  assert.match(emp, /Role inválida/);
});

test('vpnIp: sub-rede lida do compose (WG_DEFAULT_ADDRESS) com fallback 10.8.0.0/24', () => {
  const { ipNaVpn, subredeVpn } = require('../../src/utils/vpnIp');
  assert.deepStrictEqual(subredeVpn(), { base: '10.8.0.0', prefixo: 24 });
  assert.strictEqual(ipNaVpn('10.9.0.5', { base: '10.9.0.0', prefixo: 24 }), true);
  assert.strictEqual(ipNaVpn('10.8.0.5', { base: '10.9.0.0', prefixo: 24 }), false);
});

test('wireguard: nome do peer so com letras, numeros, espaco, ponto, hifen e sublinhado', async () => {
  const { criarDb, criarReq, criarRes } = require('../helpers/mocks');
  const wg = carregar('src/controllers/wireguardController.js', { db: criarDb(async () => [[]]) });
  for (const ruim of ['a\n[Peer]', 'x]y', 'nome[1]', '', 'a'.repeat(61), 'a;b', 'a#b']) {
    const res = criarRes();
    await wg.createClient(criarReq({ empresa_id: 7, user: { role: 'owner' }, body: { name: ruim } }), res);
    assert.strictEqual(res.statusCode, 400, JSON.stringify(ruim));
    const res2 = criarRes();
    await wg.renameClient(criarReq({ empresa_id: 7, params: { id: 'x' }, body: { name: ruim } }), res2);
    assert.strictEqual(res2.statusCode, 400, JSON.stringify(ruim));
  }
});

test('portalRoutes: o portal e conferido ANTES do multer gravar o arquivo', () => {
  const src = lerSrc('src/routes/portalRoutes.js');
  assert.match(src, /router\.post\("\/:id\/logo", portalDaEmpresa, upload\.single/);
});

test('mikrotikRoutes: IP duplicado e INSERT sob a mesma trava por IP; controller_url na VPN conferido', () => {
  const src = lerSrc('src/routes/mikrotikRoutes.js');
  assert.match(src, /comTrava\(`ip:\$\{dados\.ip\}`/);
  assert.ok((src.match(/conferirHostControllerVpn\(req/g) || []).length >= 3);
});
