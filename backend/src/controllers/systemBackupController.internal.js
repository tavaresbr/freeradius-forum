"use strict";

const db = require("../../db");
const childProcess = require("child_process");
const { idSeguro } = require("../utils/caminhoSeguro");
const path = require("path");
const fs = require("fs");

const PROJECT_ROOT = "/var/www/hotspot";
const BACKUPS_DIR = path.join(PROJECT_ROOT, "backups");

const MAX_SAIDA = 1024 * 1024; // so guardamos o final da saida/erro (mensagens), nunca o dump

/**
 * Executa um comando SEM shell e sem bloquear o event loop.
 * opts: { cwd, env, timeout (ms), inputFile (stdin), umask077 }
 * Expira => mata o processo e rejeita com err.code === "ETIMEDOUT".
 */
function executar(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const timeout = opts.timeout || 600000;
    let comando = cmd;
    let argv = args || [];
    if (opts.umask077) {
      comando = "sh";
      argv = ["-c", 'umask 077; exec "$@"', "sh", cmd, ...argv];
    }
    let entrada = null;
    let stdio = ["ignore", "pipe", "pipe"];
    if (opts.inputFile) {
      entrada = fs.openSync(opts.inputFile, "r");
      stdio = [entrada, "pipe", "pipe"];
    }
    const fechar = () => { if (entrada !== null) { try { fs.closeSync(entrada); } catch {} entrada = null; } };
    let filho;
    try {
      // detached: o filho vira lider de um grupo proprio, para matarmos tambem os netos
      // (npm run build deixa vite/node segurando o pipe). Sem unref: o pai continua dono dele.
      filho = childProcess.spawn(comando, argv, { cwd: opts.cwd, env: opts.env || process.env, stdio, detached: true });
    } catch (e) { fechar(); return reject(e); }
    let stderr = "";
    let stdout = "";
    let terminou = false;
    const junta = (atual, d) => (atual + d).slice(-MAX_SAIDA);
    if (filho.stdout) filho.stdout.on("data", (d) => { stdout = junta(stdout, d); });
    if (filho.stderr) filho.stderr.on("data", (d) => { stderr = junta(stderr, d); });
    const soltarPipes = () => {
      for (const s of [filho.stdout, filho.stderr, filho.stdin]) {
        try { if (s && typeof s.destroy === "function") s.destroy(); } catch {}
      }
    };
    const matarGrupo = () => {
      try {
        if (filho.pid) process.kill(-filho.pid, "SIGKILL");
        else filho.kill("SIGKILL");
      } catch {
        try { filho.kill("SIGKILL"); } catch {}
      }
    };
    const fim = (err) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(timer);
      fechar();
      if (err) return reject(err);
      resolve({ stdout, stderr });
    };
    const timer = setTimeout(() => {
      if (terminou) return;
      matarGrupo();
      soltarPipes(); // nao espera o "close": netos podem segurar o pipe
      const e = new Error(`${cmd} excedeu o tempo limite de ${Math.round(timeout / 1000)}s`);
      e.code = "ETIMEDOUT";
      fim(e);
    }, timeout);
    filho.on("error", (e) => fim(e));
    filho.on("close", (code, signal) => {
      if (code !== 0) {
        const e = new Error(`${cmd} terminou com codigo ${code ?? signal}: ${String(stderr).trim().slice(-500)}`);
        e.code = code;
        return fim(e);
      }
      fim(null);
    });
  });
}

// Trava unica: apply de atualizacao e restore de backup nunca rodam ao mesmo tempo.
let travaAtual = null;
function tomarTrava(nome) {
  if (travaAtual) return { ok: false, emAndamento: travaAtual };
  travaAtual = nome;
  return { ok: true };
}
function liberarTrava(nome) {
  if (travaAtual === nome) travaAtual = null;
}
function travaEmAndamento() { return travaAtual; }

