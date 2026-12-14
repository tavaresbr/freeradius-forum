// Atendente por IA (Claude) do WhatsApp (desligado por padrao). Roda em segundo plano a partir de registrarMensagem,
// DEPOIS do chatbot de menu e ANTES da resposta automatica: se tratou a mensagem, a automatica nao dispara.
// Nunca responde: mensagens da empresa, midia, "SAIR", opt-out/nao perturbe, conversa com atendente, conversa em que a
// equipe respondeu nas ultimas 12 h ou que foi entregue a um humano, fora de `quando`, acima do limite por conversa
// ou do limite mensal do plano. Falha/recusa/limite => entrega a um humano, nunca fica mudo nem manda texto cortado.
// As ferramentas nao recebem empresa/CPF/telefone do modelo: tudo vem da conversa, no servidor. Sem ferramenta financeira.
const crypto = require("crypto");
const db = require("../../db");
const { resolverUsername } = require("../utils/usernameRadius");
const naoPerturbe = require("../utils/naoPerturbe");
const { temRecurso, obterStatus } = require("../utils/assinatura");
const { temColuna } = require("../utils/schemaCache");
const { verificarSaldoRadius } = require("../utils/leadUtils");
const { linkPlanosDoCliente } = require("../utils/linkPlanos");
const horario = require("../utils/horarioAtendimento");
const cfgIa = require("../utils/iaAtendente");
const claude = require("./claudeClient");
const iaUso = require("./iaUso");
const auto = require("./whatsappAutomacao");
const { limparDados } = require("./sugestaoIA");
const { leadAutorizadoDaConversa } = require("../utils/leadAutorizadoConversa");

const JANELA_HUMANO_H = 12;
const MAX_ITERACOES = 4;
const MAX_MSGS = 20;
const tetoDia = require("../utils/tetoDiarioIa");
const emAndamento = new Set(); // conversas sendo respondidas agora (evita duas respostas para mensagens simultaneas)
// Rajada: mensagem que chega com a conversa ocupada fica "pendente" (a mais recente por conversa); quando a resposta em
// curso termina, a conversa e processada UMA vez de novo lendo o historico atualizado (ver `processar`).
const pendentes = new Map(); // `${empresaId}:${conversaId}` -> ultima mensagem recebida durante a resposta
const MAX_REPROCESSOS = 3; // teto de seguranca: cada reprocesso exige uma mensagem nova do cliente, nunca ha laco sozinho

/** Devolve a reserva do mes e a do teto diario (a resposta nao saiu). */
async function devolverReserva(empresaId) {
  tetoDia.devolver(empresaId);
  await iaUso.devolver(empresaId);
}

const ehSair = (t) => String(t || "").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z]/g, "") === "sair";
const soDigitos = (v) => String(v || "").replace(/\D/g, "");

// O lead da conversa e' achado tambem pelo TELEFONE (webhook), e o telefone de um cadastro nao prova que quem esta
// no chat e' o titular do CPF: quem cadastrou o CPF de outra pessoa com o proprio numero veria saldo/pagamento dela.
// Por isso as ferramentas so entregam dados do lead quando o CPF e' CONFIRMADO por pagamento/importacao
// (`cpfConfirmado`, mesma regra das travas de titularidade). Sem isso: "nao localizado" e o modelo e' orientado a
// chamar um atendente. Limite: `cpfConfirmado` devolve true em erro de banco (lado seguro das travas de CPF).
const NAO_LOCALIZADO = { situacao: "nao_localizado", encontrado: false, observacao: "Nao foi possivel localizar o cadastro deste contato com seguranca. Nao diga que o cliente nao tem cadastro: sugira falar com um atendente (chamar_atendente)." };
async function leadAutorizado(ctx) {
  if (ctx.leadAutorizado !== undefined) return ctx.leadAutorizado;
  ctx.leadAutorizado = await leadAutorizadoDaConversa(ctx.empresaId, ctx.conv); // regra compartilhada com o chatbot de menu
  return ctx.leadAutorizado;
}

// ---- ferramentas (somente leitura, escopadas pela conversa) ----
async function ferramentaSaldo(ctx) {
  if (ctx.simulado) return { situacao: "ativo", minutos_restantes: 45, observacao: "dados de exemplo (teste)" };
  const lead = await leadAutorizado(ctx);
  if (!lead) return { ...NAO_LOCALIZADO };
  const cpf = soDigitos(lead.cpf);
  const sd = await verificarSaldoRadius(await resolverUsername(ctx.empresaId, cpf));
  if (!sd.existe) return { situacao: "sem_acesso" };
  if (!sd.temSaldo) return { situacao: "tempo_esgotado" };
  return { situacao: "ativo", minutos_restantes: Math.max(1, Math.ceil((sd.tempoRestante || 0) / 60)) };
}

