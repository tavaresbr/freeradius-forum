// Auditoria do painel (9a leva): exportacoes so para Administrador, auditoria de exports, plano pago no RADIUS,
// limites dos logs, IPv4 literal, admin em varias empresas, dominio da plataforma e recurso whatsapp na importacao.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const ler = (p) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');

// ---------------------------------------------------------------- 1. exportacoes so Administrador
test('server.js: token de download de leads exige configuracoes e as rotas de export tambem', () => {
  const s = ler('server.js');
  assert.match(s, /modulo === 'leads'[\s\S]{0,200}checkPermissao\('configuracoes'\)/);
  for (const rota of ['/api/leads/export', '/api/leads/export-contatos', '/api/lgpd/export', '/api/lgpd/export-contatos']) {
    const linha = s.split('\n').find((l) => l.includes(`app.get('${rota}'`));
    assert.ok(linha, rota);
    assert.match(linha, /verifyDownloadToken\('leads'\), checkPermissao\('configuracoes'\)/, rota);
  }
  assert.match(s, /app\.use\("\/api\/radius-logs\/export", auth, tenant, exigeAssinatura, checkPermissao\('configuracoes'\)\)/);
  // o guard do export vem ANTES do mount geral dos logs
  assert.ok(s.indexOf('"/api/radius-logs/export"') < s.indexOf('app.use("/api/radius-logs", auth'));
});

test('exports que ja eram de Administrador/modulo restrito continuam assim', () => {
  const a = ler('src/routes/atendimentoRoutes.js');
  assert.match(a, /router\.get\("\/nao-perturbe\/export", cfg,/);
  assert.match(a, /membros\/export", cfg,/);
  const s = ler('server.js');
  assert.match(s, /app\.use\("\/api\/compliance", auth, tenant, exigeAssinatura, checkPermissao\('compliance'\)/);
  assert.match(s, /app\.use\("\/api\/vouchers", auth, tenant, exigeAssinatura, checkPermissao\('portais'\)/);
});

test('frontend: botoes de exportar so para quem tem configuracoes e 403 tratado', () => {
  for (const f of ['Leads', 'LgpdCadastros', 'SessoesLog', 'ImportarClientes']) {
    const s = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/admin', `${f}.jsx`), 'utf8');
    assert.match(s, /hasPermission\("configuracoes", "ver"\)/, f);
    assert.match(s, /podeExportar/, f);
    assert.match(s, /Somente um Administrador/, f);
  }
});

// ---------------------------------------------------------------- 2. auditoria
test('auditoria: exports e importacao do WhatsApp entram em REGRAS', () => {
  const { classificar } = require('../../src/utils/auditoria');
  assert.strictEqual(classificar('GET', '/api/lgpd/export').acao, 'cliente.exportar');
  assert.strictEqual(classificar('GET', '/api/radius-logs/export').acao, 'log.exportar');
  assert.strictEqual(classificar('GET', '/api/compliance/export').acao, 'log.exportar');
  assert.strictEqual(classificar('GET', '/api/vouchers/export').acao, 'voucher.exportar');
  assert.strictEqual(classificar('GET', '/api/atendimento/grupos/123@g.us/membros/export').acao, 'grupo.exportar');
  assert.strictEqual(classificar('GET', '/api/atendimento/nao-perturbe/export').acao, 'nao_perturbe.exportar');
  assert.strictEqual(classificar('POST', '/api/clientes-import/whatsapp/importar').acao, 'cliente.importar_whatsapp');
});

// ---------------------------------------------------------------- 3. plano pago no RADIUS
function radiusCtl({ plano, admin, saldo }) {
  const db = criarDb(async (sql) => {
    if (/FROM radius_users WHERE username/.test(sql)) return [[{ id: 1 }]];
    if (/FROM planos WHERE id/.test(sql)) return [[plano]];
    return [[]];
  });
  const ctl = carregar('src/controllers/radiusController.js', {
    db,
    extras: {
      'src/utils/permissaoAdmin.js': { temPermissaoModulo: async () => admin },
      'src/utils/leadUtils.js': { verificarSaldoRadius: async () => saldo || { existe: false, temSaldo: false } },
    },
  });
  return { ctl, db };
}
const planoBase = { id: 9, nome: 'X', valor: 0, ativo: 1, velocidade_down: 10, velocidade_up: 5, duracao_minutos: 60, mikrotik_id: 1 };
const reqRadius = () => criarReq({ empresa_id: 4, user: { id: 2, role: 'operator' }, body: { username: 'u1', planoId: 9 } });

test('vincularPlano: plano pago so Administrador (403)', async () => {
  const { ctl, db } = radiusCtl({ plano: { ...planoBase, valor: 500 }, admin: false });
  const res = criarRes();
  await ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 403);
  assert.match(res.body.error, /Somente um Administrador pode vincular plano pago\./);
  assert.ok(!db.calls.some((c) => /INSERT INTO radcheck/.test(c.sql)));
});

test('vincularPlano: Administrador libera plano pago; Padrao libera plano gratis', async () => {
  let r = radiusCtl({ plano: { ...planoBase, valor: 500 }, admin: true });
  let res = criarRes();
  await r.ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 200);
  r = radiusCtl({ plano: planoBase, admin: false });
  res = criarRes();
  await r.ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 200);
});

test('vincularPlano: plano inativo recusado; reiniciar quem ja tem saldo so Administrador', async () => {
  let r = radiusCtl({ plano: { ...planoBase, ativo: 0 }, admin: true });
  let res = criarRes();
  await r.ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 400);
  r = radiusCtl({ plano: planoBase, admin: false, saldo: { existe: true, temSaldo: true } });
  res = criarRes();
  await r.ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 403);
  r = radiusCtl({ plano: planoBase, admin: true, saldo: { existe: true, temSaldo: true } });
  res = criarRes();
  await r.ctl.vincularPlano(reqRadius(), res);
  assert.strictEqual(res.statusCode, 200);
});

