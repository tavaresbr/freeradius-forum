/**
 * Remocao de acesso quando um pagamento aprovado e estornado/contestado (webhook do MP).
 * Mesma cautela do job verificaExpiracoes (que nao e' alterado): so remove MikroTik/RADIUS se o cliente
 * NAO tem outro pagamento `approved` vigente (mesma empresa, mesmo CPF ou, sem CPF, mesmo MAC).
 * Diferente da expiracao, NAO poupa quem ainda tem saldo: no estorno o saldo restante e' justamente o que foi
 * devolvido (`verificarSaldo: true` liga a checagem do job).
 */
const db = require("../../db");
const { verificarSaldoRadius } = require("./leadUtils");
const { nomesPossiveis, resolverUsername } = require("./usernameRadius");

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

/** Username real (mesma regra do liberarUsuario: CPF ou MAC, prefixado por empresa; antigo so se for dela). */
async function usernameDoPagamento(p) {
  const cpf = soDigitos(p.cpf);
  return resolverUsername(p.empresa_id, cpf || p.mac);
}

/**
 * Remove SO o acesso do username derivado do pagamento (nunca o de outros CPFs do mesmo aparelho).
 * Devolve `true` se removeu, `false` se poupou (outro pagamento aprovado vigente, ou sem dados).
 * O 2o parametro (remocao por MAC) e' ignorado e mantido so por compatibilidade de chamada.
 */
async function removerAcessoSeSemOutroPagamento(p, _removerPorMac, { verificarSaldo = false } = {}) {
  if (!p || !p.mac || !p.empresa_id) return false;
  if (await temOutroVigente(p)) return false;
  let username;
  try {
    username = await usernameDoPagamento(p);
  } catch (err) {
    console.warn("[revogarAcesso] username invalido, nada removido:", err.message);
    return false;
  }
  if (!username) return false;
  if (verificarSaldo) {
    const saldo = await verificarSaldoRadius(username);
    if (saldo && saldo.existe && saldo.temSaldo) return false;
  }

  // Acha a sessao ANTES de apagar radius_users (a busca usa-o para resolver a empresa em Omada/UniFi).
  let sessao = null;
  try {
    sessao = await require("./sessaoAtiva").buscarSessaoAtiva(username, p.empresa_id);
  } catch (err) {
    console.warn("[revogarAcesso] busca da sessao falhou:", err.message);
  }

  await db.query("DELETE FROM radcheck WHERE username = ?", [username]);
  await db.query("DELETE FROM radreply WHERE username = ?", [username]);
  await db.query("DELETE FROM radusergroup WHERE username = ?", [username]);
  await db.query("DELETE FROM radius_users WHERE username = ? AND empresa_id = ?", [username, p.empresa_id]);

  if (sessao) {
    try {
      await require("./sessaoAtiva").desconectarSessao({ sessao, username, empresaId: p.empresa_id });
    } catch (err) {
      console.warn("[revogarAcesso] desconexao falhou (acesso ja revogado):", err.message);
    }
  }
  return true;
}

module.exports = { removerAcessoSeSemOutroPagamento, temOutroVigente, algumComSaldo, usernameDoPagamento };
