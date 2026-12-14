"use strict";
// Trava de execucao unica de um job (substitui o `emExecucao` solto) com watchdog: se uma rodada travar (socket que
// nunca responde, promise perdida), a trava presa ha mais de `maxMs` e' liberada e a proxima rodada entra. Sem isso um
// unico travamento paralisava o job ate reiniciar o PM2. Sempre use `soltar()` no `finally`.

/** @param {string} nome rotulo do job (log)  @param {number} maxMs tempo maximo que uma rodada pode ficar presa */
function criarTrava(nome, maxMs, { agora = Date.now } = {}) {
  let desde = null;
  let geracao = 0;
  return {
    /** true = pode rodar (trava tomada); false = outra rodada ainda esta em execucao. Devolve a geracao em `ultima`. */
    tentar() {
      if (desde !== null) {
        const idade = agora() - desde;
        if (idade <= maxMs) return false;
        console.warn(`[job] trava de ${nome} presa ha ${Math.round(idade / 1000)}s, liberando`);
      }
      desde = agora();
      geracao++;
      this.ultima = geracao;
      return true;
    },
    /** Solta a trava. Com `geracao` (valor de `ultima` na tomada) so solta se a rodada ainda e' a dona: uma rodada
     *  antiga que acorda depois do watchdog nao pode liberar a trava da rodada nova. */
    soltar(minhaGeracao) {
      if (minhaGeracao !== undefined && minhaGeracao !== geracao) return;
      desde = null;
    },
    /** Renova a trava (reinicia o relogio do watchdog) enquanto a rodada ainda trabalha; so vale para a dona atual. */
    renovar(minhaGeracao) {
      if (desde === null || (minhaGeracao !== undefined && minhaGeracao !== geracao)) return false;
      desde = agora();
      return true;
    },
    ocupada: () => desde !== null,
    ultima: 0,
  };
}

module.exports = { criarTrava };
