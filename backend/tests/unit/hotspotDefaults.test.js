// Padroes do hotspot (keepalive, interim-update, timeout RADIUS) aplicados a todo MikroTik.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { HOTSPOT_PADROES, ON_LOGOUT_HOTSPOT, scriptOnLogout, BLOCK_REDIRECT, LOG_CONEXOES } = require('../../src/constants/hotspotDefaults');
const { garantirDnsDoHotspot, aplicarPadroesHotspot, configurarWifiAP, ehInterfaceWifi, configurarDnsSeguro, prepararBridgeHotspot, sanitizarBridge, configurarOnLogout, configurarBlockRedirect, configurarLogConexoes, configurarBloqueioGerencia, ehInterfaceTunel, verificarConfiguracaoHotspot } = require('../../src/utils/hotspotSetup');

function conexaoFalsa({ radius = [{ '.id': '*1', service: 'hotspot' }], falha = {}, naoConecta = false } = {}) {
  const chamadas = [];
  return {
    chamadas,
    connect: async () => { if (naoConecta) throw new Error('timeout'); },
    close: async () => {},
    write: async (caminho, args = []) => {
      chamadas.push({ caminho, args });
      if (falha[caminho]) throw new Error(falha[caminho]);
      if (caminho === '/radius/print') return radius;
      return [];
    },
  };
}
const MK = { ip: '10.8.0.3', usuario: 'admin', senha: 'x', porta: 8728 };

test('padroes: valores combinados (keepalive 30m, interim 5m, timeout RADIUS 3s)', () => {
  assert.deepStrictEqual(HOTSPOT_PADROES, { keepaliveTimeout: '30m', idleTimeout: 'none', radiusInterimUpdate: '5m', radiusTimeout: '3s', addressesPerMac: '1', dhcpLeaseTime: '1h', loginBy: 'http-chap,http-pap,mac-cookie', macCookieTimeout: '1h' });
});

test('aplicarPadroesHotspot ajusta hotspot profile, user profile default e cliente RADIUS', async () => {
  const conn = conexaoFalsa();
  const r = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(r.ok, true);
  const por = Object.fromEntries(conn.chamadas.map((c) => [c.caminho, c.args]));
  assert.ok(por['/ip/hotspot/profile/set'].includes('=radius-interim-update=5m'));
  assert.ok(por['/ip/hotspot/profile/set'].includes('=numbers=hsprof-hotspot'));
  assert.ok(por['/ip/hotspot/user/profile/set'].includes('=keepalive-timeout=30m'));
  assert.ok(por['/ip/hotspot/user/profile/set'].includes('=idle-timeout=none'));
  assert.ok(por['/ip/hotspot/user/profile/set'].includes('=numbers=default'));
  assert.ok(por['/ip/hotspot/profile/set'].includes('=login-by=http-chap,http-pap,mac-cookie'));
  assert.ok(por['/ip/hotspot/user/profile/set'].includes('=add-mac-cookie=yes'));
  assert.ok(por['/ip/hotspot/user/profile/set'].includes('=mac-cookie-timeout=1h'));
  const radiusSets = conn.chamadas.filter((c) => c.caminho === '/radius/set').map((c) => c.args);
  assert.deepStrictEqual(radiusSets[0], ['=.id=*1', '=timeout=3s']);
  assert.deepStrictEqual(radiusSets[1], ['=.id=*1', '=require-message-auth=no']);
});

test('require-message-auth: RouterOS v6 (parametro inexistente) nao conta como falha', async () => {
  const conn = conexaoFalsa();
  const orig = conn.write;
  conn.write = async (c, a = []) => {
    if (c === '/radius/set' && a.includes('=require-message-auth=no')) throw new Error('unknown parameter require-message-auth');
    return orig(c, a);
  };
  const r = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(r.ok, true);
});

test('aplicarPadroesHotspot poe addresses-per-mac=1 em cada hotspot server', async () => {
  const conn = conexaoFalsa();
  const orig = conn.write;
  conn.write = async (c, a = []) => (c === '/ip/hotspot/print' ? (conn.chamadas.push({ caminho: c, args: a }), [{ '.id': '*9' }]) : orig(c, a));
  await aplicarPadroesHotspot(MK, () => conn);
  const set = conn.chamadas.find((c) => c.caminho === '/ip/hotspot/set');
  assert.deepStrictEqual(set.args, ['=.id=*9', '=addresses-per-mac=1']);
});

test('um ajuste que falha nao impede os outros e a falha e reportada', async () => {
  const conn = conexaoFalsa({ falha: { '/ip/hotspot/profile/set': 'no such item' } });
  const r = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(r.ok, false);
  assert.match(r.mensagem, /hotspot profile: no such item/);
  assert.ok(conn.chamadas.some((c) => c.caminho === '/ip/hotspot/user/profile/set'));
  assert.ok(conn.chamadas.some((c) => c.caminho === '/radius/set'));
});

test('roteador offline devolve ok:false sem lancar erro; sem cliente RADIUS do hotspot e avisado', async () => {
  const off = await aplicarPadroesHotspot(MK, () => conexaoFalsa({ naoConecta: true }));
  assert.strictEqual(off.ok, false);
  assert.match(off.mensagem, /Falha ao conectar/);
  const semRadius = await aplicarPadroesHotspot(MK, () => conexaoFalsa({ radius: [] }));
  assert.strictEqual(semRadius.ok, false);
  assert.match(semRadius.mensagem, /cliente RADIUS/);
});

test('o assistente do hotspot usa as mesmas constantes (novos equipamentos nascem certos)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  for (const trecho of ['=radius-interim-update=${HOTSPOT_PADROES.radiusInterimUpdate}', '=keepalive-timeout=${HOTSPOT_PADROES.keepaliveTimeout}', '=idle-timeout=${HOTSPOT_PADROES.idleTimeout}', '=timeout=${HOTSPOT_PADROES.radiusTimeout}', '=login-by=${HOTSPOT_PADROES.loginBy}', '=mac-cookie-timeout=${HOTSPOT_PADROES.macCookieTimeout}']) {
    assert.ok(src.includes(trecho), trecho);
  }
});

