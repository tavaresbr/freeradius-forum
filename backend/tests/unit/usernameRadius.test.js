// Username RADIUS separado por empresa (e<empresa>_<base>) com compatibilidade para nomes antigos.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar, criarReq, criarRes } = require('../helpers/mocks');

const CPF = '52998224725';
const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };

// donos: { username: empresa_id } em radius_users; senhas: { username: senha } no radcheck
function helper({ donos = {}, senhas = {} } = {}) {
  const db = criarDb(async (sql, p) => {
    if (/SELECT empresa_id FROM radius_users WHERE username = \?/.test(sql)) return [Object.prototype.hasOwnProperty.call(donos, p[0]) ? [{ empresa_id: donos[p[0]] }] : []];
    if (/FROM radcheck WHERE username = \?/.test(sql)) return [Object.prototype.hasOwnProperty.call(senhas, p[0]) ? [{ value: senhas[p[0]] }] : []];
    return undefined;
  });
  return { db, m: carregar('src/utils/usernameRadius.js', { db }) };
}

test('comPrefixo / temPrefixo / baseDe / nomesPossiveis', () => {
  const { m } = helper();
  assert.strictEqual(m.comPrefixo(5, CPF), `e5_${CPF}`);
  assert.strictEqual(m.comPrefixo(null, CPF), CPF);
  assert.strictEqual(m.comPrefixo('abc', CPF), CPF);
  assert.strictEqual(m.comPrefixo(5, ''), '');
  assert.strictEqual(m.temPrefixo(`e5_${CPF}`), true);
  assert.strictEqual(m.temPrefixo(CPF), false);
  assert.strictEqual(m.temPrefixo('voucher_abcd2345'), false);
  assert.strictEqual(m.baseDe(`e5_${CPF}`, 5), CPF);
  assert.strictEqual(m.baseDe(`e9_${CPF}`, 5), `e9_${CPF}`, 'prefixo de outra empresa nao e retirado');
  assert.strictEqual(m.baseDe(`e9_${CPF}`), CPF, 'sem empresa tira qualquer prefixo');
  assert.strictEqual(m.baseDe(CPF, 5), CPF);
  assert.deepStrictEqual(m.nomesPossiveis(5, 'AA:BB'), ['e5_AA:BB', 'AA:BB']);
  assert.deepStrictEqual(m.nomesPossiveis(null, 'AA:BB'), ['AA:BB']);
});

test('resolverUsername: acesso novo ganha o prefixo; nome antigo so vale para a empresa dona', async () => {
  assert.strictEqual(await helper().m.resolverUsername(5, CPF), `e5_${CPF}`, 'sem registro => prefixado');
  const { m } = helper({ donos: { [CPF]: 5 } });
  assert.strictEqual(await m.resolverUsername(5, CPF), CPF, 'empresa dona segue com o nome antigo');
  assert.strictEqual(await m.resolverUsername(9, CPF), `e9_${CPF}`, 'outra empresa NUNCA usa o nome antigo');
  assert.strictEqual(await helper({ donos: { [CPF]: null } }).m.resolverUsername(5, CPF), `e5_${CPF}`, 'linha antiga sem empresa nao da posse');
});

test('resolverUsername: base no formato reservado e<n>_ e recusada; sem empresa devolve a base; erro de banco propaga', async () => {
  const { m, db } = helper();
  await assert.rejects(() => m.resolverUsername(5, `e5_${CPF}`), (e) => e.code === 'BASE_RESERVADA');
  await assert.rejects(() => m.resolverUsername(5, `e9_${CPF}`), (e) => e.code === 'BASE_RESERVADA');
  assert.strictEqual(db.calls.length, 0);
  assert.strictEqual(await m.resolverUsername(null, CPF), CPF);
  assert.strictEqual(await m.resolverUsername(5, ''), '');
  const quebrado = carregar('src/utils/usernameRadius.js', { db: { execute: async () => { throw new Error('db fora'); }, query: async () => [[]] } });
  await assert.rejects(() => quebrado.resolverUsername(5, CPF), /db fora/);
});

test('acharAcessoPorLogin: cliente digita so o CPF e acha o acesso prefixado da empresa do equipamento', async () => {
  const { m } = helper({ senhas: { [`e5_${CPF}`]: 'senha5', [`e9_${CPF}`]: 'senha9' }, donos: { [`e5_${CPF}`]: 5, [`e9_${CPF}`]: 9 } });
  assert.deepStrictEqual(await m.acharAcessoPorLogin(5, ['529.982.247-25', CPF]), { username: `e5_${CPF}`, senha: 'senha5' });
  assert.deepStrictEqual(await m.acharAcessoPorLogin(9, [CPF]), { username: `e9_${CPF}`, senha: 'senha9' });
  assert.strictEqual(await m.acharAcessoPorLogin(7, [CPF]), null, 'empresa sem acesso nao enxerga o das outras');
});

