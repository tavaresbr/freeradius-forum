const bcrypt = require("bcryptjs");
const Admin = require("../models/Admin");
const { criarComLimite } = require("../utils/limitePlano");
const db = require("../../db");
const { ehDonoPlataforma } = require("../utils/donoPlataforma");
const { senhaValida, MSG_SENHA_CURTA } = require("../utils/politicaSenha");
const { PERFIS, perfilValido, atribuirPerfil, contarAdministradores, perfilDoAdmin } = require("../utils/perfis");

// Hierarquia de roles (maior = mais privilegio). Um ator so pode
// criar/editar/atribuir roles com rank <= ao proprio, e nunca modificar
// um admin de role superior. super_admin passa por todos os checks.
const ROLE_RANK = { operator: 1, manager: 2, owner: 3, super_admin: 4 };

const rankOf = (role) => ROLE_RANK[role] || 0;

// Ator pode atribuir/gerenciar um alvo com role <= ao proprio.
const podeGerenciarRole = (actorRole, targetRole) => rankOf(actorRole) >= rankOf(targetRole);

// Escopo multi-tenant: super_admin opera sem escopo (null), demais ficam
// presos a propria empresa.
const escopoEmpresa = (req) => (req.user.role === 'super_admin' ? null : req.empresa_id);

// Super admin que NAO e' dono da plataforma nao edita, troca senha nem exclui outro super_admin (nem o dono).
// Cada um continua podendo editar a PROPRIA conta. Dono (ou instalacao sem nenhum dono marcado) passa.
async function podeMexerEmSuper(req, alvo) {
  if (alvo.role !== 'super_admin') return true;
  if (Number(alvo.id) === Number(req.user.id)) return true;
  return ehDonoPlataforma(req.user.id, req.user.role);
}

// Admin vinculado a OUTRA empresa alem da do ator: mexer em e-mail/senha/perfil ou excluir afetaria o acesso dele
// a empresa alheia. So o dono da plataforma (ou o proprio usuario, na propria conta) faz isso.
const MSG_OUTRA_EMPRESA = "Este usuário também atua em outra empresa. Peça ao suporte da plataforma.";
async function atuaEmOutraEmpresa(req, alvo) {
  if (Number(alvo.id) === Number(req.user.id)) return false;
  if (await ehDonoPlataforma(req.user.id, req.user.role)) return false;
  const [[r]] = await db.execute(
    "SELECT COUNT(*) AS n FROM admin_empresas WHERE admin_id = ? AND empresa_id <> ?",
    [alvo.id, req.empresa_id]
  );
  return Number(r && r.n) > 0;
}

const listarAdmins = async (req, res) => {
  // super_admin sem empresa selecionada pode ver a base inteira (opt-in
  // explicito); demais ficam escopados a propria empresa pelo model.
  const includeAll = req.user.role === 'super_admin';
  const admins = await Admin.findAll(req.empresa_id, { includeAll });
  res.json(admins);
};

// Perfis que o usuario logado pode escolher (so os 2 do sistema; grupos sao globais).
const listarPerfis = (req, res) => {
  res.json(Object.values(PERFIS).map((p) => ({ chave: p.chave, nome: p.rotulo, descricao: p.descricao })));
};

