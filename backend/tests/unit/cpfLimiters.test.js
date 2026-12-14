const test = require('node:test');
const assert = require('node:assert');
const express = require('express');
const http = require('node:http');
const { cpfLookupLimiters } = require('../../src/middleware/rateLimiters');

function subir() {
  const app = express();
  app.use(express.json());
  app.post('/consulta', ...cpfLookupLimiters, (req, res) => res.json({ ok: true }));
  return new Promise((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
}
function post(srv, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: srv.address().port, path: '/consulta', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      let buf = ''; res.on('data', (c) => (buf += c)); res.on('end', () => resolve({ status: res.statusCode, corpo: JSON.parse(buf) }));
    });
    req.on('error', reject); req.end(data);
  });
}

test('limitadores: por CPF (10/h), mesmo mudando MAC; outro CPF segue liberado', async () => {
  const srv = await subir();
  try {
    const cpfAlvo = '529.982.247-25';
    for (let i = 0; i < 10; i++) {
      const r = await post(srv, { cpf: cpfAlvo, mac: `aa:bb:cc:dd:ee:${String(i).padStart(2, '0')}` });
      assert.strictEqual(r.status, 200, `tentativa ${i + 1}`);
    }
    const bloqueada = await post(srv, { cpf: cpfAlvo, mac: '11:22:33:44:55:66' });
    assert.strictEqual(bloqueada.status, 429);
    assert.match(bloqueada.corpo.error, /Muitas tentativas/);
    // O mesmo CPF com ou sem mascara conta na mesma chave
    assert.strictEqual((await post(srv, { cpf: '52998224725', mac: '99:99:99:99:99:99' })).status, 429);
    // Outro CPF (outro aparelho) nao e' afetado pelo bloqueio do primeiro
    assert.strictEqual((await post(srv, { cpf: '111.444.777-35', mac: '77:77:77:77:77:77' })).status, 200);
  } finally { srv.close(); }
});

test('limitadores: buscas que ACHARAM nao consomem a cota por CPF/dispositivo; palpites errados sim', async () => {
  const express2 = require('express');
  const app = express2();
  app.use(express2.json());
  app.post('/consulta', ...cpfLookupLimiters, (req, res) => {
    if (req.body.acerta) res.locals.consultaEncontrada = true;
    res.json({ encontrado: !!req.body.acerta });
  });
  const srv = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const cpf = '390.533.447-05';
    // 25 consultas bem-sucedidas (titular consultando e confirmando varias vezes) nao travam
    for (let i = 0; i < 25; i++) assert.strictEqual((await post(srv, { cpf, mac: 'aa:aa:aa:aa:aa:01', acerta: true })).status, 200, `acerto ${i + 1}`);
    // 10 palpites errados consomem a cota e o 11o e barrado — inclusive para quem acertaria
    for (let i = 0; i < 10; i++) assert.strictEqual((await post(srv, { cpf, mac: 'bb:bb:bb:bb:bb:' + String(i).padStart(2, '0') })).status, 200);
    assert.strictEqual((await post(srv, { cpf, mac: 'cc:cc:cc:cc:cc:01' })).status, 429);
  } finally { srv.close(); }
});

test('limitadores por IP: um hotspot movimentado (varios aparelhos, mesmo IP) nao e travado; o mesmo aparelho continua limitado', async () => {
  const { publicApiLimiter, cadastroPortalLimiter } = require('../../src/middleware/rateLimiters');
  const app = express();
  app.use(express.json());
  app.post('/pub', publicApiLimiter, (req, res) => res.json({ ok: true }));
  app.post('/cad', cadastroPortalLimiter, (req, res) => res.json({ ok: true }));
  const srv = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const postar = (caminho, body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const r = http.request({ host: '127.0.0.1', port: srv.address().port, path: caminho, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } }, (res) => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    r.on('error', reject); r.end(data);
  });
  const macN = (n) => `aa:bb:cc:00:${String(Math.floor(n / 256)).padStart(2, '0')}:${(n % 256).toString(16).padStart(2, '0')}`;
  try {
    // 300 aparelhos diferentes no mesmo IP, 1 requisicao cada: passa (antes: 120/min por IP => 429 no 121o)
    for (let i = 0; i < 300; i++) assert.strictEqual(await postar('/pub', { mac: macN(i) }), 200, `aparelho ${i}`);
    // o mesmo aparelho estoura o limite normal (120/min por IP+MAC)
    let ultimo = 200;
    for (let i = 0; i < 125; i++) ultimo = await postar('/pub', { mac: macN(9999) });
    assert.strictEqual(ultimo, 429);
    // outro aparelho segue liberado
    assert.strictEqual(await postar('/pub', { mac: macN(10000) }), 200);
    // cadastro: 90/min por aparelho; 200 aparelhos distintos passam
    for (let i = 0; i < 200; i++) assert.strictEqual(await postar('/cad', { mac: macN(i) }), 200);
    let u2 = 200;
    for (let i = 0; i < 95; i++) u2 = await postar('/cad', { mac: macN(20000) });
    assert.strictEqual(u2, 429);
  } finally { srv.close(); }
});

test('cpfLookupPorIp: teto de 1500/h e so as buscas que NAO acharam contam', () => {
  const src = require('node:fs').readFileSync(require.resolve('../../src/middleware/rateLimiters'), 'utf8');
  const bloco = src.slice(src.indexOf('const cpfLookupPorIp'), src.indexOf('const cpfLookupLimiters'));
  assert.match(bloco, /limit: 1500/);
  assert.match(bloco, /skipSuccessfulRequests: true/);
  assert.match(bloco, /requestWasSuccessful: buscaAchou/);
});
