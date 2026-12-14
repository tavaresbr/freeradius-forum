"use strict";
// Limites do plano (equipamentos, admins, portais) sem corrida: "checar + inserir" ficava em dois passos,
// entao varios pedidos simultaneos passavam todos pela checagem e estouravam o limite.
// Duas camadas: (1) trava em memoria por empresa+tipo serializando checar+inserir neste processo;
// (2) reconferencia depois do INSERT (cobre varios processos PM2): se passou do limite, desfaz a linha.
const assinatura = require("./assinatura");

const filas = new Map();

/** Executa `fn` em fila por chave (mutex). Sempre libera, mesmo se `fn` lancar. */
async function comTrava(chave, fn) {
  const anterior = filas.get(chave) || Promise.resolve();
  let liberar;
  const atual = new Promise((resolve) => { liberar = resolve; });
  const fila = anterior.then(() => atual);
  filas.set(chave, fila);
  await anterior;
  try {
    return await fn();
  } finally {
    liberar();
    if (filas.get(chave) === fila) filas.delete(chave);
  }
}

/**
 * @param {number} empresaId
 * @param {"equipamentos"|"admins"|"portais"} tipo
 * @param {{inserir: () => Promise<any>, desfazer: (resultado:any) => Promise<void>}} acoes
 * @returns {Promise<{ok:true, resultado:any} | {ok:false, status:number, mensagem:string}>}
 */
async function criarComLimite(empresaId, tipo, { inserir, desfazer }) {
  return comTrava(`${empresaId}:${tipo}`, async () => {
    const lim = await assinatura.checarLimiteSeguro(empresaId, tipo);
    if (!lim.ok) return { ok: false, status: lim.status || 403, mensagem: lim.mensagem };
    const resultado = await inserir();
    if (typeof assinatura.excedeuLimite === "function" && (await assinatura.excedeuLimite(empresaId, tipo))) {
      try { await desfazer(resultado); } catch (err) { console.error("[limitePlano] falha ao desfazer:", err.message); }
      const rec = await assinatura.checarLimiteSeguro(empresaId, tipo).catch(() => ({}));
      return { ok: false, status: 403, mensagem: rec.mensagem || "Limite do plano atingido. Faça upgrade da assinatura." };
    }
    return { ok: true, resultado };
  });
}

module.exports = { comTrava, criarComLimite };
