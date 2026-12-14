const db = require("../../db");

// Confirmacao conferida no SERVIDOR (corpo ou query): sem ela, qualquer clique/token solto apagaria a base.
function confirmado(req) {
  const c = (req.body && req.body.confirmar) ?? (req.query && req.query.confirmar);
  return c === "LIMPAR";
}
function exigeConfirmacao(handler) {
  return (req, res) => {
    if (!confirmado(req)) return res.status(400).json({ message: 'Confirmação obrigatória: envie confirmar = "LIMPAR".' });
    return handler(req, res);
  };
}

exports.limparRadius = exigeConfirmacao(async (req, res) => {
  try {
    // Limpar apenas usuários da empresa via radius_users
    const [users] = await db.query(
      "SELECT username FROM radius_users WHERE empresa_id = ?",
      [req.empresa_id]
    );

    for (const { username } of users) {
      await db.query("DELETE FROM radcheck WHERE username = ?", [username]);
      await db.query("DELETE FROM radreply WHERE username = ?", [username]);
      await db.query("DELETE FROM radusergroup WHERE username = ?", [username]);
    }

    await db.query("DELETE FROM radius_users WHERE empresa_id = ?", [req.empresa_id]);
    res.json({ message: "Usuários RADIUS limpos com sucesso." });
  } catch (error) {
    console.error("Erro ao limpar RADIUS:", error);
    res.status(500).json({ message: "Erro ao limpar RADIUS." });
  }
});

exports.limparPagamentos = exigeConfirmacao(async (req, res) => {
  try {
    await db.query("DELETE FROM pagamentos WHERE empresa_id = ?", [req.empresa_id]);
    res.json({ message: "Pagamentos limpos com sucesso." });
  } catch (error) {
    console.error("Erro ao limpar pagamentos:", error);
    res.status(500).json({ message: "Erro ao limpar pagamentos." });
  }
});

exports.limparLGPD = exigeConfirmacao(async (req, res) => {
  try {
    await db.query("DELETE FROM leads WHERE empresa_id = ? AND origem = 'lgpd'", [req.empresa_id]);
    res.json({ message: "Logins LGPD limpos com sucesso." });
  } catch (error) {
    console.error("Erro ao limpar LGPD:", error);
    res.status(500).json({ message: "Erro ao limpar logins LGPD." });
  }
});
