#!/usr/bin/env node
/**
 * Diagnóstico de desempenho das consultas do radacct (SÓ LEITURA: SELECT e EXPLAIN, não altera nada).
 * Uso:   cd /var/www/hotspot/backend && node scripts/diagnostico-radacct.js [empresa_id]
 * Mostra: tamanho das tabelas, índices do radacct, collation das colunas usadas em JOIN e, para cada consulta
 * pesada das telas (Sessões ativas, Logs de sessões, Dashboard, saldo), o plano do MySQL e o tempo real (teto de 20 s).
 * As consultas abaixo são cópias das usadas em controllers/radiusController, radiusLogsController, dashboardController
 * e utils/leadUtils: se alguma mudar lá, atualize aqui.
 */
const db = require("../db");

const TETO_MS = 20000;
const U = "COLLATE utf8mb4_unicode_ci";

async function main() {
  const conn = await db.getConnection();
  try {
    await conn.query(`SET SESSION max_execution_time = ${TETO_MS}`).catch(() => {});
    let empresaId = Number(process.argv[2]);
    if (!Number.isInteger(empresaId) || empresaId <= 0) {
      const [[e]] = await conn.query("SELECT id FROM empresas ORDER BY id LIMIT 1");
      empresaId = e.id;
    }
    console.log(`\n=== Diagnóstico radacct (empresa ${empresaId}) ===\n`);

    // 1. Tamanhos
    const cont = async (rot, sql) => {
      try { const [[r]] = await conn.query(sql); console.log(`${rot.padEnd(34)} ${Number(r.n).toLocaleString("pt-BR")}`); }
      catch (err) { console.log(`${rot.padEnd(34)} (erro: ${err.code || err.message})`); }
    };
    console.log("-- Tamanho das tabelas");
    await cont("radacct (linhas)", "SELECT COUNT(*) n FROM radacct");
    await cont("radacct (sessões abertas)", "SELECT COUNT(*) n FROM radacct WHERE acctstoptime IS NULL");
    await cont("radacct (últimos 30 dias)", "SELECT COUNT(*) n FROM radacct WHERE acctstarttime >= NOW() - INTERVAL 30 DAY");
    await cont("leads", "SELECT COUNT(*) n FROM leads");
    await cont("connection_logs", "SELECT COUNT(*) n FROM connection_logs");
    await cont("radcheck", "SELECT COUNT(*) n FROM radcheck");

    // 2. Índices e collations
    console.log("\n-- Índices do radacct (coluna : índice)");
    const [idx] = await conn.query("SHOW INDEX FROM radacct");
    console.log(idx.map((i) => `${i.Column_name}:${i.Key_name}`).join("  ") || "(nenhum)");
    console.log("\n-- Collation das colunas usadas em JOIN (se diferir de utf8mb4_unicode_ci, o COLLATE das consultas impede o índice)");
    const [cols] = await conn.query(
      `SELECT TABLE_NAME t, COLUMN_NAME c, COLLATION_NAME col FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND (
          (TABLE_NAME = 'radacct' AND COLUMN_NAME IN ('username','nasipaddress','callingstationid')) OR
          (TABLE_NAME = 'mikrotiks' AND COLUMN_NAME = 'ip') OR
          (TABLE_NAME = 'radius_users' AND COLUMN_NAME = 'username') OR
          (TABLE_NAME = 'leads' AND COLUMN_NAME = 'mac'))`);
    cols.forEach((c) => console.log(`${(c.t + "." + c.c).padEnd(28)} ${c.col}`));

    // 3. Consultas
    const consultas = [
      ["Sessões ativas (tela Sessões)", `
        SELECT ra.username, ll.cpf, ra.callingstationid AS mac, ra.acctstarttime,
          (SELECT GREATEST(CAST(rc.value AS SIGNED) - (
              SELECT COALESCE(SUM(IF(r2.acctstoptime IS NULL, UNIX_TIMESTAMP() - UNIX_TIMESTAMP(r2.acctstarttime), r2.acctsessiontime)), 0)
                FROM radacct r2
               WHERE r2.username ${U} = ra.username ${U}
                 AND r2.acctstarttime >= COALESCE((SELECT MAX(ru2.liberado_em) FROM radius_users ru2 WHERE ru2.username ${U} = ra.username ${U}), '1970-01-01 00:00:00')
            ), 0)
             FROM radcheck rc WHERE rc.username ${U} = ra.username ${U} AND rc.attribute = 'Max-All-Session' LIMIT 1) AS restante_segundos
        FROM radacct ra
        LEFT JOIN mikrotiks m ON m.ip ${U} = ra.nasipaddress ${U}
        LEFT JOIN radius_users ru ON ru.username ${U} = ra.username ${U}
        LEFT JOIN (SELECT mac, empresa_id, MAX(cpf) AS cpf FROM leads GROUP BY mac, empresa_id) ll
               ON ll.mac ${U} = ra.callingstationid ${U} AND ll.empresa_id = COALESCE(m.empresa_id, ru.empresa_id)
        WHERE ra.acctstoptime IS NULL AND COALESCE(m.empresa_id, ru.empresa_id) = ${empresaId}
        ORDER BY ra.acctstarttime DESC`],
      ["Logs de sessões: contagem (tela Logs)", `
        SELECT COUNT(*) AS total FROM radacct ra
        LEFT JOIN mikrotiks m ON m.ip ${U} = ra.nasipaddress ${U}
        LEFT JOIN radius_users ru ON ru.username ${U} = ra.username ${U}
        LEFT JOIN nas n ON n.nasname = ra.nasipaddress
        WHERE COALESCE(m.empresa_id, ru.empresa_id, IF(BINARY LEFT(ra.username, ${String(`e${empresaId}_`).length}) = 'e${empresaId}_', ${empresaId}, NULL)) = ${empresaId}`],
      ["Logs de sessões: 1ª página (50 linhas)", `
        SELECT ra.username, ra.callingstationid, ra.acctstarttime, ra.acctstoptime FROM radacct ra
        LEFT JOIN mikrotiks m ON m.ip ${U} = ra.nasipaddress ${U}
        LEFT JOIN radius_users ru ON ru.username ${U} = ra.username ${U}
        LEFT JOIN nas n ON n.nasname = ra.nasipaddress
        WHERE COALESCE(m.empresa_id, ru.empresa_id, IF(BINARY LEFT(ra.username, ${String(`e${empresaId}_`).length}) = 'e${empresaId}_', ${empresaId}, NULL)) = ${empresaId}
        ORDER BY COALESCE(ra.acctstoptime, ra.acctstarttime) DESC LIMIT 50 OFFSET 0`],
      ["Dashboard: conectados por equipamento", `
        SELECT m.nome, (SELECT COUNT(DISTINCT ra.username) FROM radacct ra
            LEFT JOIN radius_users ru ON ru.username ${U} = ra.username ${U}
           WHERE ra.acctstoptime IS NULL AND (ra.nasipaddress ${U} = m.ip ${U}
             OR (ru.nas_id = m.id AND ru.empresa_id = m.empresa_id AND NOT EXISTS (SELECT 1 FROM mikrotiks m2 WHERE m2.ip ${U} = ra.nasipaddress ${U})))) AS conectados
        FROM mikrotiks m WHERE m.empresa_id = ${empresaId}`],
      ["Saldo do cliente (por login/pagamento)", `
        SELECT COALESCE(SUM(IF(acctstoptime IS NULL, UNIX_TIMESTAMP() - UNIX_TIMESTAMP(acctstarttime), acctsessiontime)), 0) AS usado
          FROM radacct WHERE username = (SELECT username FROM radacct ORDER BY radacctid DESC LIMIT 1)
           AND acctstarttime >= '1970-01-01 00:00:00'`],
    ];

    console.log("\n-- Consultas pesadas (plano do MySQL + tempo real; teto 20 s)");
    for (const [nome, sql] of consultas) {
      console.log(`\n* ${nome}`);
      try {
        const [plano] = await conn.query(`EXPLAIN ${sql}`);
        plano.forEach((p) => {
          const ruim = (p.table === "ra" || p.table === "r2" || p.table === "radacct") && (p.type === "ALL" || !p.key);
          console.log(`   ${String(p.table).padEnd(9)} tipo=${String(p.type).padEnd(7)} índice=${String(p.key).padEnd(24)} linhas~${p.rows}${ruim ? "   <-- SEM ÍNDICE (varre a tabela)" : ""}`);
        });
      } catch (err) { console.log(`   EXPLAIN falhou: ${err.code || err.message}`); }
      const t0 = Date.now();
      try {
        const [r] = await conn.query(sql);
        console.log(`   tempo real: ${Date.now() - t0} ms (${r.length} linha(s) devolvida(s))`);
      } catch (err) {
        console.log(err.code === "ER_QUERY_TIMEOUT" || /maximum statement execution time/i.test(err.message || "")
          ? `   tempo real: MAIS DE ${TETO_MS / 1000} s (interrompida)` : `   erro: ${err.code || err.message}`);
      }
    }
    console.log("\nPronto. Envie esta saída inteira para análise.");
  } finally {
    conn.release();
    await db.end();
  }
}

main().catch((err) => { console.error("Falhou:", err.message); process.exit(1); });