const criarAdmin = async (req, res) => {
  const { email, senha, nome, role } = req.body;
  let { perfil } = req.body;

  if (!email || !senha) {
    return res.status(400).json({ message: "Email e senha são obrigatórios" });
  }

  if (!senhaValida(senha)) {
    return res.status(400).json({ message: MSG_SENHA_CURTA });
  }

  if (perfil !== undefined && !perfilValido(perfil)) {
    return res.status(400).json({ message: "Perfil inválido" });
  }
  perfil = perfil || 'padrao';

  // Primeiro usuario da empresa e' SEMPRE administrador (senao ninguem conseguiria gerir a empresa).
  let primeiroDaEmpresa;
  try {
    const [[{ total }]] = await db.execute(
      "SELECT COUNT(*) AS total FROM admins WHERE empresa_id = ? AND role <> 'super_admin'",
      [req.empresa_id]
    );
    primeiroDaEmpresa = Number(total) === 0;
  } catch (err) {
    console.error("Erro ao contar admins da empresa:", err);
    return res.status(500).json({ message: "Erro interno ao criar administrador" });
  }
  if (primeiroDaEmpresa) perfil = 'administrador';

  const allowedRole = (primeiroDaEmpresa ? 'owner' : role) || (perfil === 'administrador' ? 'owner' : 'operator');
  if (!ROLE_RANK[allowedRole]) {
    return res.status(400).json({ message: "Role inválida" });
  }

  // Impede escalonamento: role inferior nao pode criar/elevar para role superior.
  if (!podeGerenciarRole(req.user.role, allowedRole)) {
    return res.status(403).json({ message: "Você não pode criar um administrador com role superior à sua" });
  }

  // Criar outro super_admin e' coisa do dono da plataforma (super admin comum nao multiplica super admins).
  if (allowedRole === 'super_admin' && !(await ehDonoPlataforma(req.user.id, req.user.role))) {
    return res.status(403).json({ message: "Apenas o dono da plataforma pode criar um super admin" });
  }

  // Administrador (acesso completo) so quem tem role de dono ou acima concede.
  if (perfil === 'administrador' && !podeGerenciarRole(req.user.role, 'owner')) {
    return res.status(403).json({ message: "Apenas o dono da empresa pode criar um Administrador" });
  }

  const MSG_EMAIL_EM_USO = "Este e-mail já está em uso por outro usuário.";
  try {
    const [[jaExiste]] = await db.execute("SELECT id FROM admins WHERE email = ?", [email]);
    if (jaExiste) return res.status(409).json({ message: MSG_EMAIL_EM_USO });
    const hash = await bcrypt.hash(senha, 10);
    // Checar o limite + inserir sob trava (e reconferir depois): pedidos simultaneos nao furam o plano.
    const r = await criarComLimite(req.empresa_id, "admins", {
      inserir: () => Admin.create(email, hash, req.empresa_id, allowedRole, nome || null),
      desfazer: async (id) => {
        await db.execute("DELETE FROM admin_empresas WHERE admin_id = ?", [id]);
        await db.execute("DELETE FROM admins WHERE id = ? AND empresa_id = ?", [id, req.empresa_id]);
      },
    });
    if (!r.ok) return res.status(r.status).json({ message: r.mensagem });
    await atribuirPerfil(db, r.resultado, perfil);
    res.status(201).json({ message: "Administrador criado com sucesso" });
  } catch (err) {
    if (err && err.code === "ER_DUP_ENTRY") return res.status(409).json({ message: MSG_EMAIL_EM_USO });
    console.error("Erro ao criar admin:", err);
    res.status(500).json({ message: "Erro interno ao criar administrador" });
  }
};

