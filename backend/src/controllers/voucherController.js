const db = require("../../db");
const { comPrefixo } = require("../utils/usernameRadius");
const { gerarSenhaRadius } = require("../utils/radiusPassword");
const { verificarSaldoRadius } = require("../utils/leadUtils");
const { montarGatewayInfo } = require("../gateways/gatewayLiberacao");
const { tratarSessaoAtiva } = require("../utils/sessaoAtiva");
const { gerarCodigo, normalizarCodigo, codigoPersonalizadoValido, quantidadeValida, validarValidade, celulaCsv } = require("../utils/voucher");
const { normalizarMac, normalizarIp, normalizarId } = require("../utils/entradaSegura");

const MAX_IMPRESSOS = 1000;
const MSG_PENDENTE_045 = "Atualização do banco pendente: rode a migration 045 (node migrations/045_vouchers_impresso.js).";
const MSG_INVALIDO = "Código inválido, já utilizado ou de outro local.";

// ---------- Admin (tudo filtrado por empresa_id) ----------

// Filtros comuns da lista e da exclusao por filtro (sempre escopados por empresa_id).
function montarFiltros(query, empresaId) {
  const where = ["v.empresa_id = ?"];
  const params = [empresaId];
  const { status, lote, q, equipamento, impresso } = query || {};
  if (impresso === "nao") where.push("v.impresso_em IS NULL");
  else if (impresso === "sim") where.push("v.impresso_em IS NOT NULL");
  if (normalizarId(equipamento)) { where.push("v.mikrotik_id = ?"); params.push(Number(equipamento)); }
  if (["disponivel", "usado", "cancelado"].includes(status)) { where.push("v.status = ?"); params.push(status); }
  if (lote === "__sem__") where.push("v.lote IS NULL");
  else if (typeof lote === "string" && lote) { where.push("v.lote = ?"); params.push(lote.slice(0, 60)); }
  if (typeof q === "string" && q.trim()) { where.push("v.codigo LIKE ?"); params.push(`%${normalizarCodigo(q)}%`); }
  return { where, params };
}

