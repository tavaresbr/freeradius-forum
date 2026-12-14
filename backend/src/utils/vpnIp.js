"use strict";
// A VPN (wg-easy) usa a sub-rede 10.8.0.0/24 (ver `subNet` em wireguardController.getVpnStatus). Um IP dessa faixa
// so pode virar equipamento da empresa se for o IP de um peer DELA: senao uma empresa cadastraria o roteador
// (e o NAS/secret RADIUS) que pertence ao peer de outra, ja que o servidor alcanca todos pela mesma VPN.
const net = require("net");
const fs = require("fs");
const path = require("path");

// Mesma fonte que o painel edita (docker-compose do wg-easy). O wg-easy v14 usa WG_DEFAULT_ADDRESS=a.b.c.x (/24);
// sem a variavel (ou sem o arquivo) vale o padrao 10.8.0.0/24.
const COMPOSE_PATH = path.resolve(__dirname, "../../../infra/wireguard/docker-compose.yml");
const VPN_SUBREDE = { base: "10.8.0.0", prefixo: 24 };

let cache = { quando: 0, valor: VPN_SUBREDE };

function lerSubrede() {
  try {
    const m = fs.readFileSync(COMPOSE_PATH, "utf8").match(/WG_DEFAULT_ADDRESS\s*=\s*["']?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.x/i);
    if (m) {
      const base = `${m[1]}.${m[2]}.${m[3]}.0`;
      if (net.isIPv4(base)) return { base, prefixo: 24 };
    }
  } catch { /* sem o arquivo: padrao */ }
  return VPN_SUBREDE;
}

/** Sub-rede real da VPN (cache de 60 s), com fallback para 10.8.0.0/24. */
function subredeVpn() {
  if (Date.now() - cache.quando > 60000) cache = { quando: Date.now(), valor: lerSubrede() };
  return cache.valor;
}

function v4ParaInt(ip) {
  return ip.split(".").reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0) >>> 0;
}

function ipNaVpn(ip, subrede = subredeVpn()) {
  const v = String(ip || "").trim();
  if (net.isIPv4(v) === false) return false;
  const mascara = (0xffffffff << (32 - subrede.prefixo)) >>> 0;
  return ((v4ParaInt(v) & mascara) >>> 0) === ((v4ParaInt(subrede.base) & mascara) >>> 0);
}

/** @param {Array<{address?: string}>} peers peers da empresa (wg-easy) */
function ipEhDePeerDaEmpresa(ip, peers) {
  const alvo = String(ip || "").trim();
  return (peers || []).some((p) => String(p && p.address || "").split("/")[0].trim() === alvo);
}

module.exports = { ipNaVpn, ipEhDePeerDaEmpresa, subredeVpn, VPN_SUBREDE };
