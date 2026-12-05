const jwt = require('jsonwebtoken')
const { estadoDoAdmin } = require('../utils/sessaoAdmin')

module.exports = async (req, res, next) => {
  const authHeader = req.headers.authorization
  // Somente header Authorization: Bearer <token>. Token via query string
  // (?token=) foi removido por vazar em logs/histórico do navegador.
  const token = authHeader ? authHeader.split(' ')[1] : null;

  if (!token) return res.status(401).json({ error: 'Token não fornecido' })

  let decoded
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] })
  } catch (err) {
    return res.status(403).json({ error: 'Token inválido' })
  }
  // Token de download (?token=, 120s) vale so nas rotas de download/preview, nunca como sessao.
  // Sessao tem sempre o id do admin (tokens de outros propositos, ex. download de backup, nao tem).
  if (decoded.purpose || decoded.proposito || decoded.id == null) return res.status(403).json({ error: 'Token inválido' })

  // O token vale 1 dia: confere no banco (cache de 60 s) que o admin ainda existe, que quem se diz
  // super_admin ainda e' (antes um super admin removido/rebaixado seguia com acesso total ate o token
  // vencer) e que a senha nao foi trocada depois da emissao (pv; tokens antigos sem pv seguem ate vencer).
  let estado
  try {
    estado = await estadoDoAdmin(decoded.id)
  } catch (err) {
    console.error('Erro ao validar sessão do admin (auth):', err.message)
    return res.status(503).json({ error: 'Erro ao validar sessão' })
  }
  const invalida = !estado
    || (decoded.role === 'super_admin' && estado.role !== 'super_admin')
    || (decoded.pv && decoded.pv !== estado.pv)
  if (invalida) return res.status(401).json({ error: 'Sessão inválida. Faça login novamente.' })

  req.user = decoded
  next()
}
