"use strict";
// Lead de uma conversa de WhatsApp que PODE ter dados pessoais entregues pelo bot (saldo, pagamento, link com cadastro).
// O lead da conversa e' achado tambem pelo TELEFONE (webhook), e o telefone de um cadastro nao prova que quem esta no
// chat e' o titular do CPF: quem cadastrou o CPF de outra pessoa com o proprio numero veria o saldo/pagamento dela.
// Por isso so vale quando o CPF e' CONFIRMADO por pagamento/importacao (`leadUtils.cpfConfirmado`, mesma regra das travas
// de titularidade). Usado pelo chatbot de menu e pelo atendente por IA. Limite: `cpfConfirmado` devolve true em erro de
// banco (lado seguro das travas de CPF). Requires tardios de proposito (testes trocam o db/leadUtils por stubs).

const soDigitos = (v) => String(v || "").replace(/\D/g, "");

/** { id, cpf } do lead da conversa, ou null (sem lead / de outra empresa). */
async function leadDaConversa(empresaId, conv) {
  if (!conv || !conv.lead_id) return null;
  const db = require("../../db");
  const [[l]] = await db.query("SELECT id, cpf FROM leads WHERE id = ? AND empresa_id = ?", [conv.lead_id, empresaId]);
  return l || null;
}

/** O lead da conversa so quando o CPF dele esta confirmado; senao null. */
async function leadAutorizadoDaConversa(empresaId, conv) {
  const lead = await leadDaConversa(empresaId, conv);
  const cpf = soDigitos(lead && lead.cpf);
  if (!lead || cpf.length !== 11) return null;
  const { cpfConfirmado } = require("./leadUtils");
  return (await cpfConfirmado(cpf, empresaId)) ? lead : null;
}

module.exports = { leadDaConversa, leadAutorizadoDaConversa };
