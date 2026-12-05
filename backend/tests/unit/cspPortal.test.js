const test = require('node:test');
const assert = require('node:assert');
const { cspPortalCustom } = require('../../src/utils/cspPortal');

test('portal customizado: CSP com sandbox e SEM allow-same-origin (nao le o token do painel)', () => {
  const csp = cspPortalCustom({});
  const sandbox = csp.split(';')[0];
  assert.match(sandbox, /^sandbox /);
  assert.ok(sandbox.includes('allow-scripts'));
  assert.ok(sandbox.includes('allow-forms'));
  assert.ok(!csp.includes('allow-same-origin'));
  assert.ok(!csp.includes('allow-top-navigation'));
  assert.ok(csp.includes("frame-ancestors 'none'"));
});

test('portal customizado: PORTAL_CUSTOM_SANDBOX=0 desliga o sandbox e mantem o resto', () => {
  const csp = cspPortalCustom({ PORTAL_CUSTOM_SANDBOX: '0' });
  assert.ok(!csp.includes('sandbox'));
  assert.ok(csp.includes("script-src 'self' 'unsafe-inline' https:"));
  assert.match(cspPortalCustom({ PORTAL_CUSTOM_SANDBOX: '1' }), /^sandbox /);
});
