"use strict";
// A VPN (wg-easy) usa a sub-rede 10.8.0.0/24 (ver `subNet` em wireguardController.getVpnStatus). Um IP dessa faixa
// so pode virar equipamento da empresa se for o IP de um peer DELA: senao uma empresa cadastraria o roteador
// (e o NAS/secret RADIUS) que pertence ao peer de outra, ja que o servidor alcanca todos pela mesma VPN.
const net = require("net");

const VPN_SUBREDE = { base: "10.8.0.0", prefixo: 24 };

function v4ParaInt(ip) {
  return ip.split(".").reduce((a, o) => ((a << 8) | Number(o)) >>> 0, 0) >>> 0;
}

function ipNaVpn(ip) {
  const v = String(ip || "").trim();
  if (net.isIPv4(v) === false) return false;
  const mascara = (0xffffffff << (32 - VPN_SUBREDE.prefixo)) >>> 0;
  return ((v4ParaInt(v) & mascara) >>> 0) === ((v4ParaInt(VPN_SUBREDE.base) & mascara) >>> 0);
}

/** @param {Array<{address?: string}>} peers peers da empresa (wg-easy) */
function ipEhDePeerDaEmpresa(ip, peers) {
  const alvo = String(ip || "").trim();
  return (peers || []).some((p) => String(p && p.address || "").split("/")[0].trim() === alvo);
}

module.exports = { ipNaVpn, ipEhDePeerDaEmpresa, VPN_SUBREDE };
