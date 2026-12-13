const db = require("../../db");
const { acharAcessoPorLogin } = require("../utils/usernameRadius");
const { normalizarMac } = require("../utils/entradaSegura");
const { montarGatewayInfo } = require("../gateways/gatewayLiberacao");
const loginTentativas = require("../utils/loginTentativas");
const { ehSenhaLegada } = require("../utils/radiusPassword");
const { dispositivoJaUsouAcesso } = require("../utils/leadUtils");
const { tratarSessaoAtiva } = require("../utils/sessaoAtiva");

// Mesma resposta para usuario inexistente e senha errada: nao deixa enumerar CPFs/telefones com acesso.
const MSG_CREDENCIAIS = "Usuário ou senha inválidos";

exports.login = async (req, res) => {
  const { username: usernameRaw, password: passwordRaw, mikrotik_id } = req.body;

  if (!usernameRaw || !passwordRaw || !mikrotik_id) {
    return res.status(400).json({ message: "Usuário, senha ou mikrotik não informados" });
  }
  if (req.body.mac && !normalizarMac(req.body.mac)) return res.status(400).json({ message: "MAC inválido" });

  // Tolerancia a formatacao: usuario digita o CPF com pontos/traco ou cola a
  // credencial do WhatsApp com espaco, mas o radcheck guarda o CPF limpo.
  const usernameTrim = String(usernameRaw).trim();
  const passwordTrim = String(passwordRaw).trim();
  const userDigits = usernameTrim.replace(/\D/g, "");
  const passDigits = passwordTrim.replace(/\D/g, "");
  const candidatos = [usernameTrim];
  if (userDigits.length === 11 && userDigits !== usernameTrim) candidatos.push(userDigits);

  const ctxTent = { username: userDigits.length === 11 ? userDigits : usernameTrim, ip: req.ip };
  if (loginTentativas.bloqueado(ctxTent)) {
    return res.status(429).json({ message: "Muitas tentativas. Tente novamente mais tarde." });
  }
  const negar = () => {
    loginTentativas.registrarFalha(ctxTent);
    return res.status(401).json({ message: MSG_CREDENCIAIS });
  };

  try {
    // Busca a senha do usuário na tabela radcheck (aceita CPF formatado ou limpo)
    // Multi-tenant: o acesso e' procurado DENTRO da empresa do equipamento (e<id>_<usuario>, ou o
    // nome antigo sem prefixo se pertence a esta empresa). O cliente continua digitando so o CPF.
    const [[mkDono]] = await db.query("SELECT empresa_id FROM mikrotiks WHERE id = ?", [mikrotik_id]);
    const achado = await acharAcessoPorLogin(mkDono?.empresa_id || null, candidatos);
    if (!achado) return negar();
    const user = { value: achado.senha };
    const username = achado.username;

    const senhaConfere =
      user.value === passwordTrim ||
      (passDigits.length === 11 && user.value === passDigits);
    if (!senhaConfere) return negar();

    // Senha legada (== username, ex.: CPF/CPF): qualquer um que saiba o CPF de outra pessoa entraria
    // com o acesso dela. So vale no aparelho que ja usou esse acesso; em outro aparelho o cliente
    // refaz o cadastro no portal (data de nascimento), que grava uma senha aleatoria.
    if (ehSenhaLegada(username, user.value) && !(await dispositivoJaUsouAcesso(username, req.body.mac))) {
      console.warn(`[login-portal] senha legada recusada em aparelho desconhecido (ip=${req.ip})`); // nunca loga o usuario
      return negar();
    }

    // Nao limpar radacct aqui: o FreeRADIUS ja tem delete_stale_sessions=yes,
    // e apagar radacct reduziria o contador 'totalcounter' (reset=never),
    // permitindo reuso infinito do mesmo plano. Sessoes travadas sao
    // resolvidas pelo proprio FreeRADIUS ou pela re-autenticacao.

    // Pega o dominio do gateway (MikroTik) para redirecionamento
    const [[mk]] = await db.query(
      "SELECT ip, end_hotspot, empresa_id FROM mikrotiks WHERE id = ?",
      [mikrotik_id]
    );

    if (!mk || !mk.ip) {
      return res.status(404).json({ message: "Gateway não encontrado" });
    }

    // Multi-tenant: o acesso pertence a uma empresa (radius_users); nao autentica no gateway de outra.
    const [[dono]] = await db.query("SELECT empresa_id FROM radius_users WHERE username = ? LIMIT 1", [username]);
    if (dono && mk.empresa_id && Number(dono.empresa_id) !== Number(mk.empresa_id)) return negar();

    const gateway = mk.end_hotspot || mk.ip;

    // mac vem do body quando o portal login foi aberto via captive redirect
    const gatewayInfo = await montarGatewayInfo({
      mikrotik_id: parseInt(mikrotik_id, 10), mac: req.body.mac || null, username,
    });

    loginTentativas.limparUsuario(ctxTent);

    // password canonico do radcheck: o digitado pode estar formatado (CPF com
    // pontos/traco) e o MikroTik/RADIUS compara com o valor limpo do banco.
    // Acesso ja aberto em OUTRO aparelho: o portal oferece "desconectar a anterior e conectar aqui"
    // (mesmo aparelho = sessao velha, derrubada sozinha).
    // Senha conferida acima = titular provado, entao o mesmo aparelho pode ter a sessao velha derrubada sozinho (`autorizado`).
    const sessao = await tratarSessaoAtiva({ username, mac: req.body.mac, empresaId: mk.empresa_id, autorizado: true });

    res.json({ message: "Autenticado com sucesso", gateway, username, password: user.value, gateway_info: gatewayInfo, ...sessao });

  } catch (err) {
    console.error("Erro no login-portal:", err);
    res.status(500).json({ message: "Erro interno no servidor" });
  }
};
