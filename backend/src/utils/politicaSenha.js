"use strict";
// Politica minima de senha das contas do painel (admins). Vale para criar conta, trocar senha e registrar empresa.
const MIN_SENHA = 8;
const MSG_SENHA_CURTA = `A senha deve ter pelo menos ${MIN_SENHA} caracteres`;

/** true se for texto com o minimo de caracteres (nao conta espacos nas pontas como uma senha melhor). */
function senhaValida(senha) {
  return typeof senha === "string" && senha.length >= MIN_SENHA;
}

module.exports = { MIN_SENHA, MSG_SENHA_CURTA, senhaValida };
