// SGP: resposta limitada, DNS resolvido uma vez (sem rebinding), sem redirect, erros seguros.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const dns = require('dns');
const path = require('path');

const dbPath = require.resolve(path.join(__dirname, '../../db'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { query: async () => [[]], execute: async () => [[]] } };
const sgp = require('../../src/utils/sgpClient');

let modo = 'ok';
let hostVisto = null;
const servidor = http.createServer((req, res) => {
  hostVisto = req.headers.host;
  req.resume();
  req.on('end', () => {
    if (modo === 'grande') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.write('{"clientes":[{"nome":"');
      const pedaco = 'x'.repeat(1024 * 1024);
      let n = 0;
      const i = setInterval(() => {
        if (res.destroyed || n++ > 30) { clearInterval(i); res.end('"}]}'); return; }
        res.write(pedaco);
      }, 1);
      return;
    }
    if (modo === 'redirect') { res.writeHead(302, { location: 'http://127.0.0.1:1/x' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ clientes: [{ nome: 'A', cpf: '1' }] }));
  });
});
let porta;
test.before(() => new Promise((ok) => servidor.listen(0, '127.0.0.1', () => { porta = servidor.address().port; ok(); })));
test.after(() => new Promise((ok) => servidor.close(ok)));

const guard = { urlPermitida: sgp.urlPermitida, verificarDns: sgp.verificarDns };
test.after(() => { sgp.urlPermitida = guard.urlPermitida; sgp.verificarDns = guard.verificarDns; });
const cfg = (url) => ({ url, app: 'a', token: 't', endpoint: '/api/ura/clientes/' });

test('conecta no IP ja validado (nao resolve o nome de novo) e mantem o Host do nome', async () => {
  sgp.urlPermitida = () => true;
  // verificarDns devolve 127.0.0.1 para um nome que NAO existe no DNS: so funciona se a conexao usar o IP fixado
  sgp.verificarDns = async () => ({ address: '127.0.0.1', family: 4 });
  modo = 'ok';
  const r = await sgp.testar(cfg(`http://sgp-inexistente.invalid:${porta}`));
  assert.strictEqual(r.registros, 1);
  assert.strictEqual(hostVisto, `sgp-inexistente.invalid:${porta}`);
});

test('resposta acima do limite vira erro seguro (nao enche a memoria)', async () => {
  sgp.urlPermitida = () => true;
  sgp.verificarDns = async () => ({ address: '127.0.0.1', family: 4 });
  modo = 'grande';
  await assert.rejects(sgp.testar(cfg(`http://sgp.exemplo.invalid:${porta}`)), (e) => e instanceof sgp.SgpError && /grande demais/.test(e.message));
});

test('redirect nao e seguido', async () => {
  sgp.urlPermitida = () => true;
  sgp.verificarDns = async () => ({ address: '127.0.0.1', family: 4 });
  modo = 'redirect';
  await assert.rejects(sgp.testar(cfg(`http://sgp.exemplo.invalid:${porta}`)), /redirecionou/);
});

test('verificarDns real: resolve uma vez, devolve o IP e recusa se QUALQUER resposta for interna', async () => {
  const orig = dns.promises.lookup;
  try {
    dns.promises.lookup = async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }];
    assert.strictEqual(await guard.verificarDns('https://sgp.exemplo.com.br'), null);
    dns.promises.lookup = async () => [{ address: '203.0.113.9', family: 4 }];
    assert.deepStrictEqual(await guard.verificarDns('https://sgp.exemplo.com.br'), { address: '203.0.113.9', family: 4 });
    dns.promises.lookup = async () => { throw new Error('ENOTFOUND'); };
    assert.strictEqual(await guard.verificarDns('https://nao-existe.example'), null);
    assert.strictEqual(await guard.verificarDns('http://127.0.0.1'), null);
    assert.deepStrictEqual(await guard.verificarDns('http://203.0.113.9:8080'), { address: '203.0.113.9', family: 4 });
  } finally { dns.promises.lookup = orig; }
});

test('rebinding: o 2o lookup do nome (que apontaria para a rede interna) nunca e consultado na conexao', async () => {
  const orig = dns.promises.lookup;
  let chamadas = 0;
  dns.promises.lookup = async () => { chamadas++; return [{ address: '203.0.113.9', family: 4 }]; };
  try {
    const destino = await guard.verificarDns('http://sgp.exemplo.invalid');
    const ag = sgp.agentesFixos(destino);
    // o lookup do agente devolve sempre o IP validado, em ambas as formas de chamada do Node
    await new Promise((ok) => ag.httpAgent.options.lookup('qualquer.nome', {}, (e, a, f) => { assert.deepStrictEqual([a, f], ['203.0.113.9', 4]); ok(); }));
    await new Promise((ok) => ag.httpsAgent.options.lookup('qualquer.nome', { all: true }, (e, lista) => { assert.deepStrictEqual(lista, [{ address: '203.0.113.9', family: 4 }]); ok(); }));
    assert.strictEqual(chamadas, 1);
  } finally { dns.promises.lookup = orig; }
});

test('URL que resolve para endereco interno e recusada antes de qualquer conexao', async () => {
  sgp.urlPermitida = guard.urlPermitida;
  sgp.verificarDns = async () => null;
  await assert.rejects(sgp.testar(cfg('https://sgp.exemplo.com.br')), /endereço não permitido/);
});

test('buscarTodos: exatamente 50.000 clientes funciona (so falha se houver dado alem do teto)', async () => {
  sgp.urlPermitida = () => true;
  sgp.verificarDns = async () => ({ address: '127.0.0.1', family: 4 });
  const antes = servidor.listeners('request');
  servidor.removeAllListeners('request');
  servidor.on('request', (req, res) => {
    let corpo = '';
    req.on('data', (d) => { corpo += d; });
    req.on('end', () => {
      const { offset } = JSON.parse(corpo || '{}');
      const n = offset >= 50000 ? 0 : 100;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ clientes: Array.from({ length: n }, (_, i) => ({ nome: `n${offset + i}` })) }));
    });
  });
  try {
    const todos = await sgp.buscarTodos(cfg(`http://sgp.exemplo.invalid:${porta}`));
    assert.strictEqual(todos.length, 50000);
  } finally {
    servidor.removeAllListeners('request');
    for (const f of antes) servidor.on('request', f);
  }
});

test('buscarTodos: chegar ao teto de paginas com a ultima cheia e erro (nao trunca em silencio)', async () => {
  sgp.urlPermitida = () => true;
  sgp.verificarDns = async () => ({ address: '127.0.0.1', family: 4 });
  const antes = servidor.listeners('request');
  // servidor falso que sempre devolve 100 registros
  servidor.removeAllListeners('request');
  servidor.on('request', (req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ clientes: Array.from({ length: 100 }, (_, i) => ({ nome: `n${i}` })) })); }); });
  try {
    await assert.rejects(sgp.buscarTodos(cfg(`http://sgp.exemplo.invalid:${porta}`)), /mais de 50000 clientes/);
  } finally {
    servidor.removeAllListeners('request');
    for (const f of antes) servidor.on('request', f);
  }
});
