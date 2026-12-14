const db = require("../../db");
const { validarPlano } = require("../utils/planoValidacao");
require("../utils/routerosPatch"); // !empty do RouterOS 7 (ver utils/routerosPatch.js)
const { criarConexao, fecharConexao } = require("../utils/conexaoRouterOS");

// mikrotik_id vem do corpo: precisa ser equipamento desta empresa (senao o plano liberaria acesso
// no roteador de outra empresa). Sem equipamento (null) e permitido (planos gratis padrao).
async function mikrotikDaEmpresa(mikrotikId, empresaId) {
  if (mikrotikId === undefined || mikrotikId === null || mikrotikId === "" || Number(mikrotikId) === 0) return true;
  const [[m]] = await db.execute("SELECT id FROM mikrotiks WHERE id = ? AND empresa_id = ?", [mikrotikId, empresaId]);
  return !!m;
}

// Criar plano
const criarPlano = async (req, res) => {
  try {
    const {
      nome, descricao, valor, duracao_minutos,
      velocidade_down, velocidade_up,
      mikrotik_id, address_pool, shared_users, ativo
    } = req.body;

    const v = validarPlano(req.body);
    if (v.erro) return res.status(400).json({ message: v.erro });
    const d = v.dados;

    if (!(await mikrotikDaEmpresa(mikrotik_id, req.empresa_id))) {
      return res.status(400).json({ message: "Equipamento inválido." });
    }

    await db.execute(`
      INSERT INTO planos (
        empresa_id, nome, descricao, valor, duracao_minutos,
        velocidade_down, velocidade_up,
        mikrotik_id, address_pool, shared_users, ativo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      req.empresa_id,
      d.nome, descricao ?? null, d.valor, d.duracao_minutos,
      d.velocidade_down, d.velocidade_up,
      mikrotik_id ?? null, address_pool ?? null, d.shared_users, ativo ?? 1
    ]);

    res.status(201).json({ message: "Plano criado com sucesso" });
  } catch (err) {
    console.error("Erro ao criar plano:", err);
    res.status(500).json({ message: "Erro ao criar plano" });
  }
};

// Listar planos
async function listarPlanos(req, res) {
  try {
    const [rows] = await db.execute(`
      SELECT planos.*, mikrotiks.nome AS mikrotik_nome
      FROM planos
      LEFT JOIN mikrotiks ON mikrotiks.id = planos.mikrotik_id
      WHERE planos.empresa_id = ?
      ORDER BY planos.id DESC
    `, [req.empresa_id]);
    res.json(rows);
  } catch (err) {
    console.error("Erro ao listar planos:", err);
    res.status(500).json({ message: "Erro ao listar planos" });
  }
}

// Atualizar plano
async function atualizarPlano(req, res) {
  const { id } = req.params;
  const {
    nome, descricao, valor, duracao_minutos,
    velocidade_down, velocidade_up,
    mikrotik_id, address_pool, shared_users, ativo
  } = req.body;

  try {
    const v = validarPlano(req.body);
    if (v.erro) return res.status(400).json({ message: v.erro });
    const d = v.dados;
    if (!(await mikrotikDaEmpresa(mikrotik_id, req.empresa_id))) {
      return res.status(400).json({ message: "Equipamento inválido." });
    }
    const [[existente]] = await db.execute("SELECT id FROM planos WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!existente) return res.status(404).json({ message: "Plano não encontrado" });
    await db.execute(`
      UPDATE planos
      SET nome = ?, descricao = ?, valor = ?, duracao_minutos = ?,
          velocidade_down = ?, velocidade_up = ?, mikrotik_id = ?,
          address_pool = ?, shared_users = ?, ativo = ?
      WHERE id = ? AND empresa_id = ?
    `, [
      d.nome, descricao ?? null, d.valor, d.duracao_minutos,
      d.velocidade_down, d.velocidade_up, mikrotik_id ?? null,
      address_pool ?? null, d.shared_users, ativo ? 1 : 0, id, req.empresa_id
    ]);

    res.json({ message: "Plano atualizado com sucesso" });
  } catch (err) {
    console.error("Erro ao atualizar plano:", err);
    res.status(500).json({ message: "Erro ao atualizar plano" });
  }
}

// Deletar plano
async function deletarPlano(req, res) {
  const { id } = req.params;
  let conn;

  try {
    const [[plano]] = await db.execute("SELECT * FROM planos WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!plano) return res.status(404).json({ message: "Plano não encontrado" });

    await db.execute("DELETE FROM planos WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);

    res.json({ message: "Plano removido com sucesso" });
  } catch (err) {
    console.error("Erro ao deletar plano:", err);
    res.status(500).json({ message: "Erro ao deletar plano" });
  }
}

// Enviar plano para Mikrotik
async function enviarParaMikrotik(req, res) {
  const { id } = req.params;
  let conn;

  try {
    const [[plano]] = await db.execute("SELECT * FROM planos WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
    if (!plano) return res.status(404).json({ message: "Plano não encontrado" });

    const [[mikrotik]] = await db.execute("SELECT * FROM mikrotiks WHERE id = ? AND empresa_id = ?", [plano.mikrotik_id, req.empresa_id]);
    if (!mikrotik) return res.status(404).json({ message: "Mikrotik não encontrado" });
    // So o MikroTik recebe perfil de hotspot por API (Omada/UniFi/Grandstream/Intelbras nao tem RouterOS).
    if (mikrotik.tipo && mikrotik.tipo !== "mikrotik") {
      return res.status(400).json({ message: "Esta ação está disponível apenas para equipamentos MikroTik." });
    }

    conn = criarConexao({
      host: mikrotik.ip,
      user: mikrotik.usuario,
      password: mikrotik.senha,
      port: mikrotik.porta || 8728,
      timeout: 5000
    });

    await conn.connect();

    const name = plano.nome.replace(/\s+/g, "_");

    await conn.write("/ip/hotspot/user/profile/add", [
      `=name=${name}`,
      `=rate-limit=${plano.velocidade_down}M/${plano.velocidade_up}M`,
      `=shared-users=${plano.shared_users || 1}`,
      `=session-timeout=${plano.duracao_minutos}m`,
      `=keepalive-timeout=2m`,
      `=status-autorefresh=1m`,
      `=address-pool=${plano.address_pool || "default-dhcp"}`,
      `=idle-timeout=none`,
      `=mac-cookie-timeout=${plano.duracao_minutos}m`
    ]);

    await fecharConexao(conn);

    res.json({ message: "Plano enviado e criado no Mikrotik com sucesso" });
  } catch (err) {
    console.error("Erro ao enviar plano para Mikrotik:", err);
    res.status(500).json({ message: "Erro ao enviar plano para Mikrotik" });
  } finally {
    await fecharConexao(conn);
  }
}

module.exports = {
  criarPlano,
  listarPlanos,
  atualizarPlano,
  deletarPlano,
  enviarParaMikrotik
};
