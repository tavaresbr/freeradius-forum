const test = require('node:test');
const assert = require('node:assert');
const { ipBloqueado, ipGatewayValido, controllerPermitido } = require('../../src/utils/destinoGateway');

// Servidor de exemplo: IP publico, VPN (wg0) e ponte do Docker.
const ifaces = {
  lo: [{ address: '127.0.0.1', netmask: '255.0.0.0' }, { address: '::1', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff' }],
  eth0: [{ address: '203.0.113.10', netmask: '255.255.255.0' }],
  wg0: [{ address: '10.8.0.1', netmask: '255.255.255.0' }],
  docker0: [{ address: '172.17.0.1', netmask: '255.255.0.0' }],
  'br-abc123': [{ address: '172.18.0.1', netmask: '255.255.0.0' }],
};

test('IP do equipamento: aceita VPN, rede local e IP publico', () => {
  for (const ip of ['10.8.0.5', '192.168.88.1', '172.16.5.9', '198.51.100.7', '2001:db8::5']) {
    assert.strictEqual(ipGatewayValido(ip, ifaces), true, ip);
  }
});

test('IP do equipamento: recusa o proprio servidor, loopback, metadados e Docker', () => {
  for (const ip of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '169.254.169.254', '224.0.0.1', '255.255.255.255',
    '10.8.0.1', '203.0.113.10', '172.17.0.2', '172.18.44.3', '::1', '::', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1']) {
    assert.strictEqual(ipGatewayValido(ip, ifaces), false, ip);
  }
});

test('IP do equipamento: recusa o que nao e IP literal', () => {
  for (const v of ['', null, undefined, 'localhost', 'roteador.exemplo.com', '0.0.0.0/0', '10.8.0.5; rm -rf /', '10.8.0', {}]) {
    assert.strictEqual(ipBloqueado(v, ifaces), true, String(v));
  }
});

test('controller: aceita host, host:porta e URL de destinos validos', async () => {
  const lookup = async () => [{ address: '198.51.100.20', family: 4 }];
  for (const v of ['10.8.0.7', '10.8.0.7:8443', 'https://192.168.1.10:8043', 'http://198.51.100.9', 'omada.exemplo.com', 'https://omada.exemplo.com:8043/']) {
    assert.deepStrictEqual(await controllerPermitido(v, { ifaces, lookup }), { ok: true }, v);
  }
});

test('controller: recusa destinos do proprio servidor, inclusive formas numericas exoticas', async () => {
  const lookup = async () => { throw new Error('nao deveria resolver'); };
  for (const v of ['127.0.0.1:8080', 'http://localhost:8080', 'https://app.localhost', 'http://169.254.169.254/latest', 'http://[::1]:3001',
    '172.17.0.2:8080', 'http://2130706433', 'http://0x7f.1', '10.8.0.1:51821', 'http://203.0.113.10:3001']) {
    const r = await controllerPermitido(v, { ifaces, lookup });
    assert.strictEqual(r.ok, false, v);
  }
});

test('controller: recusa nome que resolve para endereco interno (qualquer um da lista)', async () => {
  const lookup = async () => [{ address: '198.51.100.20', family: 4 }, { address: '127.0.0.1', family: 4 }];
  assert.strictEqual((await controllerPermitido('https://malicioso.exemplo.com', { ifaces, lookup })).ok, false);
});

test('controller: recusa esquema estranho, credencial na URL, vazio e nome que nao resolve', async () => {
  const falha = async () => { throw new Error('ENOTFOUND'); };
  for (const v of ['', 'ftp://198.51.100.9', 'file:///etc/passwd', 'https://user:senha@198.51.100.9', 'http://']) {
    assert.strictEqual((await controllerPermitido(v, { ifaces, lookup: falha })).ok, false, v);
  }
  assert.strictEqual((await controllerPermitido('nao-existe.exemplo.com', { ifaces, lookup: falha })).ok, false);
  assert.strictEqual((await controllerPermitido('vazio.exemplo.com', { ifaces, lookup: async () => [] })).ok, false);
});
