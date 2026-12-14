"use strict";
// Fabrica UNICA de conexoes RouterOS. A node-routeros emite `error` no objeto de conexao quando o
// socket cai DEPOIS do login (roteador reiniciou, VPN caiu, timeout); sem listener isso vira excecao
// nao tratada e o `uncaughtException` do server.js derrubava o painel inteiro. Aqui toda conexao nasce
// com o listener e carrega o patch do `!empty`. Modulo novo que fale com o roteador TEM que usar isto.
require("./routerosPatch");
const { RouterOSAPI } = require("node-routeros");

/** Cria a conexao (nao conecta). O listener de erro so registra: quem espera a promise ja recebe o erro. */
function criarConexao(opcoes, { RouterOSAPIClass = RouterOSAPI } = {}) {
  const conn = new RouterOSAPIClass(opcoes);
  if (conn && typeof conn.on === "function") {
    conn.on("error", (err) => {
      const motivo = err && (err.code || err.errno || err.message) ? String(err.code || err.errno || err.message) : "desconhecido";
      console.warn(`[routeros] erro de conexao com ${opcoes && opcoes.host ? opcoes.host : "roteador"}: ${motivo}`);
    });
  }
  return conn;
}

/** Fecha sem nunca lancar (conexao ja caida, nunca conectada). */
async function fecharConexao(conn) {
  if (!conn) return;
  try { await conn.close(); } catch (_) { /* ja fechada */ }
}

/**
 * Erro de socket vindo do RouterOS que NAO deve derrubar o processo (ver `uncaughtException` do server.js).
 * Reconhece pelo codigo de rede ou por stack dentro da node-routeros (o socket cru nao diz de quem e').
 */
const CODIGOS_SOCKET = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "ECONNABORTED"]);
function erroDeSocketRouterOS(err) {
  if (!err) return false;
  const stack = String(err.stack || "");
  if (stack.includes("node-routeros")) return true;
  const codigo = String(err.code || err.errno || "").toUpperCase();
  return CODIGOS_SOCKET.has(codigo);
}

module.exports = { criarConexao, fecharConexao, erroDeSocketRouterOS, CODIGOS_SOCKET };
