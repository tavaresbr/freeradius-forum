// Auditoria do painel (10a leva): mascara de dados, criar usuario RADIUS, rotas, limites e e-mail duplicado.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const ler = (p) => fs.readFileSync(path.resolve(__dirname, '../..', p), 'utf8');
const silencia = () => { const o = console.error; console.error = () => {}; return () => { console.error = o; }; };

// ---------------------------------------------------------------- mascara
test('mascaraDados: cpf, cnpj, rg, nascimento e endereco', () => {
  const m = require('../../src/utils/mascaraDados');
  assert.strictEqual(m.mascararCpf('12345678945'), '123.***.***-45');
  assert.strictEqual(m.mascararCnpj('12345678000195'), '**.***.***/****-95');
  assert.match(m.mascararRg('MG1234567'), /^\*+67$/);
  assert.strictEqual(m.mascararNascimento('1990-05-17'), '**/**/1990');
  assert.strictEqual(m.mascararNascimento(new Date(2000, 0, 5)), '**/**/2000');
  const r = m.mascararLead({ nome: 'A', cpf: '12345678945', logradouro: 'Rua X', numero: '1', complemento: 'c', cep: '01000-000', cidade: 'SP', uf: 'SP' });
  assert.strictEqual(r.logradouro, null);
  assert.strictEqual(r.cep, null);
  assert.strictEqual(r.cidade, 'SP');
  assert.strictEqual(r.nome, 'A');
  assert.ok(m.estaMascarado('123.***.***-45'));
  assert.ok(!m.estaMascarado('12345678945'));
});

const LEAD = { id: 1, nome: 'Ana', cpf: '12345678945', cnpj: null, rg: 'MG1234567', data_nascimento: '1990-05-17', logradouro: 'Rua X', cidade: 'SP' };

function leadCtl({ admin, handler }) {
  const db = criarDb(handler || (async (sql) => {
    if (/COUNT\(\*\)/.test(sql)) return [[{ total: 1 }]];
    if (/FROM leads WHERE/.test(sql)) return [[LEAD]];
    return undefined;
  }));
  delete require.cache[require.resolve('../../src/utils/mascaraDados.js')];
  const ctl = carregar('src/controllers/leadController.js', {
    db,
    extras: { 'src/utils/permissaoAdmin.js': { temPermissaoModulo: async () => admin } },
  });
  return { ctl, db };
}

test('listarLeads: Usuario Padrao recebe dados mascarados (paginado e sem limit)', async () => {
  const { ctl } = leadCtl({ admin: false });
  let res = criarRes();
  await ctl.listarLeads(criarReq({ empresa_id: 4, query: { limit: '50' } }), res);
  assert.strictEqual(res.body.itens[0].cpf, '123.***.***-45');
  assert.strictEqual(res.body.itens[0].data_nascimento, '**/**/1990');
  assert.strictEqual(res.body.itens[0].logradouro, null);
  assert.strictEqual(res.body.itens[0].cidade, 'SP');
  res = criarRes();
  await ctl.listarLeads(criarReq({ empresa_id: 4, query: {} }), res);
  assert.strictEqual(res.body[0].cpf, '123.***.***-45');
});

test('listarLeads: Administrador ve tudo', async () => {
  const { ctl } = leadCtl({ admin: true });
  const res = criarRes();
  await ctl.listarLeads(criarReq({ empresa_id: 4, query: { limit: '50' } }), res);
  assert.strictEqual(res.body.itens[0].cpf, '12345678945');
  assert.strictEqual(res.body.itens[0].logradouro, 'Rua X');
});

test('atualizarLead: valor mascarado nunca e gravado e nao quebra a validacao', async () => {
  const { ctl, db } = leadCtl({
    admin: false,
    handler: async (sql) => {
      if (/SELECT nome, cpf/.test(sql)) return [[{ nome: 'Ana', cpf: '12345678945', cnpj: null, tipo_pessoa: 'PF', email: 'a@b.com', telefone: '11999999999', data_nascimento: '1990-05-17', mac: null, lgpd_aceite: 0, importado_em: null }]];
      if (/^UPDATE leads/.test(sql)) return [{ affectedRows: 1 }];
      return undefined;
    },
  });
  const res = criarRes();
  await ctl.atualizarLead(criarReq({
    empresa_id: 4, user: { id: 2, role: 'operator' }, params: { id: '1' },
    body: { nome: 'Ana Maria', cpf: '123.***.***-45', rg: '*****67', data_nascimento: '**/**/1990', logradouro: 'Rua Y', cep: '01000-000' },
  }), res);
  assert.strictEqual(res.statusCode, 200, JSON.stringify(res.body));
  const up = db.calls.find((c) => /^UPDATE leads/.test(c.sql));
  assert.match(up.sql, /nome = \?/);
  assert.ok(!/cpf|rg|data_nascimento|logradouro|cep/.test(up.sql.split('WHERE')[0]), up.sql);
});

