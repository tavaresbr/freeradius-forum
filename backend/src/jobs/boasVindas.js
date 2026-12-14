// Rede de seguranca das mensagens da plataforma a empresas novas. Cron a cada 10 min (server.js).
//  1. Boas-vindas que nao saiu no cadastro (WhatsApp da plataforma desconectado, etc.): empresas criadas nas
//     ultimas 24 h com boas_vindas_em NULL (ligar o recurso nunca dispara o historico antigo).
//  2. Lembrete de ativacao (opcional, desligado por padrao): 48 h-7 d depois do cadastro, sem equipamento.
const db = require("../../db");
const { enviarBoasVindas, enviarLembreteAtivacao, obterConfig, plataformaId } = require("../services/boasVindasEmpresa");
const { temColuna } = require("../utils/schemaCache");
const { criarTrava } = require("../utils/travaJob");

const MAX_POR_RODADA = 5;
const INTERVALO_MS = [3000, 8000];
const REPETIR_APOS_MS = 60 * 60 * 1000; // empresa que falhou (ou nao enviou) so e tentada de novo depois de 1 h
const trava = criarTrava("boas-vindas", 15 * 60 * 1000);
// empresa -> momento da ultima tentativa que nao enviou (memoria do processo). Sem isso as pendentes que falham
// sempre (telefone ruim, etc.) ocupavam o LIMIT de cada rodada por 24 h e travavam as demais.
const ultimaTentativa = { boasVindas: new Map(), lembrete: new Map() };
function recentes(mapa) {
  const agora = Date.now();
  const ids = [];
  for (const [id, t] of mapa) { if (agora - t < REPETIR_APOS_MS) ids.push(id); else mapa.delete(id); }
  return ids;
}
const clausulaExcluir = (ids, col) => (ids.length ? `AND ${col} NOT IN (${ids.map(() => "?").join(",")})` : "");
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const intervalo = () => INTERVALO_MS[0] + Math.floor(Math.random() * (INTERVALO_MS[1] - INTERVALO_MS[0]));

async function boasVindas() {
  if (!trava.tentar()) return;
  const geracao = trava.ultima;
  try {
    if (!(await temColuna("empresas", "boas_vindas_em"))) return;
    const cfg = await obterConfig();
    let enviadas = 0;

    if (cfg.ativo) {
      const pulaB = recentes(ultimaTentativa.boasVindas);
      const [pend] = await db.query(
        `SELECT id FROM empresas WHERE boas_vindas_em IS NULL AND id <> ? AND criado_em >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
          ${clausulaExcluir(pulaB, "id")}
          ORDER BY id LIMIT ${MAX_POR_RODADA}`, [plataformaId(), ...pulaB]);
      for (const e of pend) {
        const r = await enviarBoasVindas(e.id);
        // Sem WhatsApp da plataforma nao adianta insistir nas demais nesta rodada.
        if (r.motivo === "whatsapp_desconectado" || r.motivo === "desligada") break;
        if (r.ok) { enviadas++; await dormir(intervalo()); }
        else ultimaTentativa.boasVindas.set(e.id, Date.now());
      }
    }

    if (cfg.lembrete_ativacao.ativo && enviadas < MAX_POR_RODADA) {
      const pulaL = recentes(ultimaTentativa.lembrete);
      const base = `SELECT e.id FROM empresas e
          WHERE e.id <> ? AND e.ativo = 1 AND e.criado_em <= DATE_SUB(NOW(), INTERVAL 48 HOUR) AND e.criado_em >= DATE_SUB(NOW(), INTERVAL 7 DAY)
            AND NOT EXISTS (SELECT 1 FROM mikrotiks m WHERE m.empresa_id = e.id)
            ${clausulaExcluir(pulaL, "e.id")}`;
      let cand;
      try {
        // Quem ja recebeu o lembrete (empresa_historico) sai na propria SQL: nao ocupa o LIMIT.
        [cand] = await db.query(
          `${base} AND NOT EXISTS (SELECT 1 FROM empresa_historico h WHERE h.empresa_id = e.id AND h.acao = 'lembrete_ativacao')
          ORDER BY e.id LIMIT ${MAX_POR_RODADA}`, [plataformaId(), ...pulaL]);
      } catch (err) {
        if (err.code !== "ER_NO_SUCH_TABLE") throw err;
        cand = []; // sem a tabela de historico nao ha como garantir "1 vez": nao envia (igual ao servico)
      }
      for (const e of cand) {
        if (enviadas >= MAX_POR_RODADA) break;
        const r = await enviarLembreteAtivacao(e.id);
        if (r.motivo === "whatsapp_desconectado") break;
        if (r.ok) { enviadas++; await dormir(intervalo()); }
        else ultimaTentativa.lembrete.set(e.id, Date.now());
      }
    }
  } catch (err) {
    console.error("[boasVindas] erro:", err.message);
  } finally {
    trava.soltar(geracao);
  }
}

module.exports = boasVindas;
module.exports.ultimaTentativa = ultimaTentativa;

if (require.main === module) {
  boasVindas().then(() => process.exit(0));
}
