"use strict";
// Mascara de dados pessoais nas listagens para quem NAO e Administrador (sem `configuracoes`).
// Evita extrair a base inteira (CPF/CNPJ/RG/nascimento/endereco) por paginacao.
const { temPermissaoModulo } = require("./permissaoAdmin");

const soDigitos = (v) => String(v == null ? "" : v).replace(/\D/g, "");

function mascararCpf(v) {
  if (v == null || v === "") return v;
  const d = soDigitos(v);
  if (d.length !== 11) return "***";
  return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
}

function mascararCnpj(v) {
  if (v == null || v === "") return v;
  const d = soDigitos(v);
  if (d.length !== 14) return "***";
  return `**.***.***/****-${d.slice(12)}`;
}

// RG: so os 2 ultimos caracteres
function mascararRg(v) {
  if (v == null || v === "") return v;
  const s = String(v).replace(/\s/g, "");
  return `${"*".repeat(Math.max(s.length - 2, 3))}${s.slice(-2)}`;
}

// Data de nascimento: so o ano (Date, 'AAAA-MM-DD' ou 'DD/MM/AAAA')
function mascararNascimento(v) {
  if (v == null || v === "") return v;
  let ano = null;
  if (v instanceof Date) ano = v.getFullYear();
  else {
    const m = String(v).match(/(\d{4})/);
    ano = m ? m[1] : null;
  }
  return ano ? `**/**/${ano}` : "**/**/****";
}

// Valor ja mascarado vindo do formulario (nunca deve ser gravado)
const estaMascarado = (v) => typeof v === "string" && v.includes("*");

const CAMPOS_ENDERECO_OCULTOS = ["logradouro", "numero", "complemento", "cep"];

/** Aplica a mascara numa linha de lead (copia). Campos de endereco detalhado saem como null. */
function mascararLead(row) {
  if (!row || typeof row !== "object") return row;
  const r = { ...row };
  if ("cpf" in r) r.cpf = mascararCpf(r.cpf);
  if ("cnpj" in r) r.cnpj = mascararCnpj(r.cnpj);
  if ("rg" in r) r.rg = mascararRg(r.rg);
  if ("data_nascimento" in r) r.data_nascimento = mascararNascimento(r.data_nascimento);
  for (const k of CAMPOS_ENDERECO_OCULTOS) if (k in r) r[k] = null;
  return r;
}

/** Administrador (configuracoes) ou super_admin ve tudo; erro de banco = mascara (fail-closed). */
async function veDadosCompletos(req) {
  return temPermissaoModulo(req, "configuracoes", "ver");
}

module.exports = {
  mascararCpf, mascararCnpj, mascararRg, mascararNascimento, mascararLead,
  estaMascarado, veDadosCompletos, CAMPOS_ENDERECO_OCULTOS,
};
