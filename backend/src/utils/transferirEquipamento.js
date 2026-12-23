"use strict";
// Transferencia de um equipamento (tabela mikrotiks) de uma empresa para outra. So o dono da plataforma usa
// (rota POST /api/mikrotiks/:id/transferir). O que acompanha o equipamento e o que fica para tras:
//  - vai: mikrotiks.empresa_id, o NAS (nas.empresa_id), o peer da VPN (se o IP do equipamento e' o de um peer) e
//    um "Plano 60 minutos" gratis novo na empresa de destino;
//  - portal_id e' zerado (o portal e' da empresa de origem; o destino escolhe outro, opcional);
//  - planos da origem presos a este equipamento ficam "sem equipamento" (historico de pagamentos preservado);
//  - vouchers DISPONIVEIS deste equipamento sao cancelados (usados continuam como historico);
//  - ficam na origem: leads, pagamentos, connection_logs (Marco Civil) e o radacct (historico nao e' reescrito);
//    as telas por NAS-IP so atribuem ao destino as sessoes iniciadas depois de mikrotiks.transferido_em (nasTransferido).
const db = require("../../db");
const { criarComLimite } = require("./limitePlano");
const { criarPlanoPadraoEquipamento } = require("./empresaSetup");
const { ipNaVpn } = require("./vpnIp");
const { temColuna } = require("./schemaCache");

const tabelaOuColunaAusente = (e) => e && (e.code === "ER_NO_SUCH_TABLE" || e.code === "ER_BAD_FIELD_ERROR");

async function registrarHistorico(empresaId, adminId, acao, detalhes) {
  try {
    await db.query("INSERT INTO empresa_historico (empresa_id, admin_id, acao, detalhes) VALUES (?, ?, ?, ?)", [empresaId, adminId || null, acao, String(detalhes || "").slice(0, 250)]);
  } catch { /* sem a migration 070 a transferencia segue, so sem registro */ }
}

/** Move o peer da VPN junto, quando o IP do equipamento e' o endereco de um peer da origem. Melhor esforco. */
async function moverPeerDaVpn(ip, origemId, destinoId) {
  if (!ipNaVpn(ip)) return { movido: false };
  try {
    const { listarPeersDaEmpresa } = require("../controllers/wireguardController");
    const peers = await listarPeersDaEmpresa(origemId);
    const peer = peers.find((p) => String(p.address || "").split("/")[0].trim() === ip);
    if (!peer) return { movido: false };
    const [r] = await db.execute("UPDATE empresa_vpn_peers SET empresa_id = ? WHERE wg_client_id = ? AND empresa_id = ?", [destinoId, peer.id, origemId]);
    return { movido: r.affectedRows > 0, nome: peer.name };
  } catch (err) {
    console.warn("[transferir-equipamento] peer da VPN nao movido:", err.message);
    return { movido: false, erro: true };
  }
}

/**
 * @returns {Promise<{ok:true, resumo:object} | {ok:false, status:number, mensagem:string}>}
 */
async function transferirEquipamento({ mikrotikId, origemId, destinoId, portalDestinoId = null, adminId = null }) {
  if (!Number.isInteger(destinoId) || destinoId <= 0) return { ok: false, status: 400, mensagem: "Escolha a empresa de destino." };
  if (destinoId === origemId) return { ok: false, status: 400, mensagem: "O equipamento já pertence a essa empresa." };

  const [[destino]] = await db.execute("SELECT id, nome, ativo FROM empresas WHERE id = ?", [destinoId]);
  if (!destino) return { ok: false, status: 404, mensagem: "Empresa de destino não encontrada." };
  if (Number(destino.ativo) !== 1) return { ok: false, status: 400, mensagem: "A empresa de destino está suspensa." };

  const [[eq]] = await db.execute("SELECT id, nome, ip FROM mikrotiks WHERE id = ? AND empresa_id = ?", [mikrotikId, origemId]);
  if (!eq) return { ok: false, status: 404, mensagem: "Equipamento não encontrado." };
  const [[origem]] = await db.execute("SELECT nome FROM empresas WHERE id = ?", [origemId]);

  if (portalDestinoId != null) {
    const [[p]] = await db.execute("SELECT id FROM portais WHERE id = ? AND empresa_id = ?", [portalDestinoId, destinoId]);
    if (!p) return { ok: false, status: 400, mensagem: "Portal inválido para a empresa de destino." };
  }

  const resumo = { planos_desvinculados: 0, vouchers_cancelados: 0 };
  // Migration 085: marca quando mudou de empresa (as sessoes anteriores continuam sendo da empresa antiga).
  const marcaData = await temColuna("mikrotiks", "transferido_em");
  const r = await criarComLimite(destinoId, "equipamentos", {
    inserir: async () => {
      const conn = await db.getConnection();
      try {
        await conn.beginTransaction();
        const [u] = await conn.execute(`UPDATE mikrotiks SET empresa_id = ?, portal_id = ?${marcaData ? ", transferido_em = NOW()" : ""} WHERE id = ? AND empresa_id = ?`, [destinoId, portalDestinoId, mikrotikId, origemId]);
        if (u.affectedRows !== 1) throw new Error("equipamento mudou durante a transferência");
        await conn.execute("UPDATE nas SET empresa_id = ? WHERE nasname = ? AND (empresa_id = ? OR empresa_id IS NULL)", [destinoId, eq.ip, origemId]);
        const [pl] = await conn.execute("UPDATE planos SET mikrotik_id = NULL WHERE mikrotik_id = ? AND empresa_id = ?", [mikrotikId, origemId]);
        resumo.planos_desvinculados = pl.affectedRows;
        try {
          const [v] = await conn.execute("UPDATE vouchers SET status = 'cancelado' WHERE mikrotik_id = ? AND empresa_id = ? AND status = 'disponivel'", [mikrotikId, origemId]);
          resumo.vouchers_cancelados = v.affectedRows;
        } catch (e) { if (!tabelaOuColunaAusente(e)) throw e; }
        await conn.commit();
      } catch (err) {
        await conn.rollback().catch(() => {});
        throw err;
      } finally {
        conn.release();
      }
    },
    desfazer: async () => {
      await db.execute(`UPDATE mikrotiks SET empresa_id = ?, portal_id = NULL${marcaData ? ", transferido_em = NULL" : ""} WHERE id = ? AND empresa_id = ?`, [origemId, mikrotikId, destinoId]);
      await db.execute("UPDATE nas SET empresa_id = ? WHERE nasname = ? AND empresa_id = ?", [origemId, eq.ip, destinoId]);
    },
  });
  if (!r.ok) return r;

  try { await criarPlanoPadraoEquipamento(db, destinoId, mikrotikId, eq.nome); } catch (err) { console.warn("[transferir-equipamento] plano padrao:", err.message); }
  const peer = await moverPeerDaVpn(eq.ip, origemId, destinoId);

  const texto = `Equipamento "${eq.nome}" transferido de ${origem?.nome || origemId} para ${destino.nome}`;
  await registrarHistorico(origemId, adminId, "equipamento_transferido_saida", texto);
  await registrarHistorico(destinoId, adminId, "equipamento_transferido_entrada", texto);

  return { ok: true, resumo: { ...resumo, empresa_destino: destino.nome, peer_vpn_movido: !!peer.movido } };
}

module.exports = { transferirEquipamento };