test('UsuariosRadius.jsx mostra a mensagem de erro do servidor', () => {
  const s = fs.readFileSync(path.resolve(__dirname, '../../../frontend/src/pages/admin/UsuariosRadius.jsx'), 'utf8');
  assert.match(s, /err\?\.response\?\.data\?\.error/);
});

// ---------------------------------------------------------------- 4. logs RADIUS
test('radius-logs: per_page maximo 200 e export com LIMIT 50000', async () => {
  const db = criarDb(async (sql) => (/COUNT\(\*\)/.test(sql) ? [[{ total: 0 }]] : [[]]));
  const ctl = carregar('src/controllers/radiusLogsController.js', { db, extras: { 'src/utils/apInfo.js': { parseCalledStationId: () => ({ apMac: null, ssid: null }) } } });
  const res = criarRes();
  await ctl.listarLogs(criarReq({ empresa_id: 7, query: { per_page: '9999' } }), res);
  assert.strictEqual(res.body.per_page, 200);
  await ctl.exportarCSV(criarReq({ empresa_id: 7, query: {} }), criarRes());
  const exp = db.calls.filter((c) => /FROM radacct ra/.test(c.sql) && !/COUNT/.test(c.sql)).pop();
  assert.match(exp.sql, /LIMIT 50000/);
});

// ---------------------------------------------------------------- 5. IPv4 literal
test('mikrotikRoutes: IPv6 (inclusive embutindo IPv4) recusado com "Informe um endereço IPv4."', () => {
  const s = ler('src/routes/mikrotikRoutes.js');
  assert.match(s, /Informe um endereço IPv4\./);
  assert.match(s, /!net\.isIPv4\(ip\.trim\(\)\)/);
  // a mesma regra, executada: IPv6 nao e' IPv4 literal; os casos disfarcados normalizam para IPv4 que a VPN confere
  const net = require('net');
  const { normalizar } = require('../../src/utils/destinoGateway');
  for (const v6 of ['::ffff:10.8.0.5', '::ffff:a08:5', '64:ff9b::a08:5', '::10.8.0.5', '[::ffff:10.8.0.5]']) {
    assert.strictEqual(net.isIPv4(v6), false, v6);
  }
  assert.strictEqual(normalizar('::ffff:10.8.0.5'), '10.8.0.5');
  assert.strictEqual(normalizar('64:ff9b::a08:5'), '10.8.0.5');
  assert.strictEqual(normalizar('::ffff:a08:5'), '10.8.0.5');
});

test('conferirHostControllerVpn normaliza IPv6 embutido antes da checagem da VPN', () => {
  const s = ler('src/routes/mikrotikRoutes.js');
  assert.match(s, /net\.isIPv6\(host\)[\s\S]{0,200}normalizarIp\(host\)[\s\S]{0,100}conferirIpDaVpn\(req, v4\)/);
  assert.match(s, /dns\.promises\.lookup\(host, \{ all: true \}\)/);
});

