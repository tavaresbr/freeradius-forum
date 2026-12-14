// Limite de peers VPN por empresa: equipamentos do plano + 2; plano ilimitado = 50; dono da plataforma sem limite.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { criarDb, carregar, criarRes, criarReq } = require('../helpers/mocks');

const fs = require('node:fs');
const lerOriginal = fs.readFileSync;
fs.readFileSync = (p, ...a) => (/docker-compose\.yml$/.test(String(p)) ? 'WG_PORT=51820\nWG_HOST=1.2.3.4\nPORT=51821\n' : lerOriginal.call(fs, p, ...a));
const AXIOS = path.relative(path.resolve(__dirname, '../..'), require.resolve('axios'));

function setup({ usados, maxEquip, statusErro, dono = false }) {
  const wg = [];
  const axios = async ({ method, url, data }) => {
    if (method === 'POST' && url.endsWith('/api/wireguard/client')) { wg.push({ id: 'id' + (wg.length + 1), name: data.name }); return { data: {} }; }
    if (method === 'GET' && url.endsWith('/api/wireguard/client')) return { data: wg.slice() };
    return { data: {} };
  };
  axios.post = async () => ({ headers: { 'set-cookie': ['c=1; Path=/'] } });
  const db = criarDb((sql) => {
    if (/COUNT\(\*\) AS n FROM empresa_vpn_peers/.test(sql)) return [[{ n: usados }]];
  });
  const mod = carregar('src/controllers/wireguardController.js', {
    db,
    extras: {
      [AXIOS]: axios,
      'src/utils/schemaCache.js': { temColuna: async () => true, limparCache() {} },
      'src/utils/assinatura.js': { obterStatus: async () => { if (statusErro) throw statusErro; return { max_equipamentos: maxEquip }; }, tabelaInexistente: (e) => e && e.code === 'ER_NO_SUCH_TABLE' },
      'src/utils/donoPlataforma.js': { ehDonoPlataforma: async () => dono, limparCacheDono() {} },
    },
  });
  return { mod, db };
}
const criar = async (cfg, user) => {
  const { mod, db } = setup(cfg);
  const res = criarRes();
  await mod.createClient(criarReq({ empresa_id: 7, user, body: { name: 'RB-01' } }), res);
  return { res, db };
};
const inseriu = (db) => db.calls.some((c) => /INSERT INTO empresa_vpn_peers/.test(c.sql));

test('peers: ate equipamentos + 2 passa; no limite recusa com 403 sem criar nada', async () => {
  let r = await criar({ usados: 4, maxEquip: 3 }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 200);
  r = await criar({ usados: 5, maxEquip: 3 }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 403);
  assert.match(r.res.body.message, /Limite de peers/);
  assert.strictEqual(inseriu(r.db), false);
});

test('peers: plano ilimitado tem teto fixo de 50', async () => {
  let r = await criar({ usados: 49, maxEquip: null }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 200);
  r = await criar({ usados: 50, maxEquip: null }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 403);
});

test('peers: dono da plataforma (super_admin) nao tem limite; super_admin comum tem', async () => {
  let r = await criar({ usados: 500, maxEquip: 1, dono: true }, { id: 1, role: 'super_admin' });
  assert.strictEqual(r.res.statusCode, 200);
  r = await criar({ usados: 500, maxEquip: 1, dono: false }, { id: 2, role: 'super_admin' });
  assert.strictEqual(r.res.statusCode, 403);
});

test('peers: erro de banco ao ler o plano falha fechado (503); tabela ausente usa o teto de 50', async () => {
  let r = await criar({ usados: 0, maxEquip: 1, statusErro: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }) }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 503);
  assert.strictEqual(inseriu(r.db), false);
  r = await criar({ usados: 0, maxEquip: 1, statusErro: Object.assign(new Error('x'), { code: 'ER_NO_SUCH_TABLE' }) }, { id: 1, role: 'owner' });
  assert.strictEqual(r.res.statusCode, 200);
});
