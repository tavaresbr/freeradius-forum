/**
 * Remocao de acesso quando um pagamento aprovado e estornado/contestado (webhook do MP).
 * Mesma cautela do job verificaExpiracoes (que nao e' alterado): so remove MikroTik/RADIUS se o cliente
 * NAO tem outro pagamento `approved` vigente (mesma empresa, mesmo CPF ou, sem CPF, mesmo MAC).
 * Diferente da expiracao, NAO poupa quem ainda tem saldo: no estorno o saldo restante e' justamente o que foi
 * devolvido (`verificarSaldo: true` liga a checagem do job).
 */
const db = require("../../db");
const { verificarSaldoRadius } = require("./leadUtils");
const { nomesPossiveis } = require("./usernameRadius");

const soDigitos = (v) => String(v || "").replace(/\D/g, "");

async function temOutroVigente(p) {
  const cpf = soDigitos(p.cpf);
  const porCpf = cpf.length > 0;
  const [rows] = await db.query(
    `SELECT id FROM pagamentos
      WHERE empresa_id = ? AND status = 'approved' AND id <> ?
        AND (expira_em IS NULL OR expira_em > NOW())
        AND ${porCpf ? "REPLACE(REPLACE(REPLACE(cpf,'.',''),'-',''),' ','') = ?" : "mac = ?"}
      LIMIT 1`,
    [p.empresa_id, p.id, porCpf ? cpf : p.mac]
  );
  return rows.length > 0;
}

async function algumComSaldo(p) {
  const cpf = soDigitos(p.cpf);
  const nomes = new Set([...(cpf ? nomesPossiveis(p.empresa_id, cpf) : []), ...nomesPossiveis(p.empresa_id, p.mac)]);
  const [vistos] = await db.query(
    `SELECT DISTINCT rc.username FROM radcheck rc
       JOIN radacct ra ON ra.username = rc.username
      WHERE ra.callingstationid = ?`,
    [p.mac]
  );
  for (const v of vistos) nomes.add(v.username);
  for (const username of nomes) {
    const saldo = await verificarSaldoRadius(username);
    if (saldo && saldo.existe && saldo.temSaldo) return true;
  }
  return false;
}

/** Devolve `true` se o acesso foi removido, `false` se foi poupado (outro pagamento aprovado vigente do mesmo cliente). */
async function removerAcessoSeSemOutroPagamento(p, removerPorMac, { verificarSaldo = false } = {}) {
  if (!p || !p.mac || !p.empresa_id) return false;
  if (await temOutroVigente(p)) return false;
  if (verificarSaldo && (await algumComSaldo(p))) return false;
  await removerPorMac(p.mac, true, p.empresa_id);
  return true;
}

module.exports = { removerAcessoSeSemOutroPagamento, temOutroVigente, algumComSaldo };