// ---------------------------------------------------------------- 6. admin em varias empresas
function adminCtl({ alvo, outras, dono = false, perfil = 'padrao' }) {
  const updates = [];
  const db = criarDb(async (sql) => {
    if (/FROM admin_empresas WHERE admin_id/.test(sql)) return [[{ n: outras }]];
    return [[]];
  });
  const Admin = {
    findById: async () => alvo,
    update: async (...a) => { updates.push(['update', ...a]); return { affectedRows: 1 }; },
    updatePassword: async (...a) => { updates.push(['senha', ...a]); return { affectedRows: 1 }; },
    updateRole: async () => {}, remove: async (...a) => { updates.push(['remove', ...a]); return { affectedRows: 1 }; },
  };
  const ctl = carregar('src/controllers/adminController.js', {
    db,
    extras: {
      'src/models/Admin.js': Admin,
      'src/utils/donoPlataforma.js': { ehDonoPlataforma: async () => dono },
      'src/utils/perfis.js': {
        PERFIS: { administrador: { chave: 'administrador', rotulo: 'A' }, padrao: { chave: 'padrao', rotulo: 'P' } },
        perfilValido: () => true, atribuirPerfil: async () => {}, contarAdministradores: async () => 2, perfilDoAdmin: async () => perfil,
      },
    },
  });
  return { ctl, updates };
}
const alvo = { id: 50, email: 'a@x.com', nome: 'A', role: 'operator', empresa_id: 3 };
const reqAdm = (over = {}) => criarReq({ empresa_id: 3, user: { id: 1, role: 'owner' }, params: { id: '50' }, body: { email: 'a@x.com' }, ...over });

test('atualizarAdmin: trocar e-mail/senha/perfil de quem atua em outra empresa = 403', async () => {
  for (const body of [{ email: 'novo@x.com' }, { email: 'a@x.com', senha: 'senhaforte1' }, { email: 'a@x.com', perfil: 'administrador' }]) {
    const { ctl, updates } = adminCtl({ alvo, outras: 1 });
    const res = criarRes();
    await ctl.atualizarAdmin(reqAdm({ body }), res);
    assert.strictEqual(res.statusCode, 403, JSON.stringify(body));
    assert.match(res.body.message, /também atua em outra empresa/);
    assert.strictEqual(updates.length, 0);
  }
});

test('atualizarAdmin: so o nome muda sem bloqueio; sem outra empresa e dono da plataforma passam', async () => {
  let r = adminCtl({ alvo, outras: 1 });
  let res = criarRes();
  await r.ctl.atualizarAdmin(reqAdm({ body: { email: 'a@x.com', nome: 'Novo' } }), res);
  assert.strictEqual(res.statusCode, 200);
  r = adminCtl({ alvo, outras: 0 });
  res = criarRes();
  await r.ctl.atualizarAdmin(reqAdm({ body: { email: 'novo@x.com' } }), res);
  assert.strictEqual(res.statusCode, 200);
  r = adminCtl({ alvo, outras: 2, dono: true });
  res = criarRes();
  await r.ctl.atualizarAdmin(reqAdm({ user: { id: 1, role: 'super_admin' }, body: { email: 'novo@x.com' } }), res);
  assert.strictEqual(res.statusCode, 200);
});

test('deletarAdmin: quem atua em outra empresa nao e excluido; dono pode', async () => {
  let r = adminCtl({ alvo, outras: 1 });
  let res = criarRes();
  await r.ctl.deletarAdmin(reqAdm(), res);
  assert.strictEqual(res.statusCode, 403);
  assert.strictEqual(r.updates.length, 0);
  r = adminCtl({ alvo, outras: 1, dono: true });
  res = criarRes();
  await r.ctl.deletarAdmin(reqAdm({ user: { id: 1, role: 'super_admin' } }), res);
  assert.strictEqual(res.statusCode, 200);
  assert.ok(r.updates.some((u) => u[0] === 'remove'));
});

// ---------------------------------------------------------------- 7. dominio da plataforma
test('mikrotikRoutes: dominio do walled garden/URLs prefere SYSTEM_DOMAIN, nunca o Host cru', () => {
  const s = ler('src/routes/mikrotikRoutes.js');
  assert.ok(!/req\.headers\.host\?\.replace/.test(s));
  assert.match(s, /process\.env\.SYSTEM_DOMAIN \|\| req\.headers\?\.host/);
  assert.strictEqual((s.match(/dominioDaPlataforma\(req\)/g) || []).length, 4);
});

// ---------------------------------------------------------------- 8. importacao WhatsApp
test('importacao do WhatsApp exige o recurso whatsapp', () => {
  const s = ler('src/routes/importacaoRoutes.js');
  assert.match(s, /router\.post\("\/whatsapp\/importar", cfg, exigeRecurso\("whatsapp"\)/);
});