test('configurarWifiAP poe o rotador em ap-bridge com o SSID e confirma', async () => {
  const estado = { name: 'wlan1', mode: 'station', ssid: 'MikroTik' };
  const escritas = [];
  const r = await configurarWifiAP({
    ifName: 'wlan1', ssid: ' Meu Wifi ',
    print: async () => [estado],
    write: async (c, a) => { escritas.push({ c, a }); estado.mode = 'ap-bridge'; estado.ssid = 'Meu Wifi'; return []; },
  });
  assert.strictEqual(r.status, 'ok');
  assert.deepStrictEqual(escritas[0].a, ['=numbers=wlan1', '=mode=ap-bridge', '=ssid=Meu Wifi', '=security-profile=default', '=disabled=no']);
});

test('configurarWifiAP: SSID invalido, pacote sem wireless e erro viram aviso sem escrever/lancar', async () => {
  let escreveu = false;
  const write = async () => { escreveu = true; return []; };
  assert.strictEqual((await configurarWifiAP({ ifName: 'wlan1', ssid: 'x'.repeat(33), print: async () => [], write })).status, 'aviso');
  assert.strictEqual((await configurarWifiAP({ ifName: 'wlan1', ssid: 'ok', print: async () => [], write })).status, 'aviso');
  assert.strictEqual((await configurarWifiAP({ ifName: 'wlan1', ssid: 'ok', print: async () => { throw new Error('boom'); }, write })).status, 'aviso');
  assert.strictEqual(escreveu, false);
});

test('ehInterfaceWifi reconhece wlan/wifi e ignora ether', () => {
  assert.ok(ehInterfaceWifi('wlan1')); assert.ok(ehInterfaceWifi('x', 'wlan'));
  assert.ok(!ehInterfaceWifi('ether2', 'ether'));
});

function roteadorDns({ servers = '8.8.8.8,1.1.1.1', rede = true, semDns = false } = {}) {
  const escritas = [];
  return {
    escritas,
    print: async (c) => {
      if (c === '/ip/dns/print') return semDns ? [] : [{ servers }];
      if (c === '/ip/dhcp-server/network/print') return rede ? [{ '.id': '*5', address: '10.5.50.0/24' }] : [];
      return [];
    },
    write: async (c, a) => { escritas.push({ c, a }); return []; },
  };
}
const ARGS_DNS = { gateway: '10.5.50.1', network: '10.5.50.0/24' };

test('DNS seguro ligado: servidores filtrados no roteador e gateway como DNS do DHCP', async () => {
  const r = roteadorDns();
  const res = await configurarDnsSeguro({ ligar: true, ...ARGS_DNS, ...r });
  assert.strictEqual(res.status, 'ok');
  assert.deepStrictEqual(r.escritas[0], { c: '/ip/dns/set', a: ['=servers=208.67.222.123,208.67.220.123', '=allow-remote-requests=yes'] });
  assert.deepStrictEqual(r.escritas[1], { c: '/ip/dhcp-server/network/set', a: ['=.id=*5', '=dns-server=10.5.50.1'] });
});

test('DNS seguro desligado: so reverte se o roteador usa o DNS filtrado', async () => {
  const filtrado = roteadorDns({ servers: '208.67.222.123,208.67.220.123' });
  const a = await configurarDnsSeguro({ ligar: false, ...ARGS_DNS, ...filtrado });
  assert.strictEqual(a.status, 'ok');
  assert.deepStrictEqual(filtrado.escritas[0].a, ['=servers=8.8.8.8,1.1.1.1', '=allow-remote-requests=yes']);
  assert.deepStrictEqual(filtrado.escritas[1].a, ['=.id=*5', '=dns-server=10.5.50.1']);

  const manual = roteadorDns({ servers: '9.9.9.9' });
  const b = await configurarDnsSeguro({ ligar: false, ...ARGS_DNS, ...manual });
  assert.strictEqual(b.status, 'ok');
  assert.strictEqual(manual.escritas.length, 0);
});

test('DNS seguro: sem leitura do DNS ou erro de escrita vira aviso sem lancar', async () => {
  const sem = roteadorDns({ semDns: true });
  assert.strictEqual((await configurarDnsSeguro({ ligar: false, ...ARGS_DNS, ...sem })).status, 'aviso');
  assert.strictEqual(sem.escritas.length, 0);
  const falha = { ...roteadorDns(), write: async () => { throw new Error('boom'); } };
  assert.strictEqual((await configurarDnsSeguro({ ligar: true, ...ARGS_DNS, ...falha })).status, 'aviso');
});

test('assistente so mexe no DNS quando dnsSeguro e true/false', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(src.includes('config.dnsSeguro === true || config.dnsSeguro === false'));
});

// --- bridge do hotspot ---
function roteadorBridge({ interfaces, bridges = [], portas = [], enderecos = [], dhcps = [], wan = [], falhaEscrita = null, naoConfirma = false } = {}) {
  const itfs = interfaces || [
    { name: 'ether1', type: 'ether' }, { name: 'ether2', type: 'ether' },
    { name: 'wlan1', type: 'wlan' }, { name: 'wlan2', type: 'wlan' },
  ];
  const estado = { bridges: [...bridges], portas: [...portas] };
  const escritas = [];
  return {
    escritas,
    estado,
    print: async (c) => {
      if (c === '/interface/print') return itfs;
      if (c === '/interface/bridge/print') return estado.bridges;
      if (c === '/interface/bridge/port/print') return estado.portas;
      if (c === '/ip/address/print') return enderecos;
      if (c === '/ip/dhcp-server/print') return dhcps;
      if (c === '/ip/dhcp-client/print') return wan.map((interface_) => ({ interface: interface_ }));
      return [];
    },
    write: async (c, a) => {
      escritas.push({ c, a });
      if (falhaEscrita) throw new Error(falhaEscrita);
      if (c === '/interface/bridge/add') estado.bridges.push({ name: a[0].replace('=name=', '') });
      if (c === '/interface/bridge/port/add' && !naoConfirma) {
        estado.portas.push({ bridge: a[0].replace('=bridge=', ''), interface: a[1].replace('=interface=', '') });
      }
      return 'ok';
    },
  };
}