exports.listar = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const { where, params } = montarFiltros(req.query, empresaId);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);

    const [rows] = await db.query(
      `SELECT v.id, v.codigo, v.plano_id, p.nome AS plano_nome, p.duracao_minutos AS plano_minutos, v.mikrotik_id AS equipamento_id, m.nome AS equipamento_nome,
              mu.nome AS usado_equipamento, v.lote, v.status, v.valido_ate,
              v.usado_em, v.usado_mac, v.impresso_em, v.criado_em
         FROM vouchers v
         LEFT JOIN planos p ON p.id = v.plano_id
         LEFT JOIN mikrotiks m ON m.id = v.mikrotik_id AND m.empresa_id = v.empresa_id
         LEFT JOIN radius_users ru ON ru.username = v.username AND ru.empresa_id = v.empresa_id
         LEFT JOIN mikrotiks mu ON mu.id = ru.nas_id AND mu.empresa_id = v.empresa_id
        WHERE ${where.join(" AND ")} ORDER BY v.id ${req.query.ordem === "asc" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const [[tot]] = await db.query(`SELECT COUNT(*) AS total FROM vouchers v WHERE ${where.join(" AND ")}`, params);
    const [cont] = await db.query("SELECT status, COUNT(*) AS n FROM vouchers WHERE empresa_id = ? GROUP BY status", [empresaId]);
    const [lotes] = await db.query("SELECT DISTINCT lote FROM vouchers WHERE empresa_id = ? AND lote IS NOT NULL ORDER BY lote", [empresaId]);
    const contadores = { disponivel: 0, usado: 0, cancelado: 0 };
    cont.forEach((c) => { contadores[c.status] = c.n; });
    const [[nImp]] = await db.query("SELECT COUNT(*) AS n FROM vouchers WHERE empresa_id = ? AND status = 'disponivel' AND impresso_em IS NULL", [empresaId]);
    contadores.nao_impressos = nImp?.n || 0;
    res.json({ success: true, empresa_id: empresaId, data: rows, total: tot.total, page, limit, contadores, lotes: lotes.map((l) => l.lote) });
  } catch (err) {
    console.error("[vouchers] listar:", err.message);
    if (err.code === "ER_NO_SUCH_TABLE") return res.status(500).json({ error: "Atualização do banco pendente: rode a migration 043 (node migrations/043_vouchers.js)." });
    if (err.code === "ER_BAD_FIELD_ERROR") return res.status(500).json({ error: MSG_PENDENTE_045 });
    res.status(500).json({ error: "Erro ao listar vouchers" });
  }
};

exports.criarLote = async (req, res) => {
  try {
    const empresaId = req.empresa_id;
    const { plano_id, mikrotik_id, quantidade, codigo, lote, valido_ate } = req.body || {};
    const planoId = normalizarId(plano_id);
    if (!planoId) return res.status(400).json({ error: "Escolha o plano do voucher" });
    const [[plano]] = await db.query("SELECT id FROM planos WHERE id = ? AND empresa_id = ?", [planoId, empresaId]);
    if (!plano) return res.status(400).json({ error: "Plano inválido" });
    const equipId = normalizarId(mikrotik_id);
    if (!equipId) return res.status(400).json({ error: "Escolha o equipamento do voucher" });
    const [[equip]] = await db.query("SELECT id FROM mikrotiks WHERE id = ? AND empresa_id = ?", [equipId, empresaId]);
    if (!equip) return res.status(400).json({ error: "Equipamento inválido" });

    const validade = validarValidade(valido_ate);
    if (validade === undefined) return res.status(400).json({ error: "Data de validade inválida" });
    const nomeLote = typeof lote === "string" && lote.trim() ? lote.trim().slice(0, 60) : null;

    let codigos;
    if (codigo !== undefined && codigo !== null && codigo !== "") {
      const c = normalizarCodigo(codigo);
      if (!codigoPersonalizadoValido(c)) return res.status(400).json({ error: "Código personalizado: 4 a 32 letras/números" });
      codigos = [c];
    } else {
      const n = quantidadeValida(quantidade);
      if (!n) return res.status(400).json({ error: "Quantidade deve ser de 1 a 500" });
      const set = new Set();
      while (set.size < n) set.add(gerarCodigo());
      codigos = [...set];
    }

    const criados = [];
    for (const c of codigos) {
      try {
        await db.execute(
          "INSERT INTO vouchers (empresa_id, codigo, plano_id, mikrotik_id, lote, valido_ate, criado_por) VALUES (?,?,?,?,?,?,?)",
          [empresaId, c, planoId, equip.id, nomeLote, validade, req.user?.id || null]
        );
        criados.push(c);
      } catch (e) {
        if (e.code !== "ER_DUP_ENTRY") throw e;
        if (codigos.length === 1) return res.status(409).json({ error: "Já existe um voucher com este código" });
        // colisao rara em lote: gera outro codigo
        let novo;
        do { novo = gerarCodigo(); } while (codigos.includes(novo));
        codigos.push(novo);
      }
    }
    res.status(201).json({ success: true, criados: criados.length, codigos: criados });
  } catch (err) {
    console.error("[vouchers] criarLote:", err.message);
    if (err.code === "ER_NO_SUCH_TABLE") return res.status(500).json({ error: "Atualização do banco pendente: rode a migration 043 (node migrations/043_vouchers.js)." });
    res.status(500).json({ error: "Erro ao criar vouchers" });
  }
};

// POST /api/vouchers/impressos { ids }: marca como impressos (so os DISPONIVEIS da propria empresa).
exports.marcarImpressos = async (req, res) => {
  try {
    const bruto = req.body && req.body.ids;
    if (!Array.isArray(bruto) || bruto.length === 0) return res.status(400).json({ error: "Nenhum voucher informado" });
    if (bruto.length > MAX_IMPRESSOS) return res.status(400).json({ error: `No máximo ${MAX_IMPRESSOS} vouchers por vez` });
    const ids = [];
    for (const v of bruto) {
      const n = typeof v === "number" ? v : /^\d+$/.test(String(v)) ? Number(v) : NaN;
      if (!Number.isSafeInteger(n) || n <= 0) return res.status(400).json({ error: "Lista de vouchers inválida" });
      ids.push(n);
    }
    const unicos = [...new Set(ids)];
    const [r] = await db.execute(
      `UPDATE vouchers SET impresso_em = NOW() WHERE empresa_id = ? AND status = 'disponivel' AND id IN (${unicos.map(() => "?").join(",")})`,
      [req.empresa_id, ...unicos]
    );
    res.json({ success: true, afetados: r.affectedRows });
  } catch (err) {
    console.error("[vouchers] marcarImpressos:", err.message);
    if (err.code === "ER_BAD_FIELD_ERROR") return res.status(500).json({ error: MSG_PENDENTE_045 });
    res.status(500).json({ error: "Erro ao marcar vouchers como impressos" });
  }
};

// ids vindos do corpo: array de inteiros positivos, sem repetidos, 1..MAX_IMPRESSOS
function idsDoCorpo(body) {
  const bruto = body && body.ids;
  if (!Array.isArray(bruto) || bruto.length === 0) return { erro: "Nenhum voucher informado" };
  if (bruto.length > MAX_IMPRESSOS) return { erro: `No máximo ${MAX_IMPRESSOS} vouchers por vez` };
  const ids = [];
  for (const v of bruto) {
    const n = typeof v === "number" ? v : /^\d+$/.test(String(v)) ? Number(v) : NaN;
    if (!Number.isSafeInteger(n) || n <= 0) return { erro: "Lista de vouchers inválida" };
    ids.push(n);
  }
  return { ids: [...new Set(ids)] };
}

// POST /api/vouchers/massa { acao: 'excluir'|'cancelar', ids }: usados nunca sao apagados.
exports.acaoEmMassa = async (req, res) => {
  try {
    const { acao } = req.body || {};
    if (acao !== "excluir" && acao !== "cancelar") return res.status(400).json({ error: "Ação inválida" });
    const { ids, erro } = idsDoCorpo(req.body);
    if (erro) return res.status(400).json({ error: erro });
    const marcas = ids.map(() => "?").join(",");
    const [r] = acao === "excluir"
      ? await db.execute(`DELETE FROM vouchers WHERE empresa_id = ? AND status <> 'usado' AND id IN (${marcas})`, [req.empresa_id, ...ids])
      : await db.execute(`UPDATE vouchers SET status = 'cancelado' WHERE empresa_id = ? AND status = 'disponivel' AND id IN (${marcas})`, [req.empresa_id, ...ids]);
    res.json({ success: true, afetados: r.affectedRows, ignorados: ids.length - r.affectedRows });
  } catch (err) {
    console.error("[vouchers] acaoEmMassa:", err.message);
    res.status(500).json({ error: "Erro ao processar os vouchers" });
  }
};

const LOTE_EXCLUSAO = 5000;

// POST /api/vouchers/massa-filtro { filtros, previa?, confirmar? }: exclui (status <> 'usado') tudo que casa com o filtro.
exports.excluirPorFiltro = async (req, res) => {
  try {
    const { filtros, previa, confirmar } = req.body || {};
    if (filtros !== undefined && (typeof filtros !== "object" || filtros === null || Array.isArray(filtros))) return res.status(400).json({ error: "Filtros inválidos" });
    const { where, params } = montarFiltros(filtros || {}, req.empresa_id);
    where.push("v.status <> 'usado'");
    const condicao = where.join(" AND ");
    if (previa === true) {
      const [[c]] = await db.query(`SELECT COUNT(*) AS n FROM vouchers v WHERE ${condicao}`, params);
      return res.json({ success: true, alvo: c.n });
    }
    if (confirmar !== "EXCLUIR") return res.status(400).json({ error: "Confirmação ausente: digite EXCLUIR" });
    // Subconsulta derivada: DELETE com LIMIT nao aceita alias/JOIN em todas as versoes do MySQL.
    const [r] = await db.query(
      `DELETE FROM vouchers WHERE empresa_id = ? AND id IN (SELECT id FROM (SELECT v.id FROM vouchers v WHERE ${condicao} ORDER BY v.id LIMIT ${LOTE_EXCLUSAO}) AS alvo)`,
      [req.empresa_id, ...params]
    );
    const [[resto]] = await db.query(`SELECT COUNT(*) AS n FROM vouchers v WHERE ${condicao}`, params);
    res.json({ success: true, afetados: r.affectedRows, restantes: resto.n });
  } catch (err) {
    console.error("[vouchers] excluirPorFiltro:", err.message);
    res.status(500).json({ error: "Erro ao excluir os vouchers" });
  }
};

exports.cancelar = async (req, res) => {
  try {
    const [r] = await db.execute(
      "UPDATE vouchers SET status = 'cancelado' WHERE id = ? AND empresa_id = ? AND status = 'disponivel'",
      [req.params.id, req.empresa_id]
    );
    if (!r.affectedRows) return res.status(409).json({ error: "Só é possível cancelar vouchers disponíveis" });
    res.json({ success: true });
  } catch (err) {
    console.error("[vouchers] cancelar:", err.message);
    res.status(500).json({ error: "Erro ao cancelar voucher" });
  }
};

exports.excluir = async (req, res) => {
  try {
    const [r] = await db.execute(
      "DELETE FROM vouchers WHERE id = ? AND empresa_id = ? AND status <> 'usado'",
      [req.params.id, req.empresa_id]
    );
    if (!r.affectedRows) return res.status(409).json({ error: "Voucher já utilizado não pode ser excluído" });
    res.json({ success: true });
  } catch (err) {
    console.error("[vouchers] excluir:", err.message);
    res.status(500).json({ error: "Erro ao excluir voucher" });
  }
};

exports.exportarCSV = async (req, res) => {
  try {
    const params = [req.empresa_id];
    let filtro = "";
    if (typeof req.query.lote === "string" && req.query.lote) { filtro += " AND v.lote = ?"; params.push(req.query.lote.slice(0, 60)); }
    if (["disponivel", "usado", "cancelado"].includes(req.query.status)) { filtro += " AND v.status = ?"; params.push(req.query.status); }
    if (normalizarId(req.query.equipamento)) { filtro += " AND v.mikrotik_id = ?"; params.push(Number(req.query.equipamento)); }
    const [rows] = await db.query(
      `SELECT v.codigo, p.nome AS plano, m.nome AS equipamento, mu.nome AS usado_equipamento,
              v.lote, v.status, v.valido_ate, v.usado_em, v.impresso_em
         FROM vouchers v
         LEFT JOIN planos p ON p.id = v.plano_id
         LEFT JOIN mikrotiks m ON m.id = v.mikrotik_id AND m.empresa_id = v.empresa_id
         LEFT JOIN radius_users ru ON ru.username = v.username AND ru.empresa_id = v.empresa_id
         LEFT JOIN mikrotiks mu ON mu.id = ru.nas_id AND mu.empresa_id = v.empresa_id
        WHERE v.empresa_id = ?${filtro} ORDER BY v.id`,
      params
    );
    const dia = (d) => (d ? new Date(d).toISOString().slice(0, 10) : "");
    const linhas = [["Codigo", "Plano", "Equipamento", "Lote", "Status", "Valido ate", "Usado em", "Usado no equipamento", "Impresso em"].join(";")];
    rows.forEach((r) => linhas.push([r.codigo, r.plano, r.equipamento, r.lote, r.status, dia(r.valido_ate), r.usado_em ? new Date(r.usado_em).toISOString() : "", r.usado_equipamento, r.impresso_em ? new Date(r.impresso_em).toISOString() : ""].map(celulaCsv).join(";")));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="vouchers.csv"');
    res.send("﻿" + linhas.join("\n"));
  } catch (err) {
    console.error("[vouchers] exportar:", err.message);
    res.status(500).json({ error: "Erro ao exportar vouchers" });
  }
};

// ---------- Publico: resgate no portal ----------

// Falhas (4xx) contam no limiter por IP/MAC; o sucesso nao.
exports.resgatar = async (req, res) => {
  try {
    const codigo = normalizarCodigo(req.body?.codigo);
    const mikrotikId = normalizarId(req.body?.mikrotik_id);
    const mac = normalizarMac(req.body?.mac);
    const ip = normalizarIp(req.body?.ip);
    // MAC informado em formato invalido e' recusado (ausente continua valendo: o QR do cartao abre sem MAC)
    if (req.body?.mac != null && String(req.body.mac).trim() !== "" && !mac) return res.status(400).json({ error: "MAC inválido" });
    if (!codigo || !mikrotikId) return res.status(400).json({ error: MSG_INVALIDO });

    const [[mtk]] = await db.execute("SELECT id, empresa_id, ip, end_hotspot FROM mikrotiks WHERE id = ?", [mikrotikId]);
    if (!mtk) return res.status(404).json({ error: "Equipamento não encontrado" });
    const empresaId = mtk.empresa_id;

    const [[v]] = await db.execute(
      `SELECT v.id, v.status, v.valido_ate, v.usado_mac, v.username, v.plano_id, v.mikrotik_id,
              (v.valido_ate IS NOT NULL AND v.valido_ate < CURDATE()) AS expirado
         FROM vouchers v WHERE v.empresa_id = ? AND v.codigo = ?`,
      [empresaId, codigo]
    );
    if (!v || v.status === "cancelado") return res.status(403).json({ error: MSG_INVALIDO });
    // Voucher exclusivo por equipamento (NULL = legado, vale em qualquer equipamento da empresa).
    if (v.mikrotik_id != null && String(v.mikrotik_id) !== String(mtk.id)) return res.status(403).json({ error: MSG_INVALIDO });

    const gateway = mtk.end_hotspot || mtk.ip;

    // Voucher ja usado: so o mesmo aparelho reconecta, e so com saldo (devolve as credenciais gravadas).
    if (v.status === "usado") {
      const macLimpo = (s) => String(s || "").toLowerCase().replace(/[^0-9a-f]/g, "");
      if (!mac || macLimpo(mac) !== macLimpo(v.usado_mac)) return res.status(403).json({ error: MSG_INVALIDO });
      const saldo = await verificarSaldoRadius(v.username);
      if (!saldo.existe || !saldo.temSaldo) return res.status(403).json({ error: MSG_INVALIDO });
      return res.json({
        success: true, gateway, username: v.username, password: saldo.password,
        ...(await tratarSessaoAtiva({ username: v.username, mac, empresaId, autorizado: true })),
        gateway_info: await montarGatewayInfo({ mikrotik_id: mtk.id, empresa_id: empresaId, mac, username: v.username, duracaoSegundos: saldo.tempoRestante }),
      });
    }
    if (v.expirado) return res.status(403).json({ error: MSG_INVALIDO });

    const [[plano]] = await db.execute(
      "SELECT id, duracao_minutos, velocidade_down, velocidade_up FROM planos WHERE id = ? AND empresa_id = ?",
      [v.plano_id, empresaId]
    );
    if (!plano) return res.status(400).json({ error: "O plano deste voucher não está mais disponível. Fale com o estabelecimento." });

    // O codigo so e' unico DENTRO da empresa: o username leva o prefixo dela (e<id>_voucher_<codigo>)
    const username = comPrefixo(empresaId, `voucher_${codigo.toLowerCase()}`);
    // Reivindicacao atomica: so um resgate vence a corrida.
    const [claim] = await db.execute(
      "UPDATE vouchers SET status = 'usado', usado_em = NOW(), usado_mac = ?, usado_ip = ?, username = ? WHERE id = ? AND status = 'disponivel'",
      [mac || null, ip || null, username, v.id]
    );
    if (!claim.affectedRows) return res.status(403).json({ error: MSG_INVALIDO });

    const senha = gerarSenhaRadius();
    const tempoSegundos = plano.duracao_minutos * 60;
    let extraSessao;
    let gatewayInfo;
    try {
      const rateLimit = `${plano.velocidade_up}M/${plano.velocidade_down}M`;
      const upBps = Math.round(Number(plano.velocidade_up) * 1000000);
      const downBps = Math.round(Number(plano.velocidade_down) * 1000000);

      await db.query("DELETE FROM radcheck WHERE username = ?", [username]);
      await db.query("DELETE FROM radreply WHERE username = ?", [username]);
      await db.query("DELETE FROM radusergroup WHERE username = ?", [username]);
      await db.query(
        `INSERT INTO radcheck (username, attribute, op, value)
         VALUES (?, 'Cleartext-Password', ':=', ?), (?, 'Max-All-Session', ':=', ?), (?, 'Simultaneous-Use', ':=', '1')`,
        [username, senha, username, String(tempoSegundos), username]
      );
      await db.query(
        `INSERT INTO radreply (username, attribute, op, value)
         VALUES (?, 'Mikrotik-Rate-Limit', ':=', ?), (?, 'Session-Timeout', ':=', ?),
                (?, 'WISPr-Bandwidth-Max-Up', ':=', ?), (?, 'WISPr-Bandwidth-Max-Down', ':=', ?)`,
        [username, rateLimit, username, tempoSegundos, username, String(upBps), username, String(downBps)]
      );
      await db.query("INSERT INTO radusergroup (username, groupname) VALUES (?, ?)", [username, plano.id]);
      await db.query(
        `INSERT INTO radius_users (empresa_id, username, plano_id, nas_id, liberado_em)
         VALUES (?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE plano_id = VALUES(plano_id), nas_id = VALUES(nas_id), liberado_em = NOW()`,
        [empresaId, username, plano.id, mtk.id]
      );

      const extraSessao = await tratarSessaoAtiva({ username, mac, empresaId });
      const gatewayInfo = await montarGatewayInfo({ mikrotik_id: mtk.id, empresa_id: empresaId, mac, username, duracaoSegundos: tempoSegundos });
    } catch (errLiberar) {
      // Algo falhou depois do claim: sem isto o voucher ficaria queimado (usado) sem acesso liberado.
      // So desfaz o que ESTA requisicao reivindicou (id + status 'usado' + este username).
      try {
        await db.query("DELETE FROM radcheck WHERE username = ?", [username]);
        await db.query("DELETE FROM radreply WHERE username = ?", [username]);
        await db.query("DELETE FROM radusergroup WHERE username = ?", [username]);
        await db.query("DELETE FROM radius_users WHERE username = ? AND empresa_id = ?", [username, empresaId]);
        await db.query(
          "UPDATE vouchers SET status = 'disponivel', usado_em = NULL, usado_mac = NULL, usado_ip = NULL, username = NULL WHERE id = ? AND empresa_id = ? AND status = 'usado' AND username = ?",
          [v.id, empresaId, username]
        );
      } catch (errDesfazer) {
        console.error("[vouchers] resgatar: falha ao devolver o voucher:", errDesfazer.message);
      }
      throw errLiberar;
    }

    res.json({
      success: true, gateway, username, password: senha,
      ...extraSessao,
      gateway_info: gatewayInfo,
    });
  } catch (err) {
    console.error("[vouchers] resgatar:", err.message);
    res.status(500).json({ error: "Erro ao validar o voucher" });
  }
};
