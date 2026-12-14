"use strict";
// Baixa um arquivo no roteador (`/tool/fetch`) e CONFIRMA o resultado. A resposta da API e' pouco
// confiavel: `safeWrite` devolve a mensagem de erro como texto (nao lanca), e em alguns modelos a
// resposta expira mesmo com o arquivo gravado. Sucesso = a API devolveu linhas sem `status=failed`
// ou o arquivo apareceu/mudou em `/file/print`. Qualquer outra coisa e' FALHA (antes so "timeout" era).

const esperarPadrao = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Corrida com prazo que limpa o timer (nao deixa timeout pendurado segurando o processo). */
function comPrazo(promessa, ms, valorTimeout) {
  let t;
  const prazo = new Promise((resolve) => { t = setTimeout(() => resolve(valorTimeout), ms); });
  return Promise.race([promessa, prazo]).finally(() => clearTimeout(t));
}

/** Escrita que nunca lanca: devolve as linhas da resposta, ou uma string (erro/"timeout"). */
function escritaSegura(conn, path, args, timeoutMs) {
  return comPrazo(conn.write(path, args).catch((e) => String((e && (e.message || e.errno)) || "erro")), timeoutMs, "timeout");
}

async function lerArquivo(conn, caminho, timeoutMs = 8000) {
  const lista = await comPrazo(
    conn.write("/file/print", ["=.proplist=name,size,creation-time"]).then((r) => (Array.isArray(r) ? r : [])).catch(() => []),
    timeoutMs, []
  );
  return lista.find((f) => f && f.name === caminho) || null;
}

function fetchFalhou(r) {
  if (typeof r === "string") return true; // erro do roteador ou "timeout"
  if (Array.isArray(r)) return r.some((linha) => linha && String(linha.status || "").toLowerCase() === "failed");
  return false;
}

/**
 * @param {object} conn conexao RouterOS ja conectada
 * @param {{urlHttps?: string, urlHttp?: string, dstPath: string, timeoutMs?: number, tentativasConfirmacao?: number, esperar?: Function}} o
 * @returns {Promise<{ok: boolean, via?: "HTTPS"|"HTTP", confirmado?: boolean, motivos: string[]}>}
 */
async function baixarArquivo(conn, { urlHttps, urlHttp, dstPath, timeoutMs = 20000, tentativasConfirmacao = 3, esperar = esperarPadrao }) {
  const motivos = [];
  const antes = await lerArquivo(conn, dstPath);

  const confirmar = async () => {
    for (let i = 0; i < tentativasConfirmacao; i++) {
      if (i > 0) await esperar(3000);
      const depois = await lerArquivo(conn, dstPath);
      if (!depois || !(Number(depois.size) > 0)) continue;
      if (!antes || depois["creation-time"] !== antes["creation-time"]) return true;
    }
    return false;
  };

  const tentativas = [];
  if (urlHttps) tentativas.push({ via: "HTTPS", args: [`=url=${urlHttps}`, `=dst-path=${dstPath}`, "=mode=https", "=check-certificate=no"] });
  if (urlHttp) tentativas.push({ via: "HTTP", args: [`=url=${urlHttp}`, `=dst-path=${dstPath}`, "=mode=http"] });

  for (const t of tentativas) {
    const r = await escritaSegura(conn, "/tool/fetch", t.args, timeoutMs);
    if (!fetchFalhou(r)) return { ok: true, via: t.via, confirmado: false, motivos };
    if (await confirmar()) return { ok: true, via: t.via, confirmado: true, motivos };
    motivos.push(`${t.via}: ${typeof r === "string" ? r : "falha no download"}`);
  }
  return { ok: false, motivos };
}

module.exports = { baixarArquivo, lerArquivo, fetchFalhou };
