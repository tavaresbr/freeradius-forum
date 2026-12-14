// salvarContextoPortal: contexto recente (30 min) nao e sobrescrito por outro com destino de login diferente.
const test = require('node:test');
const assert = require('node:assert');
const { criarDb, carregar } = require('../helpers/mocks');

const silencia = () => { const l = console.log, w = console.warn, e = console.error; console.log = console.warn = console.error = () => {}; return () => { console.log = l; console.warn = w; console.error = e; }; };
const MAC = 'AA:BB:CC:DD:EE:01';
const omada = (target) => ({ vendor: 'omada', mac: MAC, ip: '192.168.0.50', raw: { target, serverPort: '8088' } });

function montar({ atual = null, gw = { ip: '10.8.0.5', vpn_ip: null, controller_url: 'https://192.168.0.10:8043' } } = {}) {
  const db = criarDb(async (sql) => {
    if (/SELECT contexto FROM portal_contexts WHERE mikrotik_id = \? AND mac = \?/.test(sql)) return [atual ? [{ contexto: JSON.stringify(atual) }] : []];
    if (/FROM mikrotiks WHERE id = \?/.test(sql)) return [[gw]];
    return undefined;
  });
  const m = carregar('src/gateways/gatewayLiberacao.js', { db, extras: { 'src/gateways/index.js': { getDriver: () => ({}) } } });
  const gravou = () => db.calls.some((c) => /INSERT INTO portal_contexts/.test(c.sql));
  return { m, db, gravou };
}
const salvar = async (m, ctx) => { const un = silencia(); try { await m.salvarContextoPortal(ctx, { mikrotikId: 3, empresaId: 5 }); } finally { un(); } };

test('contexto recente com outro target (IP privado qualquer da rede) NAO e sobrescrito', async () => {
  const { m, gravou, db } = montar({ atual: omada('192.168.0.10') });
  await salvar(m, omada('192.168.0.66'));
  assert.ok(!gravou(), 'o primeiro destino vale por 30 minutos');
  const q = db.calls.find((c) => /SELECT contexto FROM portal_contexts/.test(c.sql));
  assert.match(q.sql, /INTERVAL 30 MINUTE/);
  assert.deepStrictEqual(q.params, [3, 'aa:bb:cc:dd:ee:01']);
});

test('mesmo target (ou contexto novo sem contexto recente) atualiza normalmente', async () => {
  let t = montar({ atual: omada('192.168.0.10') });
  await salvar(t.m, omada('192.168.0.10'));
  assert.ok(t.gravou());
  t = montar({ atual: null });
  await salvar(t.m, omada('192.168.0.66'));
  assert.ok(t.gravou(), 'sem contexto recente nao ha o que proteger');
  t = montar({ atual: { vendor: 'omada', mac: MAC, raw: {} } });
  await salvar(t.m, omada('192.168.0.66'));
  assert.ok(t.gravou(), 'contexto anterior sem destino e completado');
});

test('target que bate com ip, vpn_ip ou controller_url do equipamento sempre e aceito', async () => {
  for (const gw of [{ ip: '192.168.0.99', vpn_ip: null, controller_url: null }, { ip: null, vpn_ip: '192.168.0.99', controller_url: null }, { ip: null, vpn_ip: null, controller_url: 'https://192.168.0.99:8043' }]) {
    const t = montar({ atual: omada('192.168.0.10'), gw });
    await salvar(t.m, omada('192.168.0.99'));
    assert.ok(t.gravou(), JSON.stringify(gw));
  }
});

test('grandstream: o host do login_url tambem e travado', async () => {
  const gs = (u) => ({ vendor: 'grandstream', mac: MAC, raw: { login_url: u } });
  let t = montar({ atual: gs('http://192.168.0.10/login') });
  await salvar(t.m, gs('http://192.168.0.66/login'));
  assert.ok(!t.gravou());
  t = montar({ atual: gs('http://192.168.0.10/login?x=1') });
  await salvar(t.m, gs('http://192.168.0.10/login?x=2'));
  assert.ok(t.gravou());
});