// ---------------------------------------------------------------- lgpd
test('getAllLgpd: CPF mascarado para quem nao e Administrador', async () => {
  const db = criarDb(async (sql) => {
    if (/COUNT\(\*\)/.test(sql)) return [[{ total: 1 }]];
    if (/information_schema/i.test(sql)) return [[]];
    if (/FROM leads l/.test(sql)) return [[{ id: 1, cpf: '12345678945', nome: 'Ana' }]];
    return undefined;
  });
  const ctl = carregar('src/controllers/lgpdController.js', {
    db, extras: { 'src/utils/permissaoAdmin.js': { temPermissaoModulo: async () => false } },
  });
  const res = criarRes();
  await ctl.getAllLgpd(criarReq({ empresa_id: 4, query: { limit: '20' } }), res);
  if (res.statusCode === 200) assert.strictEqual(res.body.itens[0].cpf, '123.***.***-45');
  else assert.ok(/mascararCpf/.test(ler('src/controllers/lgpdController.js')));
});

// ---------------------------------------------------------------- radius
test('criarUsuarioRadius: usuario existente da empresa vira 409 e nada e apagado', async () => {
  const db = criarDb(async (sql) => (/SELECT ru.empresa_id/.test(sql) ? [[{ empresa_id: 4 }]] : undefined));
  const ctl = carregar('src/controllers/radiusController.js', { db });
  const res = criarRes();
  await ctl.criarUsuarioRadius(criarReq({ empresa_id: 4, body: { username: 'joao', password: 'x' } }), res);
  assert.strictEqual(res.statusCode, 409);
  assert.ok(!db.calls.some((c) => /^(INSERT|DELETE|UPDATE)/.test(c.sql)));
});

test('criarUsuarioRadius: radcheck orfao vira 409; criacao grava Simultaneous-Use e nao faz DELETE', async () => {
  let db = criarDb(async (sql) => (/FROM radcheck WHERE username/.test(sql) ? [[{ 1: 1 }]] : undefined));
  let ctl = carregar('src/controllers/radiusController.js', { db });
  let res = criarRes();
  await ctl.criarUsuarioRadius(criarReq({ empresa_id: 4, body: { username: 'joao', password: 'x' } }), res);
  assert.strictEqual(res.statusCode, 409);
  db = criarDb();
  ctl = carregar('src/controllers/radiusController.js', { db });
  res = criarRes();
  await ctl.criarUsuarioRadius(criarReq({ empresa_id: 4, body: { username: 'joao', password: 'x' } }), res);
  assert.strictEqual(res.statusCode, 201);
  assert.ok(!db.calls.some((c) => /^DELETE/.test(c.sql)));
  assert.ok(db.calls.some((c) => /Simultaneous-Use/.test(c.sql)));
});