async function ferramentaUltimoPagamento(ctx) {
  if (ctx.simulado) return { encontrado: true, plano: "Plano exemplo", valor_reais: 5, situacao: "approved", data: "2026-01-01", observacao: "dados de exemplo (teste)" };
  const lead = await leadAutorizado(ctx);
  if (!lead) return { ...NAO_LOCALIZADO };
  const cpf = soDigitos(lead.cpf);
  const [[p]] = await db.query(
    `SELECT p.status, p.valor, p.criado_em, pl.nome AS plano FROM pagamentos p LEFT JOIN planos pl ON pl.id = p.plano_id
      WHERE p.empresa_id = ? AND (p.cliente_id = ? OR (? <> '' AND REPLACE(REPLACE(REPLACE(p.cpf,'.',''),'-',''),' ','') = ?))
      ORDER BY p.id DESC LIMIT 1`,
    [ctx.empresaId, lead?.id || 0, cpf, cpf]
  );
  if (!p) return { encontrado: false };
  return { encontrado: true, plano: p.plano || null, valor_reais: Number(p.valor || 0) / 100, situacao: p.status, data: p.criado_em ? new Date(p.criado_em).toISOString().slice(0, 10) : null };
}

async function ferramentaLinkPlanos(ctx) {
  if (ctx.simulado) return { link: "https://exemplo.com/planos (link de exemplo)" };
  const lead = await leadAutorizado(ctx); // sem CPF confirmado o link e' generico (nao carrega o cadastro de ninguem)
  const cpf = soDigitos(lead?.cpf);
  let nasId = null;
  if (cpf) {
    const [[ru]] = await db.query("SELECT nas_id FROM radius_users WHERE empresa_id = ? AND username = ? LIMIT 1", [ctx.empresaId, await resolverUsername(ctx.empresaId, cpf)]);
    nasId = ru?.nas_id || null;
  }
  const link = await linkPlanosDoCliente(ctx.empresaId, { clienteId: lead?.id, nasId });
  return link ? { link } : { erro: "link_indisponivel" };
}

async function executarFerramenta(nome, input, ctx) {
  try {
    if (nome === "consultar_saldo") return await ferramentaSaldo(ctx);
    if (nome === "ver_ultimo_pagamento") return await ferramentaUltimoPagamento(ctx);
    if (nome === "link_planos") return await ferramentaLinkPlanos(ctx);
    if (nome === "chamar_atendente") {
      ctx.transferir = { motivo: limparDados(input?.motivo).slice(0, 150) || "sem motivo informado" };
      return { ok: true, observacao: "A conversa será entregue a um atendente." };
    }
    return { erro: "ferramenta_desconhecida" };
  } catch (err) {
    console.warn("[ia-atendente] ferramenta falhou:", nome, err.message);
    return { erro: "indisponivel" };
  }
}

/**
 * Nucleo: roda o loop com o Claude. Nao envia nada, nao grava nada (so le pelas ferramentas).
 * @returns {Promise<{texto?: string, transferir?: {motivo: string}, falha?: string, ferramentas: string[], tokens: {entrada: number, saida: number}}>}
 */
async function executar(cfg, ctx, historico, empresaNome) {
  const cliente = claude.obterCliente();
  const system = [{ type: "text", text: cfgIa.montarSystem(cfg, { empresa: empresaNome }), cache_control: { type: "ephemeral" } }];
  const mensagens = historico.map((h) => ({ role: h.role, content: h.texto }));
  const usadas = [];
  const tokens = { entrada: 0, saida: 0 };
  for (let i = 0; i < MAX_ITERACOES + 1; i += 1) {
    const resp = await cliente.messages.create({
      model: claude.modeloAtendente(), max_tokens: 1500, output_config: { effort: "low" },
      system, tools: cfgIa.FERRAMENTAS, tool_choice: { type: "auto" }, messages: mensagens,
    });
    const t = claude.tokensDe(resp); tokens.entrada += t.entrada; tokens.saida += t.saida;
    if (resp.stop_reason === "refusal") return { falha: "recusa", ferramentas: usadas, tokens };
    if (resp.stop_reason === "tool_use") {
      if (i >= MAX_ITERACOES) return { falha: "ferramentas_demais", ferramentas: usadas, tokens };
      mensagens.push({ role: "assistant", content: resp.content });
      const resultados = [];
      for (const b of resp.content.filter((x) => x.type === "tool_use")) {
        usadas.push(b.name);
        const r = await executarFerramenta(b.name, b.input, ctx);
        resultados.push({ type: "tool_result", tool_use_id: b.id, content: JSON.stringify(r) });
      }
      mensagens.push({ role: "user", content: resultados });
      continue;
    }
    if (ctx.transferir) return { transferir: ctx.transferir, ferramentas: usadas, tokens };
    if (resp.stop_reason !== "end_turn") return { falha: resp.stop_reason || "inesperado", ferramentas: usadas, tokens };
    const texto = claude.textoDe(resp);
    if (!texto) return { falha: "vazia", ferramentas: usadas, tokens };
    return { texto: texto.slice(0, 1500), ferramentas: usadas, tokens };
  }
  return { falha: "ferramentas_demais", ferramentas: usadas, tokens };
}

