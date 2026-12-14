"use strict";
// Classificacao de falhas de envio da Evolution para os jobs que reservam antes de enviar (pos-compra, renovacao,
// aviso de expiracao, assinaturas). Devolver a reserva (e reenviar) so e' seguro quando a mensagem CERTAMENTE nao saiu;
// em timeout ou 5xx ela pode ter sido entregue e reenviar duplica a mensagem ao cliente.

// Conexao recusada/inexistente: a requisicao nem chegou ao servidor.
const NAO_ENVIOU = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "EAI_AGAIN", "ECONNRESET"]);

/**
 * true = a mensagem certamente NAO foi enviada (pode devolver a reserva e tentar de novo);
 * false = incerto (timeout, 5xx, erro sem codigo conhecido do axios): mantenha a reserva.
 * Erro que nao veio do axios (chave ausente, telefone vazio, instancia/numero invalido, banco) aconteceu ANTES da
 * chamada HTTP, entao tambem e' "nao enviou".
 */
function envioCertamenteFalhou(err) {
  if (!err) return false;
  const status = Number(err.response && err.response.status);
  if (err.response) return status >= 400 && status < 500 && status !== 408; // 4xx = recusou; 408 e 5xx = incerto
  const codigo = String(err.code || "").toUpperCase();
  if (NAO_ENVIOU.has(codigo)) return true; // ECONNRESET sem resposta HTTP: tratado como nao enviado
  if (codigo === "ECONNABORTED" || codigo === "ETIMEDOUT" || codigo === "ESOCKETTIMEDOUT" || codigo === "EPIPE") return false;
  if (err.isAxiosError || err.request) return false; // falha de rede sem codigo conhecido: incerto
  return true; // erro local antes da requisicao
}

/**
 * Contador de falhas por chave em memoria, com teto de tamanho (descarta as mais antigas) e validade, para o Map
 * `tentativas` dos jobs nao crescer sem limite.
 */
function criarContadorTentativas({ max = 5000, validadeMs = 24 * 3600 * 1000, agora = Date.now } = {}) {
  const mapa = new Map(); // chave -> { n, em }
  function podar() {
    const limite = agora() - validadeMs;
    for (const [k, v] of mapa) { if (v.em < limite) mapa.delete(k); else break; } // ordem de insercao = mais antigas primeiro
    while (mapa.size > max) mapa.delete(mapa.keys().next().value);
  }
  return {
    /** Soma 1 falha e devolve o total da chave. */
    incrementar(chave) {
      const atual = mapa.get(chave);
      mapa.delete(chave); // reinsere no fim (mais recente)
      const n = (atual ? atual.n : 0) + 1;
      mapa.set(chave, { n, em: agora() });
      podar();
      return n;
    },
    /** Envio deu certo (ou desistiu): esquece a chave. */
    limpar(chave) { mapa.delete(chave); },
    tamanho: () => mapa.size,
    _mapa: mapa,
  };
}

module.exports = { envioCertamenteFalhou, criarContadorTentativas, NAO_ENVIOU };
