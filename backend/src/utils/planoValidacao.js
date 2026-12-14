"use strict";
// Validacao do corpo de criar/atualizar plano. `velocidade_*` entra direto no Mikrotik-Rate-Limit
// ("{up}M/{down}M") do radreply e no perfil do roteador: so numero positivo, nunca texto livre.

const naoVazio = (v) => v !== undefined && v !== null && v !== "";

function inteiro(v) {
  if (typeof v === "number") return Number.isInteger(v) ? v : NaN;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

function decimal(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : NaN;
  if (typeof v === "string" && /^\d+(\.\d+)?$/.test(v.trim())) return Number(v.trim());
  return NaN;
}

/** @returns {{erro: string} | {dados: {nome, valor, duracao_minutos, velocidade_down, velocidade_up, shared_users}}} */
function validarPlano(body) {
  const b = body || {};
  const nome = typeof b.nome === "string" ? b.nome.trim() : "";
  if (!nome || nome.length > 100) return { erro: "Nome do plano inválido (1 a 100 caracteres)." };

  const valor = inteiro(b.valor);
  if (!(valor >= 0) || valor > 100000000) return { erro: "Valor inválido: informe um número inteiro de centavos maior ou igual a zero." };

  const duracao = inteiro(b.duracao_minutos);
  if (!(duracao >= 1 && duracao <= 525600)) return { erro: "Duração inválida: informe de 1 a 525600 minutos." };

  const down = decimal(b.velocidade_down);
  const up = decimal(b.velocidade_up);
  if (!(down > 0 && down <= 10000)) return { erro: "Velocidade de download inválida: informe um número maior que 0 e até 10000 (Mbps)." };
  if (!(up > 0 && up <= 10000)) return { erro: "Velocidade de upload inválida: informe um número maior que 0 e até 10000 (Mbps)." };

  let shared = null;
  if (naoVazio(b.shared_users)) {
    shared = inteiro(b.shared_users);
    if (!(shared >= 1 && shared <= 1000)) return { erro: "Usuários simultâneos inválido: informe um inteiro maior ou igual a 1." };
  }

  return { dados: { nome, valor, duracao_minutos: duracao, velocidade_down: down, velocidade_up: up, shared_users: shared } };
}

module.exports = { validarPlano };