/** Historico mascarado, alternando papeis e terminando na mensagem do cliente. */
function montarHistorico(linhas) {
  const out = [];
  for (const l of linhas) {
    if ((l.direcao !== "in" && l.direcao !== "out") || !l.texto) continue;
    const role = l.direcao === "in" ? "user" : "assistant";
    const texto = limparDados(l.texto);
    if (!texto) continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].texto += `\n${texto}`;
    else out.push({ role, texto });
  }
  while (out.length && out[0].role !== "user") out.shift();
  while (out.length && out[out.length - 1].role !== "user") out.pop();
  return out;
}

async function nomeDaEmpresa(empresaId) {
  const [[e]] = await db.query("SELECT nome FROM empresas WHERE id = ?", [empresaId]);
  return e?.nome || "";
}

async function enviar(empresaId, conv, texto) {
  const svc = require("./whatsappAtendimento"); // lazy: evita dependencia circular
  // A marca ia vai na propria linha do envio (e e' copiada para a linha real se o eco fromMe chegar antes da resposta
  // HTTP, caso {duplicada:true}); nao ha mais UPDATE "da ultima mensagem out", que errava a linha nesse caso.
  const r = await svc.enviarTexto(empresaId, null, conv, texto, { automatica: true, ia: true });
  return r;
}

/** Entrega a conversa a um humano: robo calado por 12 h, conversa aberta, nota interna e mensagem ao cliente. */
async function entregarAoHumano(empresaId, conv, cfg, motivo, agora = new Date()) {
  await db.query("UPDATE whatsapp_conversas SET chatbot_estado = 'humano', chatbot_em = NOW(), status = 'aberta' WHERE id = ? AND empresa_id = ?", [conv.id, empresaId]);
  await db.query(
    `INSERT INTO whatsapp_mensagens (empresa_id, conversa_id, wa_id, direcao, tipo, texto, status) VALUES (?, ?, ?, 'nota', 'texto', ?, 'enviada')`,
    [empresaId, conv.id, `nota_${crypto.randomUUID()}`, `🤖 IA passou para um atendente. Motivo: ${String(motivo).slice(0, 200)}`]
  );
  let texto = cfg.msg_transferir;
  try {
    const a = await auto.obterAutomacao(empresaId);
    if (a.ativo && a.usar_horario && a.msg_fora_horario && !horario.dentroDoHorario(a, agora)) {
      texto += `\n\n${horario.renderizar(a.msg_fora_horario, { nome: conv.nome, empresa: "" })}`;
    }
  } catch { /* horario e' opcional */ }
  if (texto) await enviar(empresaId, conv, texto).catch((err) => console.warn("[ia-atendente] aviso de transferencia falhou:", err.message));
}

/**
 * @returns {Promise<{tratada: boolean, motivo?: string}>} tratada = a IA assumiu a mensagem (nao dispara a resposta automatica)
 */
