// O JWT vale 1 dia: sem conferir o banco, admin removido/desvinculado ou empresa desativada continuaria
// entrando. Confere o vinculo (admin_empresas) e se a empresa esta ativa, com cache curto.
const TTL_MS = 60 * 1000;
const cache = new Map();

const PAPEIS_VALIDOS = new Set(['owner', 'manager', 'operator']);

// Le (com cache) se o admin segue vinculado a empresa ativa e qual e' o papel ATUAL dele nela: na empresa de
// origem vale admins.role (e' o que a tela Usuarios altera), em outra empresa vale o vinculo (admin_empresas.role).
async function carregarVinculo(adminId, empresaId) {
  const chave = `${adminId}:${empresaId}`;
  const hit = cache.get(chave);
  if (hit && hit.ate > Date.now()) return hit;
  const db = require("../../db"); // lazy: facilita stub em testes
  const [rows] = await db.execute(
    `SELECT CASE WHEN a.empresa_id = ae.empresa_id THEN a.role ELSE ae.role END AS papel
       FROM admin_empresas ae
       JOIN empresas e ON e.id = ae.empresa_id
       JOIN admins a ON a.id = ae.admin_id
      WHERE ae.admin_id = ? AND ae.empresa_id = ? AND e.ativo = 1 LIMIT 1`,
    [adminId, empresaId]
  );
  const papel = rows.length && PAPEIS_VALIDOS.has(rows[0].papel) ? rows[0].papel : null;
  const novo = { ok: rows.length > 0, papel, ate: Date.now() + TTL_MS };
  cache.set(chave, novo);
  if (cache.size > 5000) for (const [k, v] of cache) if (v.ate < Date.now()) cache.delete(k);
  return novo;
}

async function adminAtivoNaEmpresa(adminId, empresaId) {
  return (await carregarVinculo(adminId, empresaId)).ok;
}

/** Papel atual (owner/manager/operator) do admin na empresa, conforme o banco; null se desconhecido. */
async function papelAtualNaEmpresa(adminId, empresaId) {
  return (await carregarVinculo(adminId, empresaId)).papel;
}

// "Versao" da senha: resumo curto do hash gravado. Vai dentro do token (campo pv); trocou a senha, o
// resumo muda e os tokens emitidos antes deixam de valer (sem precisar de coluna nova).
function versaoSenha(hash) {
  return require("crypto").createHash("sha256").update(String(hash || "")).digest("hex").slice(0, 12);
}

// Estado atual do admin no banco ({ role, pv }), ou null se foi removido. Cache de 60 s, como o vinculo.
const cacheEstado = new Map();
async function estadoDoAdmin(adminId, { semCache = false } = {}) {
  const chave = String(adminId);
  const hit = cacheEstado.get(chave);
  if (!semCache && hit && hit.ate > Date.now()) return hit.estado;
  const db = require("../../db");
  const [rows] = await db.execute("SELECT role, password FROM admins WHERE id = ? LIMIT 1", [adminId]);
  const estado = rows.length ? { role: rows[0].role, pv: versaoSenha(rows[0].password) } : null;
  cacheEstado.set(chave, { estado, ate: Date.now() + TTL_MS });
  if (cacheEstado.size > 5000) for (const [k, v] of cacheEstado) if (v.ate < Date.now()) cacheEstado.delete(k);
  return estado;
}

const limparCacheSessaoAdmin = () => { cache.clear(); cacheEstado.clear(); };

module.exports = { adminAtivoNaEmpresa, papelAtualNaEmpresa, limparCacheSessaoAdmin, estadoDoAdmin, versaoSenha };
