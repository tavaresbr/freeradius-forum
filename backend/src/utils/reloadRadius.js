"use strict";
// O FreeRADIUS so le a tabela `nas` ao iniciar, entao cada mudanca de equipamento pedia
// `systemctl restart freeradius`. Cada restart derruba as autenticacoes em andamento: sem limite,
// um admin (ou um script) cadastrando/editando em rajada deixava o Wi-Fi de TODAS as empresas
// instavel. Aqui os pedidos sao coalescidos: uma execucao por vez, no maximo 1 a cada `janelaMs`,
// e o pedido que chegou durante a janela roda uma unica vez no fim dela.
// Duas garantias extras: (1) se o `systemctl restart` falhar, tenta de novo UMA vez depois de `retryMs`;
// (2) se o processo for encerrar (SIGTERM/SIGINT/beforeExit) com restart pendente, executa o pendente antes
// de sair (`descarregar`, sincrono e curto) para um NAS recem-cadastrado nao ficar sem RADIUS.
const { exec, spawnSync } = require("child_process");

function criarReloader({ executar, executarSync = null, janelaMs = 30000, retryMs = 30000, agora = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let ultimo = -Infinity;
  let executando = false;
  let pendente = false;
  let timer = null;
  let tentativa = 0; // 0 = normal; 1 = ja esta na repeticao depois de uma falha
  let esperaRetry = false;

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
      .then(() => { tentativa = 0; })
      .catch((err) => {
        console.error("⚠️ Erro ao reiniciar FreeRADIUS:", err && err.message);
        if (tentativa === 0) { tentativa = 1; pendente = true; esperaRetry = true; } else { tentativa = 0; }
      })
      .finally(() => {
        executando = false;
        const retry = esperaRetry;
        esperaRetry = false;
        if (pendente) agendar(retry ? retryMs : ultimo + janelaMs - agora());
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

  /** Saida do processo: se ha restart pendente (ou agendado), executa agora, de forma sincrona. Nunca lanca. */
  function descarregar() {
    if (!pendente) return false;
    if (timer) { clearTimer(timer); timer = null; }
    pendente = false;
    if (typeof executarSync !== "function") return false;
    try { executarSync(); return true; } catch (err) { console.error("⚠️ Erro ao reiniciar FreeRADIUS na saida:", err && err.message); return false; }
  }

  return { pedir, cancelar, descarregar, _estado: () => ({ executando, pendente, ultimo, tentativa }) };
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

function reiniciarFreeRADIUSSync() {
  const r = spawnSync("systemctl", ["restart", "freeradius"], { timeout: 20000, stdio: "ignore" });
  if (r.error || r.status !== 0) throw r.error || new Error(`systemctl saiu com ${r.status}`);
}

const reloader = criarReloader({ executar: reiniciarFreeRADIUS, executarSync: reiniciarFreeRADIUSSync });

// Handlers registrados UMA vez (so para o reloader do processo; os de teste nao entram). Depois de executar o
// pendente o sinal e' reenviado, para o processo encerrar como antes (registrar listener tira o encerramento padrao).
let saidaInstalada = false;
function instalarSaida(r) {
  if (saidaInstalada) return;
  saidaInstalada = true;
  for (const sinal of ["SIGTERM", "SIGINT"]) {
    const h = () => {
      r.descarregar();
      process.removeListener(sinal, h);
      if (process.listenerCount(sinal) === 0) process.kill(process.pid, sinal);
    };
    process.on(sinal, h);
  }
  process.on("beforeExit", () => { r.descarregar(); });
}
if (process.env.NODE_ENV !== "test" && !process.env.NODE_TEST_CONTEXT) instalarSaida(reloader);

module.exports = { criarReloader, instalarSaida, reloadFreeRADIUS: reloader.pedir };