// Se o processo nao reiniciar depois de um apply/restore (fora do PM2, ou restart que nao pegou
// este processo) a trava ficaria presa para sempre. Depois de TERMINADO, ela expira sozinha.
const TRAVA_EXPIRA_MS = 15 * 60 * 1000;
function liberarTravaApos(nome, ms = TRAVA_EXPIRA_MS) {
  const t = setTimeout(() => {
    if (travaAtual === nome) {
      console.warn(`[trava] "${nome}" expirou apos ${Math.round(ms / 60000)} min sem o processo reiniciar; liberando`);
      travaAtual = null;
    }
  }, ms);
  if (t.unref) t.unref();
  return t;
}

// Variaveis de ambiente do FRONTEND: o PM2 roda com NODE_ENV=production e `npm install` assim
// REMOVE as devDependencies (vite/tailwind), quebrando o build.
// So o `npm install` usa isto; o build roda com envBuildFrontend (production).
function envFrontend() {
  return { ...process.env, NODE_ENV: "development" };
}
function envBuildFrontend() {
  return { ...process.env, NODE_ENV: "production" };
}

// So o app do hotspot (nunca `pm2 restart all`, que derruba outros apps do servidor).
function nomeAppPm2() {
  const n = String(process.env.PM2_APP_NAME || "").trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(n) ? n : "hotspot-api";
}
async function reiniciarApp() {
  const nome = nomeAppPm2();
  try {
    await executar("pm2", ["restart", nome], { timeout: 60000 });
  } catch (e) {
    console.warn(`[pm2] restart de "${nome}" falhou (${e && e.message}); tentando "restart all"`);
    await executar("pm2", ["restart", "all"], { timeout: 60000 });
  }
}

const MODO_DIR = 0o700;
const MODO_ARQ = 0o600;
const TIMEOUT_DUMP = 30 * 60 * 1000;
const TIMEOUT_TAR = 30 * 60 * 1000;

function backupsParaManter() {
  const n = parseInt(process.env.BACKUP_MANTER, 10);
  return Number.isInteger(n) ? Math.max(3, n) : 10;
}

/**
 * Apaga os backups mais antigos, mantendo os N mais recentes (BACKUP_MANTER, padrao 10, minimo 3).
 * So remove diretorios DENTRO de BACKUPS_DIR e nunca o backup recem-criado (idNovo).
 */
async function aplicarRetencao(idNovo) {
  const manter = backupsParaManter();
  const [todos] = await db.execute("SELECT id, tipo, db_dump_path FROM system_backups ORDER BY id DESC");
  if (!Array.isArray(todos)) return 0;
  // Backup manual (tipo ou pasta "manual-...") nunca entra na contagem nem e apagado.
  const ehManual = (b) => b.tipo === "manual" || path.basename(path.dirname(String(b.db_dump_path || ""))).startsWith("manual-");
  const rows = todos.filter((b) => !ehManual(b));
  const raiz = path.resolve(BACKUPS_DIR) + path.sep;
  let removidos = 0;
  for (const b of rows.slice(manter)) {
    if (Number(b.id) === Number(idNovo)) continue;
    const dir = b.db_dump_path ? path.resolve(path.dirname(b.db_dump_path)) : null;
    if (dir && dir.startsWith(raiz)) {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {
        console.error(`[backup] nao removeu ${dir}:`, e.message);
        continue;
      }
    } else if (dir) {
      continue; // caminho fora da pasta de backups: nunca apaga
    }
    await db.execute("DELETE FROM system_backups WHERE id = ?", [b.id]);
    removidos++;
  }
  if (removidos) console.log(`[backup] retencao: ${removidos} backup(s) antigo(s) removido(s), mantidos ${manter}`);
  return removidos;
}

/**
 * Internal helper — creates a backup without req/res.
 * Returns { backupId, backupDir, dbDumpPath, filesZipPath }
 */