test('bridge: cria a bridge, adiciona as portas e isola os radios Wi-Fi', async () => {
  const r = roteadorBridge();
  const res = await prepararBridgeHotspot({ portas: ['wlan1', 'wlan2', 'ether2'], print: r.print, write: r.write });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.wifiPortas, ['wlan1', 'wlan2']);
  const caminhos = r.escritas.map((e) => e.c);
  assert.strictEqual(caminhos.filter((c) => c === '/interface/bridge/add').length, 1);
  assert.strictEqual(caminhos.filter((c) => c === '/interface/bridge/port/add').length, 3);
  assert.deepStrictEqual(r.escritas.find((e) => e.c === '/interface/wireless/set' && e.a.includes('=numbers=wlan2')).a, ['=numbers=wlan2', '=default-forwarding=no']);
});

test('bridge: idempotente (segunda execucao nao duplica bridge nem portas)', async () => {
  const r = roteadorBridge({ bridges: [{ name: 'bridge-hotspot' }], portas: [{ bridge: 'bridge-hotspot', interface: 'wlan1' }] });
  const res = await prepararBridgeHotspot({ portas: ['wlan1', 'ether2'], print: r.print, write: r.write });
  assert.strictEqual(res.ok, true);
  const adds = r.escritas.filter((e) => e.c === '/interface/bridge/port/add');
  assert.strictEqual(adds.length, 1);
  assert.ok(adds[0].a.includes('=interface=ether2'));
  assert.ok(!r.escritas.some((e) => e.c === '/interface/bridge/add'));
});

test('bridge: recusa WAN, porta de outra bridge, porta com IP/DHCP, inexistente, tipo invalido e lista vazia sem escrever nada', async () => {
  const casos = [
    [{ wan: ['ether1'] }, ['ether1'], /WAN/],
    [{ portas: [{ bridge: 'bridge', interface: 'ether2' }] }, ['ether2'], /ja e porta da bridge bridge/],
    [{ enderecos: [{ interface: 'ether2', address: '192.168.88.1/24' }] }, ['ether2'], /tem IP/],
    [{ dhcps: [{ interface: 'ether2' }] }, ['ether2'], /DHCP server proprio/],
    [{}, ['ether9'], /nao existe/],
    [{ interfaces: [{ name: 'vlan10', type: 'vlan' }] }, ['vlan10'], /nao pode entrar/],
    [{}, [], /ao menos uma/],
  ];
  for (const [cfg, portas, esperado] of casos) {
    const r = roteadorBridge(cfg);
    const res = await prepararBridgeHotspot({ portas, print: r.print, write: r.write });
    assert.strictEqual(res.ok, false, String(esperado));
    assert.match(res.message, esperado);
    assert.strictEqual(r.escritas.length, 0, 'nao deve escrever nada quando recusa');
  }
});

test('bridge: erro de escrita ou porta que nao confirma viram ok:false sem lancar', async () => {
  const erro = roteadorBridge({ falhaEscrita: 'boom' });
  const a = await prepararBridgeHotspot({ portas: ['ether2'], print: erro.print, write: erro.write });
  assert.strictEqual(a.ok, false);
  assert.match(a.message, /boom/);
  const semConfirmar = roteadorBridge({ naoConfirma: true });
  const b = await prepararBridgeHotspot({ portas: ['ether2'], print: semConfirmar.print, write: semConfirmar.write, esperarMs: 0 });
  assert.strictEqual(b.ok, false);
  assert.match(b.message, /Sem confirmacao/);
});

test('sanitizarBridge: so aceita true, nomes validos, sem repetir e ate o maximo', () => {
  assert.deepStrictEqual(sanitizarBridge({ criarBridge: 'true', portasBridge: ['wlan1'] }), { criarBridge: false, portasBridge: [] });
  assert.deepStrictEqual(sanitizarBridge({}), { criarBridge: false, portasBridge: [] });
  const r = sanitizarBridge({ criarBridge: true, portasBridge: ['wlan1', 'wlan1', 'ether2; /system reset', 7, null, 'ether 3', 'wlan2'] });
  assert.deepStrictEqual(r, { criarBridge: true, portasBridge: ['wlan1', 'wlan2'] });
  const muitas = Array.from({ length: 30 }, (_, i) => `ether${i}`);
  assert.strictEqual(sanitizarBridge({ criarBridge: true, portasBridge: muitas }).portasBridge.length, 12);
});

test('assistente: bridge preparada ANTES do passo 0 e falha para o envio', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  const iBridge = src.indexOf('prepararBridgeHotspot({ portas: portasBridge');
  const iPasso0 = src.indexOf('// === 0. Interface nao pode ser porta de bridge');
  assert.ok(iBridge > 0 && iBridge < iPasso0);
  assert.match(src.slice(iBridge, iPasso0), /if \(!b\.ok\)[\s\S]*addStep\("bridge", "erro"[\s\S]*return \{ success: false/);
});

// ---- on-logout opcional ----
function roteadorLogout(perfis) {
  const escritas = [];
  return {
    escritas,
    print: async () => perfis,
    write: async (caminho, args) => { escritas.push({ caminho, args }); return []; },
  };
}

test('scriptOnLogout: marcador, espera, checagem de sessao ativa e so lease dinamico', () => {
  const s = scriptOnLogout();
  assert.ok(s.startsWith(ON_LOGOUT_HOTSPOT.marcador));
  assert.match(s, /:delay 5s/);
  assert.match(s, /hotspot active find where mac-address=\$mac\]\] = 0/);
  assert.match(s, /dynamic=yes/);
  assert.match(s, /wireless registration-table/);
  assert.match(s, /wifi registration-table/);
});

