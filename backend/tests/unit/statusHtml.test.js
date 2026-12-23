// status.html do hotspot (GET /api/hotspot-status/:id): template do RouterOS com logo da empresa no lugar do icone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.resolve(__dirname, '../../server.js'), 'utf8');
const ini = src.indexOf('app.get("/api/hotspot-status/:mikrotikId"');
const a = src.indexOf('const html = `', ini) + 'const html = `'.length;
const tpl = src.slice(a, src.indexOf('`;', a));

test('template: blocos if/endif do RouterOS balanceados e so ASCII (acentos como entidade)', () => {
  const abre = (tpl.match(/\$\(if\b/g) || []).length;
  const fecha = (tpl.match(/\$\(endif\)/g) || []).length;
  assert.equal(abre, fecha);
  assert.ok(abre > 5);
  assert.ok(!/[^\x00-\x7f]/.test(tpl), 'caractere nao ASCII no template');
  assert.match(tpl, /Voc&ecirc; est&aacute; conectado/);
});

test('template: variaveis essenciais do RouterOS e botao de desconectar', () => {
  for (const v of ['$(uptime)', '$(session-time-left)', '$(bytes-out-nice)', '$(bytes-in-nice)', '$(ip)', '$(mac)', '$(link-logout)', '$(username)']) assert.ok(tpl.includes(v), v);
  assert.match(tpl, /\$\(if login-by-mac != 'yes'\)/);
  assert.ok(tpl.includes('${iconeHtml}'));
});

test('logo: so caminho /uploads/logos/<arquivo> da propria empresa vira <img> (senao icone de Wi-Fi)', () => {
  const m = /test\(caminho\)/.exec(src.slice(ini));
  assert.ok(m, 'validacao do caminho da logo ausente');
  const re = /\/\^\\\/uploads\\\/logos\\\/\[A-Za-z0-9\._-\]\+\$\//.exec(src.slice(ini));
  assert.ok(re, 'regex do caminho');
  const rx = /^\/uploads\/logos\/[A-Za-z0-9._-]+$/;
  assert.ok(rx.test('/uploads/logos/empresa-1-logo-123.png'));
  for (const ruim of ['//evil.com/x.png', '/uploads/logos/../../x', 'https://x/y.png', '/uploads/logos/a b.png', '/uploads/logos/"onerror=x']) assert.ok(!rx.test(ruim), ruim);
});

test('acesso gratis do PIX: a pagina de status leva o cliente de volta ao pagamento (1 vez) e tem botao', () => {
  assert.match(tpl, /function retomaPix\(\)/);
  assert.match(tpl, /indexOf\('pixfree_'\) === -1/); // so para o usuario do acesso temporario
  assert.match(tpl, /sessionStorage\.getItem\('retomou_pix'\)/); // sem laco: so 1 vez por aba
  assert.match(tpl, /onload="ajustaUsuario\(\);retomaPix\(\);/);
  assert.ok(tpl.includes('id="retomar"'));
  assert.ok(tpl.includes('${urlRetomar}'));
  assert.match(src, /\/retomar\?mikrotik_id=\$\{midRetomar\}&mac=\$\(mac\)&ip=\$\(ip\)/);
});