async function criarBackupInterno(updateId, tipo) {
  if (updateId && !idSeguro(updateId)) throw new Error("update_id inválido");

  // Ensure backups directory exists (so o dono le: o dump tem hashes, tokens e CPFs)
  fs.mkdirSync(BACKUPS_DIR, { recursive: true, mode: MODO_DIR });
  try { fs.chmodSync(BACKUPS_DIR, MODO_DIR); } catch {}

  // Build backup directory name
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  // Diretorio SEMPRE novo por execucao: um retry nunca sobrescreve o backup bom anterior.
  const base = updateId ? `${updateId}-${timestamp}` : `manual-${timestamp}`;
  let backupDir = path.join(BACKUPS_DIR, base);
  for (let i = 1; ; i++) {
    try {
      fs.mkdirSync(backupDir, { mode: MODO_DIR }); // sem recursive: falha se ja existe
      break;
    } catch (e) {
      if (e.code !== "EEXIST" || i > 50) throw e;
      backupDir = path.join(BACKUPS_DIR, `${base}-${i}`);
    }
  }
  try { fs.chmodSync(backupDir, MODO_DIR); } catch {}

  // Paths
  const dbDumpPath = path.join(backupDir, "database.sql");
  const filesZipPath = path.join(backupDir, "files.tar.gz");

  // --- MySQL dump ---
  const host = process.env.DB_HOST || "127.0.0.1";
  const port = process.env.DB_PORT || "3306";
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD;
  const dbName = process.env.DB_NAME;

  // senha por variavel de ambiente: nunca na linha de comando (aparece em ps e nas mensagens de erro)
  try {
    await executar("mysqldump", ["-h", host, "-P", String(port), "-u", String(user), "--single-transaction", "--quick", `--result-file=${dbDumpPath}`, String(dbName)], {
      env: { ...process.env, MYSQL_PWD: password || "" },
      timeout: TIMEOUT_DUMP,
      umask077: true,
    });
  } catch (e) {
    throw new Error(e && e.code === "ETIMEDOUT"
      ? "Falha ao exportar o banco (mysqldump): tempo limite excedido"
      : "Falha ao exportar o banco (mysqldump)");
  }
  try { fs.chmodSync(dbDumpPath, MODO_ARQ); } catch {}

  // --- Zip project files ---
  // Files/dirs to include (relative to PROJECT_ROOT), excluding node_modules
  const includeTargets = [
    "backend/src",
    "backend/server.js",
    "backend/package.json",
    "backend/routes",
    "frontend/src",
    "frontend/package.json",
    "frontend/vite.config.js",
  ]
    .filter((t) => fs.existsSync(path.join(PROJECT_ROOT, t)))
    ;

  await executar("tar", ["czf", filesZipPath, "--exclude=*/node_modules/*", ...includeTargets], {
    cwd: PROJECT_ROOT,
    timeout: TIMEOUT_TAR,
    umask077: true,
  });
  try { fs.chmodSync(filesZipPath, MODO_ARQ); } catch {}

  // --- Record in DB ---
  const tipoFinal = tipo || (updateId ? "pre_update" : "manual");
  const [result] = await db.execute(
    `INSERT INTO system_backups (update_id, tipo, db_dump_path, files_zip_path) VALUES (?, ?, ?, ?)`,
    [updateId || null, tipoFinal, dbDumpPath, filesZipPath]
  );

  try {
    await aplicarRetencao(result.insertId);
  } catch (e) {
    console.error("[backup] retencao falhou:", e && e.message);
  }

  return {
    backupId: result.insertId,
    backupDir,
    dbDumpPath,
    filesZipPath,
  };
}

module.exports = { criarBackupInterno, executar, tomarTrava, liberarTrava, travaEmAndamento, liberarTravaApos, envFrontend, envBuildFrontend, nomeAppPm2, reiniciarApp, aplicarRetencao, backupsParaManter, TRAVA_EXPIRA_MS, BACKUPS_DIR, PROJECT_ROOT };
