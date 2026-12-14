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
 * So reconhece quando o stack passa pela node-routeros E (codigo de rede OU mensagem do `!empty`/UNKNOWNREPLY).
 */
const CODIGOS_SOCKET = new Set(["ECONNRESET", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "ENOTFOUND", "EAI_AGAIN", "ECONNABORTED"]);
// `errno` das RosException da node-routeros (roteador mudo, login recusado, stream/conexao fechados). So contam com
// o stack da lib (checado abaixo): um roteador que nao responde (SOCKTMOUT) nao pode derrubar o processo.
const ERRNO_ROSEXCEPTION = new Set(["SOCKTMOUT", "CANTLOGIN", "STREAMCLOSD", "ALRDYCLOSNG", "ALRDYCONNECTING", "ALRDYSTREAMING", "CANTWRTWHLSTRMG", "UNREGISTEREDTAG", "REFNOTFND"]);
function erroDeSocketRouterOS(err) {
  if (!err) return false;
  // So vale se o erro nasceu DENTRO da node-routeros: um ECONNREFUSED do MySQL (ou de qualquer outro
  // socket) nao pode ser engolido, o processo precisa reiniciar (PM2).
  const stack = String(err.stack || "");
  if (!stack.includes("node-routeros")) return false;
  const codigo = String(err.code || err.errno || "").toUpperCase();
  if (CODIGOS_SOCKET.has(codigo) || ERRNO_ROSEXCEPTION.has(codigo)) return true;
  return erroEmptyRouterOS(err);
}

/** Resposta `!empty` do RouterOS 7 que a node-routeros nao conhece (UNKNOWNREPLY). */
function erroEmptyRouterOS(err) {
  if (!err) return false;
  if (String(err.errno || err.code || "") === "UNKNOWNREPLY") return true;
  return !!(err.message && String(err.message).includes("!empty"));
}

module.exports = { ERRNO_ROSEXCEPTION, criarConexao, fecharConexao, erroDeSocketRouterOS, erroEmptyRouterOS, CODIGOS_SOCKET };