test('acharAcessoPorLogin: nome antigo so para a dona; digitar o nome com prefixo de outra empresa nao entra', async () => {
  const { m } = helper({ senhas: { [CPF]: 'antiga', [`e9_${CPF}`]: 'senha9' }, donos: { [CPF]: 5, [`e9_${CPF}`]: 9 } });
  assert.deepStrictEqual(await m.acharAcessoPorLogin(5, [CPF]), { username: CPF, senha: 'antiga' });
  assert.strictEqual(await m.acharAcessoPorLogin(7, [CPF]), null, 'nome antigo de outra empresa');
  assert.strictEqual(await m.acharAcessoPorLogin(5, [`e9_${CPF}`]), null, 'prefixo de outra empresa');
  assert.deepStrictEqual(await m.acharAcessoPorLogin(9, [`e9_${CPF}`]), { username: `e9_${CPF}`, senha: 'senha9' }, 'colar o usuario do WhatsApp funciona');
});

// ---- isolamento de ponta a ponta: o mesmo CPF em duas empresas nao colide ----
function liberador(empresaDoPlano) {
  const db = criarDb(async (sql) => {
    if (/^SELECT \* FROM planos/.test(sql)) return [[{ id: 11, nome: 'Plano 1h', empresa_id: empresaDoPlano, velocidade_up: 1, velocidade_down: 2, duracao_minutos: 60, mikrotik_id: 3 }]];
    if (/FROM mikrotiks/.test(sql)) return [[{ end_hotspot: 'hs.local', ip: '10.0.0.1' }]];
    return undefined;
  });
  const mod = carregar('src/controllers/mikrotikAPIController.js', {
    db,
    extras: {
      'src/services/whatsappNotify.js': { notificarLiberacao: async () => {} },
      'src/utils/coa.js': { upgradeSessaoCoA: async () => ({ ok: true }) },
    },
  });
  return { db, mod };
}

test('liberarUsuario: mesmo CPF em duas empresas grava (e apaga) usernames diferentes', async () => {
  const usados = {};
  for (const emp of [5, 9]) {
    const { db, mod } = liberador(emp); const un = silencia();
    try { await mod.liberarUsuario({ mac: 'm', plano: 'Plano 1h', empresa_id: emp, cpf: CPF }); } finally { un(); }
    const escritas = db.calls.filter((c) => /^(DELETE FROM|INSERT INTO) (radcheck|radreply|radusergroup)/.test(c.sql));
    assert.ok(escritas.length >= 6);
    for (const c of escritas) assert.ok(!c.params.includes(CPF), `empresa ${emp}: nunca escreve no nome sem prefixo (${c.sql})`);
    usados[emp] = db.calls.find((c) => /INSERT INTO radcheck/.test(c.sql)).params[0];
  }
  assert.deepStrictEqual(usados, { 5: `e5_${CPF}`, 9: `e9_${CPF}` });
});

test('limpeza por MAC na expiracao: so apaga o acesso DESTA empresa', async () => {
  const MAC = 'AA:BB:CC:DD:EE:FF';
  const db = criarDb(async (sql, p) => {
    if (/SELECT DISTINCT rc.username FROM radcheck rc/.test(sql)) return [[{ username: `e5_${CPF}` }, { username: `e9_${CPF}` }, { username: CPF }, { username: `e5_${MAC}` }]];
    if (/SELECT empresa_id FROM radius_users WHERE username = \?/.test(sql)) return [p[0] === CPF ? [{ empresa_id: 9 }] : []];
    return undefined;
  });
  const mod = carregar('src/controllers/mikrotikAPIController.js', { db, extras: { 'src/services/whatsappNotify.js': { notificarLiberacao: async () => {} } } });
  const un = silencia();
  try { await mod.limparUsuarioRadius(MAC, 5); } finally { un(); }
  const busca = db.calls.find((c) => /SELECT DISTINCT rc.username/.test(c.sql));
  assert.deepStrictEqual(busca.params, [MAC, [`e5_${MAC}`, MAC]]);
  const apagados = db.calls.filter((c) => /^DELETE FROM radcheck/.test(c.sql)).map((c) => c.params[0]);
  assert.deepStrictEqual(apagados, [`e5_${CPF}`, `e5_${MAC}`], 'prefixo da empresa 9 e nome antigo da empresa 9 ficam');
});

test('criarUsuarioRadius (admin): recusa nome no formato reservado e<n>_...', async () => {
  const db = criarDb(async () => undefined);
  const ctrl = carregar('src/controllers/radiusController.js', { db });
  const res = criarRes(); const un = silencia();
  try { await ctrl.criarUsuarioRadius(criarReq({ body: { username: `e9_${CPF}`, password: 'segredo12' }, empresa_id: 5 }), res); } finally { un(); }
  assert.strictEqual(res.statusCode, 400);
  assert.ok(!db.calls.some((c) => /^(INSERT|DELETE)/.test(c.sql)), 'nada gravado');
});

test('voucher e login do portal usam o helper (regressao de import)', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const raiz = path.resolve(__dirname, '../../src');
  for (const f of ['controllers/voucherController.js', 'controllers/loginPortalController.js', 'controllers/lgpdController.js', 'controllers/leadController.js', 'controllers/pagamentoController.js', 'controllers/sessaoController.js']) {
    assert.match(fs.readFileSync(path.join(raiz, f), 'utf8'), /require\("\.\.\/utils\/usernameRadius"\)/, f);
  }
});