async function processarUnico(empresaId, conversaId, m, agora = new Date(), { reprocesso = false } = {}) {
  if (m.fromMe || m.tipo !== "texto" || !m.texto) return { tratada: false, motivo: "ignorada" };
  if (ehSair(m.texto)) return { tratada: false, motivo: "sair" };
  if (!claude.disponivel()) return { tratada: false, motivo: "sem_chave" };
  if (!(await temColuna("whatsapp_conversas", "chatbot_estado"))) return { tratada: false, motivo: "sem_migration" };
  const cfg = cfgIa.mesclarComPadrao((await auto.lerConfigJson(empresaId)).ia_atendente);
  if (!cfg.ativo) return { tratada: false, motivo: "desligado" };
  if (!(await temRecurso(empresaId, "whatsapp")) || !(await temRecurso(empresaId, "ia"))) return { tratada: false, motivo: "sem_recurso" };

  if (cfg.quando === "fora_do_horario") {
    const a = await auto.obterAutomacao(empresaId);
    if (!a.usar_horario || horario.dentroDoHorario(a, agora)) return { tratada: false, motivo: "dentro_do_horario" };
  }

  const [[conv]] = await db.query("SELECT * FROM whatsapp_conversas WHERE id = ? AND empresa_id = ?", [conversaId, empresaId]);
  if (!conv) return { tratada: false, motivo: "sem_conversa" };
  if (conv.atendente_id) return { tratada: false, motivo: "com_atendente" };
  if (conv.chatbot_estado === "humano" && conv.chatbot_em && (agora - new Date(conv.chatbot_em)) < JANELA_HUMANO_H * 3600 * 1000) return { tratada: true, motivo: "humano" };

  const temAuto = await temColuna("whatsapp_mensagens", "automatica");
  const [[humano]] = await db.query(
    `SELECT COUNT(*) AS n FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao = 'out' ${temAuto ? "AND automatica = 0" : ""}
       AND criado_em >= DATE_SUB(NOW(), INTERVAL ${JANELA_HUMANO_H} HOUR)`,
    [empresaId, conversaId]
  );
  if (Number(humano.n) > 0) return { tratada: false, motivo: "equipe_respondeu" };
  if (conv.telefone && (await naoPerturbe.estaBloqueado(empresaId, conv.telefone))) return { tratada: false, motivo: "optout" };

  const chave = `${empresaId}:${conversaId}`;
  if (emAndamento.has(chave)) { pendentes.set(chave, m); return { tratada: true, motivo: "em_andamento" }; }
  emAndamento.add(chave);
  let reservou = false;
  let reservouDia = false;
  try {
    if (reprocesso) {
      // A resposta anterior ja pode ter lido a mensagem da rajada: so responde de novo se a ultima mensagem e' do cliente.
      const [[ult]] = await db.query("SELECT direcao FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao IN ('in','out') ORDER BY id DESC LIMIT 1", [empresaId, conversaId]);
      if (!ult || ult.direcao !== "in") return { tratada: true, motivo: "ja_respondida" };
    }
    const temIa = await temColuna("whatsapp_mensagens", "ia");
    if (temIa) {
      const [[r]] = await db.query(
        "SELECT COUNT(*) AS n FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao = 'out' AND ia = 1 AND criado_em >= DATE_SUB(NOW(), INTERVAL 1 HOUR)",
        [empresaId, conversaId]
      );
      if (Number(r.n) >= cfg.limite_por_conversa_hora) {
        await entregarAoHumano(empresaId, conv, cfg, "limite de respostas da IA por hora nesta conversa", agora);
        return { tratada: true, motivo: "limite_conversa" };
      }
    }
    let limite;
    try {
      const st = await obterStatus(empresaId);
      if (!st || typeof st !== "object") throw new Error("status vazio");
      limite = st.ia_respostas_mes == null ? null : Number(st.ia_respostas_mes); // null so com status obtido = ilimitado
    }
    catch (err) {
      // sem o status do plano nao ha como saber a cota: NAO reserva (null seria "ilimitado") e entrega a um humano
      console.warn(`[ia-atendente] status do plano indisponivel (empresa ${empresaId}):`, err.message);
      await entregarAoHumano(empresaId, conv, cfg, "não foi possível conferir o limite da IA", agora);
      return { tratada: true, motivo: "status_indisponivel" };
    }
    reservou = await iaUso.reservar(empresaId, limite);
    if (!reservou) {
      await entregarAoHumano(empresaId, conv, cfg, "limite mensal de respostas da IA atingido", agora);
      return { tratada: true, motivo: "limite_mensal" };
    }
    // Teto de seguranca por empresa por dia (vale tambem para plano ilimitado)
    reservouDia = tetoDia.reservar(empresaId);
    if (!reservouDia) {
      await iaUso.devolver(empresaId); reservou = false;
      await entregarAoHumano(empresaId, conv, cfg, "teto diário de segurança de respostas da IA atingido", agora);
      return { tratada: true, motivo: "teto_diario" };
    }

    const [linhas] = await db.query(
      "SELECT direcao, texto FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao IN ('in','out') ORDER BY id DESC LIMIT ?",
      [empresaId, conversaId, MAX_MSGS]
    );
    const historico = montarHistorico((linhas || []).slice().reverse());
    if (!historico.length) { await devolverReserva(empresaId); reservou = false; reservouDia = false; return { tratada: false, motivo: "sem_historico" }; }

    const ctx = { empresaId, conv, simulado: false, transferir: null };
    const empresaNome = await nomeDaEmpresa(empresaId);
    let res;
    try { res = await executar(cfg, ctx, historico, empresaNome); }
    catch (err) { res = { falha: `erro: ${err.status || ""} ${err.message}`.slice(0, 120), ferramentas: [], tokens: { entrada: 0, saida: 0 } }; }
    if (res.tokens?.entrada || res.tokens?.saida) await iaUso.registrarTokens(empresaId, res.tokens.entrada, res.tokens.saida);

    if (res.transferir) {
      await entregarAoHumano(empresaId, conv, cfg, res.transferir.motivo, agora);
      return { tratada: true, motivo: "transferida" };
    }
    if (res.falha) {
      console.warn("[ia-atendente] falha:", res.falha);
      await devolverReserva(empresaId); reservou = false; reservouDia = false;
      await entregarAoHumano(empresaId, conv, cfg, `a IA não conseguiu responder (${res.falha})`, agora);
      return { tratada: true, motivo: "falha" };
    }
    // Primeira resposta da IA nesta conversa: apresenta-se como assistente virtual.
    let texto = res.texto;
    if (temIa) {
      const [[ja]] = await db.query("SELECT COUNT(*) AS n FROM whatsapp_mensagens WHERE empresa_id = ? AND conversa_id = ? AND direcao = 'out' AND ia = 1", [empresaId, conversaId]);
      if (Number(ja.n) === 0 && cfg.msg_identificacao) texto = `${cfgIa.renderizar(cfg.msg_identificacao, { empresa: empresaNome, nome: conv.nome })}\n\n${texto}`;
    }
    try { await enviar(empresaId, conv, texto); }
    catch (err) {
      console.warn("[ia-atendente] envio falhou:", err.message);
      await devolverReserva(empresaId); reservou = false; reservouDia = false;
      return { tratada: false, motivo: "envio_falhou" };
    }
    return { tratada: true, motivo: "respondida" };
  } catch (err) {
    // Excecao depois da reserva da cota: devolve (a resposta nao saiu) e deixa o erro subir como antes.
    if (reservou) { reservou = false; await iaUso.devolver(empresaId).catch(() => {}); }
    if (reservouDia) { reservouDia = false; tetoDia.devolver(empresaId); }
    throw err;
  } finally {
    emAndamento.delete(chave);
  }
}

