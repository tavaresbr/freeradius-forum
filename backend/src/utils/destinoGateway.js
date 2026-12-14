"use strict";
// O admin da empresa informa o IP do equipamento e a URL do controller (Omada/UniFi) e e' o
// SERVIDOR que conecta neles. Sem checagem isso vira sondagem de servicos do proprio servidor
// (127.0.0.1, metadados da nuvem em 169.254.x, containers do Docker). Redes privadas comuns
// continuam aceitas: a VPN (10.8.0.x) e instalacoes locais usam esses enderecos de verdade.
const net = require("net");
const os = require("os");
const dns = require("dns").promises;

function v4ParaInt(ip) {
  const p = ip.split(".").map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

/** Expande IPv6 (aceita `::` e cauda IPv4) em 8 grupos numericos; null se nao for IPv6 valido. */
function v6Grupos(h) {
  if (net.isIP(h) !== 6) return null;
  let t = h.split("%")[0];
  const cauda = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(t);
  if (cauda) {
    const [a, b, c, d] = cauda.slice(1).map(Number);
    t = t.slice(0, cauda.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const [esq, dir] = t.split("::");
  const e = esq ? esq.split(":") : [];
  const d = dir === undefined ? [] : (dir ? dir.split(":") : []);
  const meio = dir === undefined ? [] : new Array(8 - e.length - d.length).fill("0");
  const g = [...e, ...meio, ...d].map((x) => parseInt(x, 16));
  return g.length === 8 && g.every((x) => Number.isInteger(x)) ? g : null;
}

/** IPv4 embutido em IPv6 (::ffff:a.b.c.d, ::ffff:7f00:1, ::a.b.c.d compativel, 64:ff9b::/96 NAT64): devolve o IPv4. */
function v4Embutido(g) {
  const v4 = (x, y) => `${x >> 8}.${x & 255}.${y >> 8}.${y & 255}`;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return v4(g[6], g[7]); // mapeado
  if (g.slice(0, 6).every((x) => x === 0) && (g[6] || g[7]) && !(g[6] === 0 && g[7] === 1)) return v4(g[6], g[7]); // compativel
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]); // NAT64
  return null;
}

function normalizar(ip) {
  let h = String(ip == null ? "" : ip).trim().toLowerCase().replace(/^\[|\]$/g, "");
  const g = v6Grupos(h);
  if (g) {
    const v4 = v4Embutido(g);
    if (v4) return v4;
    return g.map((x) => x.toString(16)).join(":"); // forma canonica completa (comparacoes e regex abaixo)
  }
  return h;
}

/** Enderecos do proprio servidor e sub-redes das pontes do Docker (docker0, br-*). */
function redesDoServidor(ifaces) {
  const proprios = new Set();
  const docker = [];
  for (const [nome, lista] of Object.entries(ifaces || {})) {
    for (const i of lista || []) {
      const end = normalizar(i.address);
      proprios.add(end);
      if (net.isIP(end) === 4 && /^(docker|br-)/.test(nome) && net.isIP(String(i.netmask)) === 4) {
        const mascara = v4ParaInt(i.netmask);
        docker.push({ base: (v4ParaInt(end) & mascara) >>> 0, mascara });
      }
    }
  }
  return { proprios, docker };
}

/** true = o servidor NAO deve conectar neste endereco (ou nao e' um IP). */
function ipBloqueado(ip, ifaces = os.networkInterfaces()) {
  const h = normalizar(ip);
  const versao = net.isIP(h);
  if (!versao) return true;
  const { proprios, docker } = redesDoServidor(ifaces);
  if (proprios.has(h)) return true;
  if (versao === 4) {
    const [a, b] = h.split(".").map(Number);
    if (a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254)) return true;
    const n = v4ParaInt(h);
    return docker.some((r) => ((n & r.mascara) >>> 0) === r.base);
  }
  // h ja vem expandido (8 grupos): ::, ::1, fe80::/10 (link-local) e ff00::/8 (multicast). fc00::/7 (ULA) segue aceito, como o IPv4 privado.
  return h === "0:0:0:0:0:0:0:0" || h === "0:0:0:0:0:0:0:1" || /^fe[89ab][0-9a-f]?:/.test(h) || /^ff[0-9a-f]{0,2}:/.test(h);
}

/** IP do equipamento: precisa ser um IP literal (vira `nas.nasname`) e nao pode ser do servidor. */
function ipGatewayValido(ip, ifaces) {
  return !ipBloqueado(ip, ifaces);
}

/**
 * URL/host do controller (aceita "host", "host:porta" ou URL http/https).
 * Resolve o nome e recusa se QUALQUER endereco for bloqueado.
 * @returns {Promise<{ok: boolean, motivo?: string}>}
 */
async function controllerPermitido(valor, { ifaces, lookup = dns.lookup } = {}) {
  const bruto = String(valor == null ? "" : valor).trim();
  if (!bruto) return { ok: false, motivo: "Informe o endereço do controller." };
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(bruto) ? bruto : `https://${bruto}`);
  } catch {
    return { ok: false, motivo: "Endereço do controller inválido." };
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) {
    return { ok: false, motivo: "Endereço do controller inválido (use http:// ou https://, sem usuário e senha)." };
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const recusa = { ok: false, motivo: "Endereço do controller não permitido (aponta para o próprio servidor)." };
  if (!host || host === "localhost" || host.endsWith(".localhost")) return recusa;
  if (net.isIP(host)) return ipBloqueado(host, ifaces) ? recusa : { ok: true };
  let enderecos;
  try {
    enderecos = await lookup(host, { all: true });
  } catch {
    return { ok: false, motivo: "Não foi possível resolver o endereço do controller. Confira o nome." };
  }
  if (!enderecos || !enderecos.length) return { ok: false, motivo: "Não foi possível resolver o endereço do controller. Confira o nome." };
  return enderecos.some((e) => ipBloqueado(e.address, ifaces)) ? recusa : { ok: true };
}

module.exports = { ipBloqueado, ipGatewayValido, controllerPermitido, normalizar };
