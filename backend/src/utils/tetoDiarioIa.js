"use strict";
// Teto de seguranca de respostas AUTOMATICAS da IA por empresa por dia, valido mesmo com plano ilimitado
// (`ia_respostas_mes` NULL): a IA gera custo para a plataforma e um loop/abuso nao pode drenar a conta. Contagem em
// memoria do processo (zera no restart do PM2; o limite mensal do plano continua no banco, em `ia_uso`).
// IA_TETO_DIA_EMPRESA (padrao 500; valor invalido volta ao padrao).
const PADRAO = 500;
const usoDia = new Map(); // `${empresaId}|AAAA-MM-DD` -> respostas

const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
function teto() {
  const n = parseInt(process.env.IA_TETO_DIA_EMPRESA, 10);
  return Number.isFinite(n) && n > 0 ? n : PADRAO;
}
function podar(dia) {
  for (const k of usoDia.keys()) if (!k.endsWith(`|${dia}`)) usoDia.delete(k);
}

/** Reserva 1 resposta no dia. false = teto do dia atingido (entregar a um humano). */
function reservar(empresaId) {
  const dia = hoje();
  podar(dia);
  const k = `${empresaId}|${dia}`;
  const atual = usoDia.get(k) || 0;
  if (atual >= teto()) return false;
  usoDia.set(k, atual + 1);
  return true;
}

/** Devolve a reserva quando a resposta nao saiu. */
function devolver(empresaId) {
  const k = `${empresaId}|${hoje()}`;
  const atual = usoDia.get(k) || 0;
  if (atual > 0) usoDia.set(k, atual - 1);
}

module.exports = { reservar, devolver, teto, PADRAO, _usoDia: usoDia };