/**
 * @returns {Promise<{tratada: boolean, motivo?: string}>} tratada = a IA assumiu a mensagem (nao dispara a resposta automatica)
 * Rajada: mensagens que chegam enquanto a conversa esta sendo respondida ficam pendentes e, ao fim da resposta em curso,
 * a conversa e processada de novo (ate MAX_REPROCESSOS vezes, uma por mensagem nova) com o historico atualizado.
 */
async function processar(empresaId, conversaId, m, agora = new Date()) {
  const chave = `${empresaId}:${conversaId}`;
  let r;
  try { r = await processarUnico(empresaId, conversaId, m, agora); }
  catch (err) { pendentes.delete(chave); throw err; } // excecao: nao deixa a entrada presa no Map
  if (r.motivo === "em_andamento") return r; // marcada como pendente: quem esta respondendo cuida dela
  for (let i = 0; i < MAX_REPROCESSOS && pendentes.has(chave); i += 1) {
    const ultima = pendentes.get(chave);
    pendentes.delete(chave);
    try { await processarUnico(empresaId, conversaId, ultima, new Date(), { reprocesso: true }); }
    catch (err) { console.warn("[ia-atendente] reprocesso da rajada falhou:", err.message); break; }
  }
  pendentes.delete(chave); // nada fica para tras (e o Map nao cresce)
  return r;
}

/** Simulacao para a tela "Testar": nao envia, nao reserva cota, ferramentas com dados de exemplo. */
async function testar(empresaId, cfg, textoCliente) {
  const texto = limparDados(textoCliente);
  if (!texto) throw Object.assign(new Error("Escreva a mensagem do cliente."), { status: 400 });
  const ctx = { empresaId, conv: null, simulado: true, transferir: null };
  const res = await executar(cfg, ctx, [{ role: "user", texto }], await nomeDaEmpresa(empresaId));
  if (res.tokens?.entrada || res.tokens?.saida) await iaUso.registrarTokens(empresaId, res.tokens.entrada, res.tokens.saida);
  return res;
}

module.exports = { processar, processarUnico, testar, executar, montarHistorico, executarFerramenta };
