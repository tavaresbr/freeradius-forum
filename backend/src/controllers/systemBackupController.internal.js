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

const MODO_DIR = 0o700;
const MODO_ARQ = 0o600;
const TIMEOUT_DUMP = 30 * 60 * 1000;
const TIMEOUT_TAR = 30 * 60 * 1000;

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
    await executar("mysqldump", ["-h", host, "-P", String(port), "-u", String(user), `--result-file=${dbDumpPath}`, String(dbName)], {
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

  return {
    backupId: result.insertId,
    backupDir,
    dbDumpPath,
    filesZipPath,
  };
}

module.exports = { criarBackupInterno, executar, tomarTrava, liberarTrava, travaEmAndamento, BACKUPS_DIR, PROJECT_ROOT };