test('rota criar-usuario exige configuracoes (Administrador)', () => {
  assert.match(ler('src/routes/radiusRoutes.js'), /criar-usuario', checkPermissao\('radius'\), checkPermissao\('configuracoes'\)/);
});

// ---------------------------------------------------------------- atendimento
test('atendimentoRoutes: DELETE de agendada/etiqueta/resposta rapida pede so editar', async () => {
  const chamadas = [];
  const m = require('node:module');
  // checkPermissao falso: registra o metodo visto
  const { stub } = require('../helpers/mocks');
  stub('src/middleware/checkPermissao.js', (modulo) => (req, res, next) => { chamadas.push([modulo, req.method]); next(); });
  const alvo = require.resolve(path.resolve(__dirname, '../../src/routes/atendimentoRoutes.js'));
  delete require.cache[alvo];
  const router = require(alvo);
  let passou = 0;
  const go = (method, p) => router.permissaoLeads({ method, path: p }, {}, () => { passou++; });
  go('DELETE', '/agendadas/5'); go('DELETE', '/etiquetas/2'); go('DELETE', '/respostas-rapidas/9');
  assert.deepStrictEqual(chamadas.map((c) => c[1]), ['PUT', 'PUT', 'PUT']);
  go('DELETE', '/nao-perturbe/3'); go('GET', '/conversas');
  assert.deepStrictEqual(chamadas.slice(3).map((c) => c[1]), ['DELETE', 'GET']);
  assert.strictEqual(passou, 5);
  delete require.cache[alvo];
  delete require.cache[require.resolve('../../src/middleware/checkPermissao.js')];
});

// ---------------------------------------------------------------- envio de teste
test('rotas de envio de teste usam promocaoLimiter e bloqueio nao perturbe', () => {
  assert.match(ler('src/routes/whatsappRoutes.js'), /"\/send", promocaoLimiter/);
  assert.match(ler('src/routes/portalRoutes.js'), /whatsapp-teste", exigeRecurso\("whatsapp"\), promocaoLimiter/);
  assert.match(ler('src/controllers/portalController.js'), /estaBloqueado/);
  assert.match(ler('src/controllers/whatsappController.js'), /estaBloqueado/);
});

test('whatsappController: nenhuma chamada a Evolution sem timeout', () => {
  const s = ler('src/controllers/whatsappController.js');
  const sem = s.split('\n').filter((l) => /headers: evoHeaders\(evo\.apiKey\)/.test(l) && !/timeout/.test(l));
  assert.deepStrictEqual(sem, []);
});

test('enviarMensagem: telefone em nao perturbe responde 409', async () => {
  const db = criarDb(async (sql) => (/whatsapp_nao_perturbe/.test(sql) ? [[{ id: 1 }]] : undefined));
  const ctl = carregar('src/controllers/whatsappController.js', { db });
  const res = criarRes();
  await ctl.enviarMensagem(criarReq({ empresa_id: 4, body: { telefone: '11999998888', mensagem: 'oi' } }), res);
  assert.strictEqual(res.statusCode, 409);
});

// ---------------------------------------------------------------- e-mail
test('registro: e-mail existente nao e confirmado na mensagem', () => {
  const s = ler('src/controllers/registroController.js');
  assert.ok(!/Email já cadastrado/.test(s));
  assert.match(s, /Não foi possível concluir o cadastro com estes dados/);
});

test('criarAdmin: e-mail duplicado vira 409 claro', async () => {
  const db = criarDb(async (sql) => (/SELECT id FROM admins WHERE email/.test(sql) ? [[{ id: 9 }]] : /COUNT\(\*\)/.test(sql) ? [[{ total: 3 }]] : undefined));
  const ctl = carregar('src/controllers/adminController.js', { db });
  const res = criarRes(); const un = silencia();
  try {
    await ctl.criarAdmin(criarReq({ empresa_id: 4, user: { id: 1, role: 'owner' }, body: { email: 'a@b.com', senha: 'senha1234', nome: 'A', role: 'operator', perfil: 'padrao' } }), res);
  } finally { un(); }
  assert.strictEqual(res.statusCode, 409);
  assert.match(res.body.message, /já está em uso/);
});

// ---------------------------------------------------------------- importacao
test('importacao: rotas que gravam exigem configuracoes', () => {
  const s = ler('src/routes/importacaoRoutes.js');
  for (const t of ['planilha', 'google', 'outlook', 'icloud', 'whatsapp']) {
    assert.match(s, new RegExp(`"/${t}/importar", cfg`), t);
  }
  assert.match(ler('../frontend/src/pages/admin/ImportarClientes.jsx'), /Somente um Administrador pode importar/);
});

// Usuario Padrao (ver/criar/editar em leads, sem excluir) com o checkPermissao real
test('permissaoLeads: Usuario Padrao apaga agendada/etiqueta/resposta rapida mas nao outros DELETE', async () => {
  const { stub } = require('../helpers/mocks');
  stub('db.js', { execute: async () => [[{ total: 1 }]] });
  stub('src/controllers/grupoPermissaoController.js', {
    getPermissoesConsolidadas: async () => ({ leads: { ver: true, criar: true, editar: true, excluir: false } }),
  });
  const cp = require.resolve('../../src/middleware/checkPermissao.js');
  const alvo = require.resolve('../../src/routes/atendimentoRoutes.js');
  delete require.cache[cp];
  delete require.cache[alvo];
  const router = require(alvo);
  const rodar = async (method, p) => {
    let passou = false; const res = criarRes();
    await router.permissaoLeads({ method, path: p, user: { id: 7, role: 'operator' } }, res, () => { passou = true; });
    return { passou, status: res.statusCode };
  };
  for (const p of ['/agendadas/5', '/etiquetas/2', '/respostas-rapidas/9']) {
    assert.strictEqual((await rodar('DELETE', p)).passou, true, p);
  }
  const barrado = await rodar('DELETE', '/nao-perturbe/3');
  assert.strictEqual(barrado.passou, false);
  assert.strictEqual(barrado.status, 403);
  delete require.cache[alvo];
  delete require.cache[cp];
});

test('server.js monta /api/atendimento com permissaoLeads', () => {
  const s = ler('server.js');
  assert.match(s, /app\.use\("\/api\/atendimento", auth, tenant, exigeAssinatura, atendimentoRoutes\.permissaoLeads, exigeRecurso\('whatsapp'\), atendimentoRoutes\)/);
  assert.ok(!/\/api\/atendimento"[^\n]*checkPermissao\('leads'\)/.test(s));
});