test('configurarOnLogout: ligar com perfil vazio grava o script', async () => {
  const r = roteadorLogout([{ name: 'default', 'on-logout': '' }]);
  const out = await configurarOnLogout({ ligar: true, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.strictEqual(r.escritas.length, 1);
  assert.ok(r.escritas[0].args.some((a) => a.startsWith('=on-logout=') && a.includes(ON_LOGOUT_HOTSPOT.marcador)));
});

test('configurarOnLogout: script alheio nao e sobrescrito nem apagado', async () => {
  for (const ligar of [true, false]) {
    const r = roteadorLogout([{ name: 'default', 'on-logout': '/log info outro' }]);
    const out = await configurarOnLogout({ ligar, print: r.print, write: r.write });
    assert.strictEqual(out.status, 'aviso');
    assert.strictEqual(r.escritas.length, 0);
  }
});

test('configurarOnLogout: ligar com o nosso regrava; desligar limpa so o nosso', async () => {
  const nosso = [{ name: 'default', 'on-logout': scriptOnLogout() }];
  let r = roteadorLogout(nosso);
  await configurarOnLogout({ ligar: true, print: r.print, write: r.write });
  assert.strictEqual(r.escritas.length, 1);
  r = roteadorLogout(nosso);
  const out = await configurarOnLogout({ ligar: false, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.deepStrictEqual(r.escritas[0].args, ['=numbers=default', '=on-logout=']);
  r = roteadorLogout([{ name: 'default', 'on-logout': '' }]);
  await configurarOnLogout({ ligar: false, print: r.print, write: r.write });
  assert.strictEqual(r.escritas.length, 0);
});

test('configurarOnLogout: leitura vazia ou com erro avisa sem escrever', async () => {
  let r = roteadorLogout([]);
  let out = await configurarOnLogout({ ligar: true, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'aviso');
  assert.strictEqual(r.escritas.length, 0);
  r = roteadorLogout([]);
  out = await configurarOnLogout({ ligar: true, print: async () => { throw new Error('x'); }, write: r.write });
  assert.strictEqual(out.status, 'aviso');
  assert.strictEqual(r.escritas.length, 0);
});

test('assistente so aplica on-logout com true/false e nao entra em aplicarPadroesHotspot', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.match(src, /config\.onLogout === true \|\| config\.onLogout === false/);
  const ap = src.slice(src.indexOf('async function aplicarPadroesHotspot'));
  assert.ok(!/onLogout|on-logout/.test(ap.slice(0, ap.indexOf('module.exports'))));
});

// ---- BlockRedirect opcional ----
function roteadorWg(regras) {
  const escritas = [];
  return { escritas, print: async () => regras, write: async (caminho, args) => { escritas.push({ caminho, args }); return []; } };
}

test('configurarBlockRedirect: ligar cria deny com comentario para cada host', async () => {
  const r = roteadorWg([{ '.id': '*1', 'dst-host': '*meudominio*', action: 'allow' }]);
  const out = await configurarBlockRedirect({ ligar: true, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.strictEqual(r.escritas.length, BLOCK_REDIRECT.hosts.length);
  for (const e of r.escritas) {
    assert.strictEqual(e.caminho, '/ip/hotspot/walled-garden/add');
    assert.ok(e.args.includes('=action=deny'));
    assert.ok(e.args.includes(`=comment=${BLOCK_REDIRECT.comentario}`));
  }
});

test('configurarBlockRedirect: ligar e idempotente (so cria o que falta)', async () => {
  const existentes = BLOCK_REDIRECT.hosts.slice(0, 4).map((h, i) => ({ '.id': `*${i}`, 'dst-host': h, action: 'deny', comment: BLOCK_REDIRECT.comentario }));
  const r = roteadorWg(existentes);
  await configurarBlockRedirect({ ligar: true, print: r.print, write: r.write });
  assert.strictEqual(r.escritas.length, BLOCK_REDIRECT.hosts.length - 4);
  const tudo = roteadorWg(BLOCK_REDIRECT.hosts.map((h, i) => ({ '.id': `*${i}`, 'dst-host': h, comment: BLOCK_REDIRECT.comentario })));
  await configurarBlockRedirect({ ligar: true, print: tudo.print, write: tudo.write });
  assert.strictEqual(tudo.escritas.length, 0);
});

test('configurarBlockRedirect: desligar remove so as regras com o nosso comentario', async () => {
  const r = roteadorWg([
    { '.id': '*1', 'dst-host': 'captive.apple.com', action: 'deny', comment: BLOCK_REDIRECT.comentario },
    { '.id': '*2', 'dst-host': 'captive.apple.com', action: 'deny', comment: 'do dono' },
    { '.id': '*3', 'dst-host': '*x*', action: 'allow' },
  ]);
  const out = await configurarBlockRedirect({ ligar: false, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.deepStrictEqual(r.escritas, [{ caminho: '/ip/hotspot/walled-garden/remove', args: ['=.id=*1'] }]);
});

test('configurarBlockRedirect: erro de leitura ou escrita avisa sem lancar', async () => {
  let out = await configurarBlockRedirect({ ligar: true, print: async () => { throw new Error('x'); }, write: async () => {} });
  assert.strictEqual(out.status, 'aviso');
  out = await configurarBlockRedirect({ ligar: true, print: async () => [], write: async () => { throw new Error('falhou'); } });
  assert.strictEqual(out.status, 'aviso');
});

test('assistente so aplica BlockRedirect com true/false e nao entra em aplicarPadroesHotspot', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.match(src, /config\.blockRedirect === true \|\| config\.blockRedirect === false/);
  const ap = src.slice(src.indexOf('async function aplicarPadroesHotspot'));
  assert.ok(!/blockRedirect|BLOCK_REDIRECT/.test(ap.slice(0, ap.indexOf('module.exports'))));
});

// ---- Log de conexoes opcional ----
function roteadorLog({ mangle = [], acoes = [], regras = [] } = {}) {
  const escritas = [];
  return {
    escritas,
    print: async (c) => (c === '/ip/firewall/mangle/print' ? mangle : c === '/system/logging/action/print' ? acoes : regras),
    write: async (caminho, args) => { escritas.push({ caminho, args }); return []; },
  };
}

test('configurarLogConexoes: ligar cria acao, regra de logging e mangle limitado a rede do hotspot', async () => {
  const r = roteadorLog();
  const out = await configurarLogConexoes({ ligar: true, network: '10.5.50.0/24', print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.deepStrictEqual(r.escritas.map((e) => e.caminho), ['/system/logging/action/add', '/system/logging/add', '/ip/firewall/mangle/add']);
  const m = r.escritas[2].args;
  assert.ok(m.includes('=src-address=10.5.50.0/24') && m.includes('=connection-state=new') && m.includes('=action=log'));
  assert.ok(m.includes(`=limit=${LOG_CONEXOES.limite}`) && m.includes(`=comment=${LOG_CONEXOES.comentario}`));
});

test('configurarLogConexoes: ligar e idempotente e exige a rede', async () => {
  const r = roteadorLog({
    mangle: [{ '.id': '*1', comment: LOG_CONEXOES.comentario }],
    acoes: [{ '.id': '*2', name: LOG_CONEXOES.acao }],
    regras: [{ '.id': '*3', action: LOG_CONEXOES.acao }],
  });
  await configurarLogConexoes({ ligar: true, network: '10.5.50.0/24', print: r.print, write: r.write });
  assert.strictEqual(r.escritas.length, 0);
  const sem = roteadorLog();
  const out = await configurarLogConexoes({ ligar: true, network: '', print: sem.print, write: sem.write });
  assert.strictEqual(out.status, 'aviso');
  assert.strictEqual(sem.escritas.length, 0);
});

test('configurarLogConexoes: desligar remove so o que e nosso', async () => {
  const r = roteadorLog({
    mangle: [{ '.id': '*1', comment: LOG_CONEXOES.comentario }, { '.id': '*9', comment: 'do dono' }],
    acoes: [{ '.id': '*2', name: LOG_CONEXOES.acao }, { '.id': '*8', name: 'outra' }],
    regras: [{ '.id': '*3', action: LOG_CONEXOES.acao }, { '.id': '*7', action: 'memory' }],
  });
  const out = await configurarLogConexoes({ ligar: false, print: r.print, write: r.write });
  assert.strictEqual(out.status, 'ok');
  assert.deepStrictEqual(r.escritas.map((e) => e.args[0]), ['=.id=*1', '=.id=*3', '=.id=*2']);
});

test('configurarLogConexoes: leitura invalida ou erro avisa sem escrever/lancar', async () => {
  const w = [];
  let out = await configurarLogConexoes({ ligar: true, network: 'x', print: async () => null, write: async (...a) => w.push(a) });
  assert.strictEqual(out.status, 'aviso');
  assert.strictEqual(w.length, 0);
  out = await configurarLogConexoes({ ligar: true, network: 'x', print: async () => { throw new Error('x'); }, write: async () => {} });
  assert.strictEqual(out.status, 'aviso');
});

test('assistente so aplica log de conexoes com true/false e nao entra em aplicarPadroesHotspot', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.match(src, /config\.logConexoes === true \|\| config\.logConexoes === false/);
  const ap = src.slice(src.indexOf('async function aplicarPadroesHotspot'));
  assert.ok(!/logConexoes|LOG_CONEXOES/.test(ap.slice(0, ap.indexOf('module.exports'))));
});

// ---- interface do hotspot nao pode ser VPN/tunel ----
test('ehInterfaceTunel: wg-hotspot e outros tuneis sao recusados; ether e wlan nao', () => {
  assert.ok(ehInterfaceTunel('wg-hotspot', 'wg'));
  assert.ok(ehInterfaceTunel('wg1', ''));
  assert.ok(ehInterfaceTunel('qualquer', 'wg'));
  assert.ok(ehInterfaceTunel('ovpn-out1', 'ovpn-out'));
  assert.ok(ehInterfaceTunel('lo', 'loopback'));
  for (const n of ['ether1', 'ether2', 'wlan1', 'wifi1', 'bridge-hotspot']) assert.ok(!ehInterfaceTunel(n, 'ether'), n);
});

test('assistente confere o tunel antes de mexer no roteador', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.match(src, /ehInterfaceTunel\(ifName, info && info\.type\)/);
  assert.ok(src.indexOf('0a. Interface nao pode ser VPN') < src.indexOf('0. Interface nao pode ser porta de bridge'));
});

// ---- bridge: resposta da API que nao chega (timeout) mas o roteador aplicou ----
function roteadorTimeout({ timeoutBridge = false, criaBridge = true, timeoutPorta = false, criaPorta = true } = {}) {
  const r = roteadorBridge();
  const escreverOriginal = r.write;
  r.write = async (c, a) => {
    if (c === '/interface/bridge/add' && timeoutBridge) {
      r.escritas.push({ c, a });
      if (criaBridge) r.estado.bridges.push({ name: a[0].replace('=name=', '') });
      return 'timeout';
    }
    if (c === '/interface/bridge/port/add' && timeoutPorta) {
      r.escritas.push({ c, a });
      if (criaPorta) r.estado.portas.push({ bridge: a[0].replace('=bridge=', ''), interface: a[1].replace('=interface=', '') });
      return 'timeout';
    }
    return escreverOriginal(c, a);
  };
  return r;
}

test('bridge: timeout ao criar a bridge mas ela existe no roteador = segue', async () => {
  const r = roteadorTimeout({ timeoutBridge: true });
  const res = await prepararBridgeHotspot({ portas: ['ether2', 'wlan1'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, true);
});

test('bridge: timeout ao criar a bridge e ela nao aparece = falha clara', async () => {
  const r = roteadorTimeout({ timeoutBridge: true, criaBridge: false });
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, false);
  assert.match(res.message, /nao apareceu no roteador/);
  assert.ok(!r.escritas.some((e) => e.c === '/interface/bridge/port/add'));
});

test('bridge: timeout ao adicionar porta mas ela entrou = ok; se nao entrou = falha', async () => {
  let r = roteadorTimeout({ timeoutPorta: true });
  let res = await prepararBridgeHotspot({ portas: ['ether2', 'wlan1'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, true);
  r = roteadorTimeout({ timeoutPorta: true, criaPorta: false });
  res = await prepararBridgeHotspot({ portas: ['ether2'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, false);
  assert.match(res.message, /Sem confirmacao/);
});

test('bridge: print que expira (vazio) na 1a conferencia e a porta existe = ok na 2a tentativa', async () => {
  const r = roteadorBridge();
  let conferencias = 0;
  const printLento = async (c, ...resto) => {
    if (c === '/interface/bridge/port/print') {
      conferencias++;
      if (conferencias <= 2) return []; // 1a leitura (antes das escritas) e 1a conferencia: vazias
    }
    return r.print(c, ...resto);
  };
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print: printLento, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, true);
});

test('bridge: sem confirmacao apos 3 conferencias = falha com instrucao de conferir no roteador', async () => {
  const r = roteadorBridge({ naoConfirma: true });
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, false);
  assert.match(res.message, /bridge port print/);
});

// === Conferencia final do assistente ===
const roteadorCompleto = () => ({
  '/ip/hotspot/print': [{ name: 'hotspot1', interface: 'bridge-hotspot', disabled: 'false' }],
  '/ip/pool/print': [{ name: 'hs-pool' }],
  '/ip/hotspot/profile/print': [{ name: 'hsprof-hotspot', 'use-radius': 'true' }],
  '/radius/print': [{ service: 'hotspot' }],
});
const printDe = (tabela) => async (caminho) => tabela[caminho] || [];

test('verificacao final: roteador completo = ok', async () => {
  const r = await verificarConfiguracaoHotspot({ print: printDe(roteadorCompleto()), ifName: 'bridge-hotspot', poolName: 'hs-pool', esperarMs: 0 });
  assert.deepStrictEqual(r, { ok: true, faltando: [] });
});

test('verificacao final: roteador vazio (reset) lista tudo que falta', async () => {
  const r = await verificarConfiguracaoHotspot({ print: printDe({}), ifName: 'bridge-hotspot', poolName: 'hs-pool', esperarMs: 0 });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.faltando.length, 4);
  assert.ok(r.faltando.some((t) => t.includes('hotspot1')));
  assert.ok(r.faltando.some((t) => t.includes('RADIUS')));
});

test('verificacao final: profile sem use-radius, hotspot em outra interface e desabilitado', async () => {
  const t = roteadorCompleto();
  t['/ip/hotspot/profile/print'] = [{ name: 'hsprof-hotspot', 'use-radius': 'false' }];
  t['/ip/hotspot/print'] = [{ name: 'hotspot1', interface: 'ether2', disabled: 'true' }];
  const r = await verificarConfiguracaoHotspot({ print: printDe(t), ifName: 'bridge-hotspot', poolName: 'hs-pool', esperarMs: 0 });
  assert.strictEqual(r.ok, false);
  assert.ok(r.faltando.some((x) => x.includes('use-radius')));
  assert.ok(r.faltando.some((x) => x.includes('ether2')));
  assert.ok(r.faltando.some((x) => x.includes('desabilitado')));
});

test('verificacao final: print que expira na 1a leitura e responde na 2a nao gera falso negativo', async () => {
  const t = roteadorCompleto();
  const chamadas = {};
  const print = async (caminho) => {
    chamadas[caminho] = (chamadas[caminho] || 0) + 1;
    return chamadas[caminho] === 1 ? [] : t[caminho];
  };
  const r = await verificarConfiguracaoHotspot({ print, ifName: 'bridge-hotspot', poolName: 'hs-pool', esperarMs: 0 });
  assert.strictEqual(r.ok, true);
});

test('verificacao final: assistente chama a conferencia antes de concluir', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(fonte.includes('verificarConfiguracaoHotspot({ print: safePrint, ifName, poolName, htmlDir: await resolveHotspotHtmlDir(conn) })'));
  assert.ok(fonte.indexOf('addStep("verificacao"') < fonte.indexOf('Configuracao concluida!'));
});

test('bridge: print vazio (expirou) nas 2 primeiras conferencias e a bridge aparece na 3a = ok', async () => {
  const r = roteadorTimeout({ timeoutBridge: true });
  let leituras = 0;
  const print = async (c, ...resto) => {
    if (c === '/interface/bridge/print' && r.escritas.some((e) => e.c === '/interface/bridge/add')) {
      leituras++;
      if (leituras < 3) return [];
    }
    return r.print(c, ...resto);
  };
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, true);
  assert.ok(leituras >= 3);
});

test('bridge: ausente nas 3 conferencias repete o add 1x e so entao falha', async () => {
  const r = roteadorTimeout({ timeoutBridge: true, criaBridge: false });
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print: r.print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, false);
  assert.strictEqual(r.escritas.filter((e) => e.c === '/interface/bridge/add').length, 2);
});

test('assistente: print padrao espera 8 s (roteador lento nao vira falso negativo)', () => {
  const fonte = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(fonte.includes('const PRINT_TIMEOUT = 8000;'));
});

test('bridge: portas so aparecem na 6a leitura (roteador ocupado) = ok, sem re-adicionar em excesso', async () => {
  const r = roteadorBridge();
  let leituras = 0;
  const print = async (c, ...resto) => {
    if (c === '/interface/bridge/port/print') {
      leituras++;
      if (leituras <= 6) return []; // 1a = leitura inicial; as demais = conferencias vazias
    }
    return r.print(c, ...resto);
  };
  const res = await prepararBridgeHotspot({ portas: ['ether2'], print, write: r.write, esperarMs: 0 });
  assert.strictEqual(res.ok, true);
  // so re-adiciona nas leituras 4 (e nao na 7): 1 add inicial + 1 re-add
  assert.strictEqual(r.escritas.filter((e) => e.c === '/interface/bridge/port/add').length, 2);
});

test('bridge: adds de bridge e de porta usam timeout de escrita de 30 s', async () => {
  const fonte = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(fonte.includes('"=comment=hotspot"], 30000)'));
  assert.ok(fonte.includes('`=interface=${porta}`], 30000)'));
});

// --- paginas padrao (redirect.html): caso RB09, hotspot criado pela API sem as paginas padrao ---
test('garantirPaginasPadrao: com redirect.html nao chama reset-html', async () => {
  const { garantirPaginasPadrao } = require('../../src/utils/hotspotSetup');
  let resets = 0;
  const r = await garantirPaginasPadrao({ htmlDir: 'hotspot', listar: async () => ['hotspot/redirect.html', 'hotspot/login.html'], resetar: async () => { resets++; }, esperarMs: 0 });
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(resets, 0);
});

test('garantirPaginasPadrao: sem redirect.html roda reset-html e confere depois', async () => {
  const { garantirPaginasPadrao } = require('../../src/utils/hotspotSetup');
  let arquivos = ['hotspot/login.html', 'hotspot/error.html', 'hotspot/status.html'];
  const dirs = [];
  const r = await garantirPaginasPadrao({ htmlDir: 'hotspot', listar: async () => arquivos, resetar: async (d) => { dirs.push(d); arquivos = [...arquivos, 'hotspot/redirect.html']; }, esperarMs: 0 });
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.resetou, true);
  assert.deepStrictEqual(dirs, ['hotspot']);
});

test('garantirPaginasPadrao: reset que nao cria o arquivo vira erro; leitura que expira vira aviso (nao reseta)', async () => {
  const { garantirPaginasPadrao } = require('../../src/utils/hotspotSetup');
  const sem = await garantirPaginasPadrao({ htmlDir: 'hotspot', listar: async () => ['hotspot/login.html'], resetar: async () => {}, esperarMs: 0 });
  assert.strictEqual(sem.status, 'erro');
  let resets = 0;
  const nulo = await garantirPaginasPadrao({ htmlDir: 'hotspot', listar: async () => null, resetar: async () => { resets++; }, esperarMs: 0 });
  assert.strictEqual(nulo.status, 'aviso');
  assert.strictEqual(resets, 0);
  const falha = await garantirPaginasPadrao({ htmlDir: 'hotspot', listar: async () => ['hotspot/login.html'], resetar: async () => { throw new Error('boom'); }, esperarMs: 0 });
  assert.strictEqual(falha.status, 'erro');
});

test('verificarConfiguracaoHotspot: exige redirect.html quando recebe o htmlDir', async () => {
  const { verificarConfiguracaoHotspot } = require('../../src/utils/hotspotSetup');
  const tabela = (arquivos) => async (p) => ({
    '/ip/hotspot/print': [{ name: 'hotspot1', interface: 'bridge-hotspot' }],
    '/ip/pool/print': [{ name: 'hs-pool' }],
    '/ip/hotspot/profile/print': [{ name: 'hsprof-hotspot', 'use-radius': 'true' }],
    '/radius/print': [{ service: 'hotspot' }],
    '/file/print': arquivos,
  })[p] || [];
  const base = { ifName: 'bridge-hotspot', poolName: 'hs-pool', htmlDir: 'hotspot', tentativas: 1, esperarMs: 0 };
  const falta = await verificarConfiguracaoHotspot({ ...base, print: tabela([{ name: 'hotspot/login.html' }]) });
  assert.strictEqual(falta.ok, false);
  assert.ok(falta.faltando.some((x) => x.includes('redirect.html')));
  const ok = await verificarConfiguracaoHotspot({ ...base, print: tabela([{ name: 'hotspot/redirect.html' }]) });
  assert.strictEqual(ok.ok, true);
});

test('assistente: passo paginas_padrao roda ANTES do download do login.html', () => {
  const fonte = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(fonte.indexOf('"paginas_padrao"') > 0);
  assert.ok(fonte.indexOf('"paginas_padrao"') < fonte.indexOf('=== 9. Login Page'));
});

test('reset-html: sempre com numbers=<servidor> (sem argumento o RouterOS recusa)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const setup = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  const rota = fs.readFileSync(path.join(__dirname, '../../src/routes/mikrotikRoutes.js'), 'utf8');
  assert.ok(setup.includes('"/ip/hotspot/reset-html", ["=numbers=hotspot1"]'));
  assert.ok(rota.includes('"/ip/hotspot/reset-html", [`=numbers=${hs.name}`]'));
});

function roteadorDhcp({ dnsRede = '8.8.8.8', rede = true, allow = 'no', semDns = false } = {}) {
  const escritas = [];
  return {
    escritas,
    print: async (c) => {
      if (c === '/ip/dns/print') return semDns ? [] : [{ 'allow-remote-requests': allow }];
      if (c === '/ip/dhcp-server/network/print') return rede ? [{ '.id': '*5', address: '10.5.50.0/24', 'dns-server': dnsRede }] : [];
      return [];
    },
    write: async (c, a) => { escritas.push({ c, a }); return []; },
  };
}

test('DNS do hotspot: rede nova nasce com o gateway como DNS (nunca 8.8.8.8)', async () => {
  const r = roteadorDhcp({ rede: false, allow: 'yes' });
  const res = await garantirDnsDoHotspot({ ...ARGS_DNS, ...r });
  assert.strictEqual(res.status, 'ok');
  assert.deepStrictEqual(r.escritas, [{ c: '/ip/dhcp-server/network/add', a: ['=address=10.5.50.0/24', '=gateway=10.5.50.1', '=dns-server=10.5.50.1'] }]);
});

test('DNS do hotspot: rede existente com DNS externo e atualizada; allow-remote-requests so liga se estava desligado', async () => {
  const r = roteadorDhcp({ dnsRede: '8.8.8.8', allow: 'no' });
  const res = await garantirDnsDoHotspot({ ...ARGS_DNS, ...r });
  assert.strictEqual(res.status, 'ok');
  assert.deepStrictEqual(r.escritas.map((e) => e.c), ['/ip/dhcp-server/network/set', '/ip/dns/set']);
  assert.deepStrictEqual(r.escritas[0].a, ['=.id=*5', '=dns-server=10.5.50.1']);
  assert.deepStrictEqual(r.escritas[1].a, ['=allow-remote-requests=yes']);
});

test('DNS do hotspot: ja correto = nenhuma escrita; leitura do DNS do roteador vazia = aviso sem escrever', async () => {
  const certo = roteadorDhcp({ dnsRede: '10.5.50.1', allow: 'yes' });
  const a = await garantirDnsDoHotspot({ ...ARGS_DNS, ...certo });
  assert.strictEqual(a.status, 'ok');
  assert.strictEqual(certo.escritas.length, 0);
  const semLeitura = roteadorDhcp({ dnsRede: '10.5.50.1', semDns: true });
  const b = await garantirDnsDoHotspot({ ...ARGS_DNS, ...semLeitura });
  assert.strictEqual(b.status, 'aviso');
  assert.strictEqual(semLeitura.escritas.length, 0);
});

test('assistente usa garantirDnsDoHotspot e nao grava mais 8.8.8.8 como DNS do DHCP', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(src.includes('garantirDnsDoHotspot({ gateway, network, print: safePrint, write: safeWrite })'));
  assert.ok(!src.includes('`=dns-server=8.8.8.8`'));
  assert.ok(!src.includes('"=dns-server=8.8.8.8"'));
});

// ---- firewall da VPN nos roteadores ja instalados (varredura 2026-12) ----
function conexaoVpn({ ifaces, regras }) {
  const conn = conexaoFalsa();
  const orig = conn.write;
  conn.write = async (c, a = []) => {
    if (c === '/interface/print') { conn.chamadas.push({ caminho: c, args: a }); if (ifaces === 'falha') throw new Error('timeout'); return ifaces; }
    if (c === '/ip/firewall/filter/print') { conn.chamadas.push({ caminho: c, args: a }); if (regras === 'falha') throw new Error('timeout'); return regras; }
    return orig(c, a);
  };
  return conn;
}
const addsFirewall = (conn) => conn.chamadas.filter((c) => c.caminho === '/ip/firewall/filter/add').map((c) => c.args);

test('aplicarPadroes: roteador na VPN ganha o bloqueio dos outros peers (input e forward)', async () => {
  const conn = conexaoVpn({ ifaces: [{ name: 'ether1' }, { name: 'wg-hotspot' }], regras: [] });
  const r = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(r.ok, true);
  const adds = addsFirewall(conn);
  assert.strictEqual(adds.length, 2);
  assert.deepStrictEqual(adds[0], ['=chain=input', '=action=drop', '=in-interface=wg-hotspot', '=src-address=!10.8.0.1', '=comment=Bloqueia outros peers da VPN']);
  assert.ok(adds[1].includes('=chain=forward'));
});

test('aplicarPadroes: bloqueio da VPN nao repete, nao age sem wg-hotspot e leitura que falha nao escreve', async () => {
  let conn = conexaoVpn({ ifaces: [{ name: 'wg-hotspot' }], regras: [{ comment: 'Bloqueia outros peers da VPN' }, { comment: 'Bloqueia outros peers da VPN (forward)' }] });
  await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(addsFirewall(conn).length, 0);

  conn = conexaoVpn({ ifaces: [{ name: 'ether1' }], regras: [] });
  const semVpn = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(semVpn.ok, true);
  assert.strictEqual(addsFirewall(conn).length, 0);

  conn = conexaoVpn({ ifaces: [{ name: 'wg-hotspot' }], regras: 'falha' });
  const falhou = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(falhou.ok, false);
  assert.match(falhou.mensagem, /firewall VPN/);
  assert.strictEqual(addsFirewall(conn).length, 0);
});

// ---- bloqueio da gerencia do roteador para a rede do hotspot (varredura 2026-12) ----
function roteadorGerencia({ regras = [], leituraFalha = false } = {}) {
  const escritas = [];
  return {
    escritas,
    print: async (c) => (c === '/ip/firewall/filter/print' ? (leituraFalha ? null : regras) : []),
    write: async (c, a = []) => { escritas.push({ c, a }); return []; },
  };
}

test('bloqueio da gerencia: cria 1 regra input drop (21,22,23,8291,8728,8729) so para a rede do hotspot, no topo', async () => {
  const r = roteadorGerencia();
  const out = await configurarBloqueioGerencia({ network: '10.5.50.0/24', ...r });
  assert.strictEqual(out.status, 'ok');
  assert.strictEqual(r.escritas.length, 1);
  const a = r.escritas[0].a;
  assert.strictEqual(r.escritas[0].c, '/ip/firewall/filter/add');
  for (const x of ['=chain=input', '=action=drop', '=protocol=tcp', '=dst-port=21,22,23,8291,8728,8729', '=src-address=10.5.50.0/24', '=comment=apex-bloqueia-gerencia', '=place-before=0']) assert.ok(a.includes(x), x);
  assert.ok(!a.join(' ').includes('80,') && !/dst-port=[^ ]*\b(80|443)\b/.test(a.join(' ')));
});

test('bloqueio da gerencia: idempotente, normaliza IP do gateway para a rede e nao escreve sem leitura/rede/VPN', async () => {
  let r = roteadorGerencia({ regras: [{ comment: 'apex-bloqueia-gerencia' }, { comment: 'regra alheia' }] });
  await configurarBloqueioGerencia({ network: '10.5.50.0/24', ...r });
  assert.strictEqual(r.escritas.length, 0);

  r = roteadorGerencia();
  await configurarBloqueioGerencia({ network: '10.5.50.1/24', ...r });
  assert.ok(r.escritas[0].a.includes('=src-address=10.5.50.0/24'));

  r = roteadorGerencia({ leituraFalha: true });
  assert.strictEqual((await configurarBloqueioGerencia({ network: '10.5.50.0/24', ...r })).status, 'aviso');
  assert.strictEqual(r.escritas.length, 0);

  for (const rede of [undefined, 'lixo', '10.8.0.0/24', '10.8.0.5/16']) {
    r = roteadorGerencia();
    assert.strictEqual((await configurarBloqueioGerencia({ network: rede, ...r })).status, 'aviso', String(rede));
    assert.strictEqual(r.escritas.length, 0);
  }
});

test('aplicarPadroes: descobre a rede do hotspot (hotspot -> interface -> /ip address) e bloqueia a gerencia; ambiguidade nao escreve', async () => {
  const montar = ({ servers, enderecos, regras = [] }) => {
    const conn = conexaoFalsa();
    const orig = conn.write;
    conn.write = async (c, a = []) => {
      if (c === '/ip/hotspot/print') { conn.chamadas.push({ caminho: c, args: a }); return servers; }
      if (c === '/ip/address/print') { conn.chamadas.push({ caminho: c, args: a }); return enderecos; }
      if (c === '/ip/firewall/filter/print') { conn.chamadas.push({ caminho: c, args: a }); return regras; }
      return orig(c, a);
    };
    return conn;
  };
  let conn = montar({ servers: [{ '.id': '*1', interface: 'bridge-hotspot' }], enderecos: [{ interface: 'ether1', address: '192.168.1.2/24' }, { interface: 'bridge-hotspot', address: '10.5.50.1/23' }] });
  const r = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(r.ok, true);
  const adds = addsFirewall(conn);
  assert.strictEqual(adds.length, 1);
  assert.ok(adds[0].includes('=src-address=10.5.50.0/23'));
  assert.ok(adds[0].includes('=comment=apex-bloqueia-gerencia'));

  conn = montar({ servers: [{ '.id': '*1', interface: 'bridge-hotspot' }], enderecos: [{ interface: 'bridge-hotspot', address: '10.5.50.1/24' }, { interface: 'bridge-hotspot', address: '10.6.0.1/24' }] });
  const amb = await aplicarPadroesHotspot(MK, () => conn);
  assert.strictEqual(amb.ok, false);
  assert.match(amb.mensagem, /bloqueio gerencia/);
  assert.strictEqual(addsFirewall(conn).length, 0);
});

test('assistente chama o bloqueio da gerencia (sempre, idempotente)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/utils/hotspotSetup.js'), 'utf8');
  assert.ok(src.includes('configurarBloqueioGerencia({ network, print: safePrint, write: safeWrite })'));
});