const atualizarAdmin = async (req, res) => {
  const { id } = req.params;
  const { email, senha, nome, role, perfil } = req.body;

  if (!email) return res.status(400).json({ message: "Email é obrigatório" });
  if (senha && !senhaValida(senha)) return res.status(400).json({ message: MSG_SENHA_CURTA });
  if (perfil !== undefined && !perfilValido(perfil)) {
    return res.status(400).json({ message: "Perfil inválido" });
  }
  // Role desconhecida (rank 0) passaria em todos os checks de hierarquia: recusa.
  if (role !== undefined && role !== null && role !== "" && !Object.prototype.hasOwnProperty.call(ROLE_RANK, role)) {
    return res.status(400).json({ message: "Role inválida" });
  }

  const alvo = await Admin.findById(id);
  if (!alvo) return res.status(404).json({ message: "Administrador não encontrado" });

  // Isolamento multi-tenant: nao-super so mexe na propria empresa.
  if (req.user.role !== 'super_admin' && Number(alvo.empresa_id) !== Number(req.empresa_id)) {
    return res.status(404).json({ message: "Administrador não encontrado" });
  }

  // Nao pode modificar admin de role superior a sua.
  if (!podeGerenciarRole(req.user.role, alvo.role)) {
    return res.status(403).json({ message: "Você não pode modificar um administrador com role superior à sua" });
  }
  if (!(await podeMexerEmSuper(req, alvo))) {
    return res.status(403).json({ message: "Apenas o dono da plataforma pode modificar outro super admin" });
  }

  // Se tentar trocar a role, precisa poder atribuir a nova role.
  if (role && !podeGerenciarRole(req.user.role, role)) {
    return res.status(403).json({ message: "Você não pode atribuir uma role superior à sua" });
  }
  // Promover a super_admin e' coisa do dono da plataforma (como no criarAdmin).
  if (role === 'super_admin' && alvo.role !== 'super_admin' && !(await ehDonoPlataforma(req.user.id, req.user.role))) {
    return res.status(403).json({ message: "Apenas o dono da plataforma pode promover a super admin" });
  }

  // Mudancas sensiveis (e-mail, senha, role, perfil) em quem tambem atua em outra empresa: recusadas.
  const perfilAtual = perfil !== undefined ? await perfilDoAdmin(db, alvo.id) : null;
  const sensivel = !!senha || String(email) !== String(alvo.email) || (role && role !== alvo.role) ||
    (perfil !== undefined && perfil !== perfilAtual);
  if (sensivel && (await atuaEmOutraEmpresa(req, alvo))) {
    return res.status(403).json({ message: MSG_OUTRA_EMPRESA });
  }

  // Troca de perfil: so Administrador concede Administrador, e a empresa nunca fica sem um.
  let mudarPerfil = false;
  if (perfil !== undefined) {
    if (perfil === 'administrador' && !podeGerenciarRole(req.user.role, 'owner')) {
      return res.status(403).json({ message: "Apenas o dono da empresa pode conceder o perfil Administrador" });
    }
    const atual = await perfilDoAdmin(db, alvo.id);
    if (atual === 'administrador' && perfil !== 'administrador' && (await contarAdministradores(db, alvo.empresa_id)) <= 1) {
      return res.status(400).json({ message: "A empresa precisa de ao menos um Administrador" });
    }
    mudarPerfil = atual !== perfil;
  }

  const empresaId = escopoEmpresa(req);
  const result = await Admin.update(id, email, nome || null, empresaId);
  if (result && result.affectedRows === 0) {
    return res.status(404).json({ message: "Administrador não encontrado" });
  }

  if (mudarPerfil) {
    await atribuirPerfil(db, alvo.id, perfil);
    // A role acompanha o perfil (dono x operador), salvo role explicita; super_admin nunca e' rebaixado.
    if (alvo.role !== 'super_admin') {
      await Admin.updateRole(alvo.id, role || (perfil === 'administrador' ? 'owner' : 'operator'), empresaId);
    }
  }

  if (senha) {
    const hash = await bcrypt.hash(senha, 10);
    await Admin.updatePassword(id, hash, empresaId);
  }

  res.json({ message: "Administrador atualizado com sucesso" });
};

const deletarAdmin = async (req, res) => {
  const { id } = req.params;

  const alvo = await Admin.findById(id);
  if (!alvo) return res.status(404).json({ message: "Administrador não encontrado" });

  if (req.user.role !== 'super_admin' && Number(alvo.empresa_id) !== Number(req.empresa_id)) {
    return res.status(404).json({ message: "Administrador não encontrado" });
  }

  if (!podeGerenciarRole(req.user.role, alvo.role)) {
    return res.status(403).json({ message: "Você não pode remover um administrador com role superior à sua" });
  }
  if (!(await podeMexerEmSuper(req, alvo))) {
    return res.status(403).json({ message: "Apenas o dono da plataforma pode remover outro super admin" });
  }

  // Quem tambem atua em outra empresa nao e' excluido por aqui (apagaria a conta dele nas duas).
  if (await atuaEmOutraEmpresa(req, alvo)) {
    return res.status(403).json({ message: MSG_OUTRA_EMPRESA });
  }

  // Nao remove o ultimo Administrador da empresa.
  if ((await perfilDoAdmin(db, alvo.id)) === 'administrador' && (await contarAdministradores(db, alvo.empresa_id)) <= 1) {
    return res.status(400).json({ message: "A empresa precisa de ao menos um Administrador" });
  }

  const result = await Admin.remove(id, escopoEmpresa(req));
  if (result && result.affectedRows === 0) {
    return res.status(404).json({ message: "Administrador não encontrado" });
  }
  res.json({ message: "Administrador removido com sucesso" });
};

module.exports = {
  listarAdmins,
  listarPerfis,
  criarAdmin,
  atualizarAdmin,
  deletarAdmin,
};
