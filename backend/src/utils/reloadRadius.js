"use strict";
// O FreeRADIUS so le a tabela `nas` ao iniciar, entao cada mudanca de equipamento pedia
// `systemctl restart freeradius`. Cada restart derruba as autenticacoes em andamento: sem limite,
// um admin (ou um script) cadastrando/editando em rajada deixava o Wi-Fi de TODAS as empresas
// instavel. Aqui os pedidos sao coalescidos: uma execucao por vez, no maximo 1 a cada `janelaMs`,
// e o pedido que chegou durante a janela roda uma unica vez no fim dela.
const { exec } = require("child_process");

function criarReloader({ executar, janelaMs = 30000, agora = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let ultimo = -Infinity;
  let executando = false;
  let pendente = false;
  let timer = null;

  function agendar(ms) {
    if (timer) return;
    timer = setTimer(() => {
      timer = null;
      if (!executando && pendente) iniciar();
    }, Math.max(0, ms));
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  function iniciar() {
    executando = true;
    pendente = false;
    ultimo = agora();
    let execucao;
    try { execucao = Promise.resolve(executar()); } catch (err) { execucao = Promise.reject(err); }
    execucao
      .catch((err) => console.error("⚠️ Erro ao reiniciar FreeRADIUS:", err && err.message))
      .finally(() => {
        executando = false;
        if (pendente) agendar(ultimo + janelaMs - agora());
      });
  }

  /** Pede um restart (nunca lanca, nunca bloqueia). */
  function pedir() {
    if (executando) { pendente = true; return; }
    const espera = ultimo + janelaMs - agora();
    if (espera > 0) { pendente = true; agendar(espera); return; }
    iniciar();
  }

  function cancelar() { if (timer) { clearTimer(timer); timer = null; } pendente = false; }

  return { pedir, cancelar, _estado: () => ({ executando, pendente, ultimo }) };
}

function reiniciarFreeRADIUS() {
  return new Promise((resolve, reject) => {
    exec("systemctl restart freeradius", (err) => {
      if (err) return reject(err);
      console.log("✅ FreeRADIUS recarregado com novos NAS clients.");
      resolve();
    });
  });
}

const reloader = criarReloader({ executar: reiniciarFreeRADIUS });

module.exports = { criarReloader, reloadFreeRADIUS: reloader.pedir };
