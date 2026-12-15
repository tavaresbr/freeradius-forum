import { useState, useEffect, useRef, useCallback } from "react";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";
import { useAuth } from "../../contexts/AuthContext";
import useTabelasMobile from "../../hooks/useTabelasMobile";
import ToggleTema from "../../components/ToggleTema";

const BASE = "/api/update-publish";
const req = (metodo, url = "", dados) =>
  axios({
    method: metodo,
    url: BASE + url,
    data: dados,
    headers: { Authorization: `Bearer ${localStorage.getItem("admin_token")}` },
  }).then((r) => r.data);
const erroDe = (e, padrao) => e?.response?.data?.message || e?.response?.data?.error || padrao;

const cartao = "bg-[#1a1d27] border border-gray-800 rounded-xl p-4 sm:p-6 min-w-0";
const campo =
  "w-full min-w-0 bg-[#0f111a] border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-600 focus:outline-none focus:border-blue-500";
const btnAzul = "px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-sm disabled:opacity-50 disabled:cursor-not-allowed";
const btnCinza = "px-4 py-2 bg-gray-700 hover:bg-gray-600 text-gray-300 rounded-lg text-sm disabled:opacity-50 disabled:cursor-not-allowed";
const btnVermelho = "px-3 py-1 bg-red-600/20 text-red-400 rounded hover:bg-red-600/30 text-xs disabled:opacity-40";
const btnPeq = "px-3 py-1 bg-blue-600/20 text-blue-400 rounded hover:bg-blue-600/30 text-xs disabled:opacity-40";
const btnAmarelo = "px-3 py-1 bg-yellow-600/20 text-yellow-400 rounded hover:bg-yellow-600/30 text-xs disabled:opacity-40";

const fmtData = (d) => {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return d;
  }
};
const fmtTam = (n) => {
  if (n == null) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
};

function Aviso({ tipo = "erro", children }) {
  const cores = {
    erro: "bg-red-900/20 border-red-700/40 text-red-400",
    ok: "bg-green-900/20 border-green-700/40 text-green-400",
    aviso: "bg-yellow-900/20 border-yellow-700/40 text-yellow-300",
    info: "bg-blue-900/20 border-blue-700/40 text-blue-300",
  };
  return <div className={`px-4 py-3 rounded-lg border text-sm break-words ${cores[tipo]}`}>{children}</div>;
}

function copiar(texto) {
  try {
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(texto);
  } catch {
    /* cai no plano B */
  }
  const t = document.createElement("textarea");
  t.value = texto;
  document.body.appendChild(t);
  t.select();
  try { document.execCommand("copy"); } catch { /* sem permissão */ }
  document.body.removeChild(t);
  return Promise.resolve();
}

function BotaoCopiar({ texto }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      className={btnPeq}
      onClick={() => copiar(texto).then(() => { setOk(true); setTimeout(() => setOk(false), 2000); })}
    >
      {ok ? "Copiado!" : "Copiar"}
    </button>
  );
}

// Grupo de arquivos com caixa de seleção, filtro e rolagem interna.
function GrupoArquivos({ titulo, cor, itens, marcados, onMudar, filtro }) {
  const visiveis = itens.filter((p) => !filtro || p.toLowerCase().includes(filtro.toLowerCase()));
  const todosVisiveisMarcados = visiveis.length > 0 && visiveis.every((p) => marcados.has(p));
  const alternarTodos = () => {
    const n = new Set(marcados);
    visiveis.forEach((p) => (todosVisiveisMarcados ? n.delete(p) : n.add(p)));
    onMudar(n);
  };
  const alternar = (p) => {
    const n = new Set(marcados);
    n.has(p) ? n.delete(p) : n.add(p);
    onMudar(n);
  };
  return (
    <div className="border border-gray-800 rounded-lg min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-gray-800">
        <span className={`text-sm font-semibold ${cor}`}>
          {titulo} ({marcados.size} de {itens.length} marcados)
        </span>
        {itens.length > 0 && (
          <label className="flex items-center gap-2 text-xs text-gray-400 cursor-pointer">
            <input type="checkbox" checked={todosVisiveisMarcados} onChange={alternarTodos} />
            Selecionar todos
          </label>
        )}
      </div>
      {itens.length === 0 ? (
        <p className="px-3 py-3 text-xs text-gray-500">Nada aqui.</p>
      ) : (
        <ul className="max-h-60 overflow-y-auto divide-y divide-gray-800/60">
          {visiveis.map((p) => (
            <li key={p}>
              <label className="flex items-start gap-2 px-3 py-1.5 text-xs font-mono text-gray-300 cursor-pointer hover:bg-white/5">
                <input type="checkbox" className="mt-0.5 shrink-0" checked={marcados.has(p)} onChange={() => alternar(p)} />
                <span className="break-all min-w-0">{p}</span>
              </label>
            </li>
          ))}
          {visiveis.length === 0 && <li className="px-3 py-2 text-xs text-gray-500">Nenhum arquivo com esse texto.</li>}
        </ul>
      )}
    </div>
  );
}

export default function PublicarAtualizacao() {
  const raizRef = useRef(null);
  useTabelasMobile(raizRef);
  const { user, isSuperAdmin, logout } = useAuth();
  const navigate = useNavigate();

  const [confirmar, setConfirmar] = useState(null);

  // status
  const [status, setStatus] = useState(null);
  const [statusErro, setStatusErro] = useState("");

  // detectar
  const [detectando, setDetectando] = useState(false);
  const [tirandoSnap, setTirandoSnap] = useState(false);
  const [detMsg, setDetMsg] = useState(null);
  const [det, setDet] = useState(null);
  const [selAlt, setSelAlt] = useState(new Set());
  const [selNov, setSelNov] = useState(new Set());
  const [selRem, setSelRem] = useState(new Set());
  const [filtro, setFiltro] = useState("");

  // publicar
  const [descricao, setDescricao] = useState("");
  const [changelog, setChangelog] = useState("");
  const [sql, setSql] = useState("");
  const [publicando, setPublicando] = useState(false);
  const [pubMsg, setPubMsg] = useState(null);

  // lista
  const [lista, setLista] = useState(null);
  const [listaErro, setListaErro] = useState("");
  const [listaMsg, setListaMsg] = useState(null);
  const [excluindo, setExcluindo] = useState(null);
  const [detalhe, setDetalhe] = useState(null); // { carregando, erro, dados }

  // autorizados
  const [aut, setAut] = useState(null);
  const [autErro, setAutErro] = useState("");
  const [autMsg, setAutMsg] = useState(null);
  const [novoNome, setNovoNome] = useState("");
  const [novoEmail, setNovoEmail] = useState("");
  const [criando, setCriando] = useState(false);
  const [chaveMostrada, setChaveMostrada] = useState(null); // { nome, email, chave }
  const [ocupado, setOcupado] = useState(null);

  useEffect(() => {
    if (!isSuperAdmin) navigate(`/admin/${user?.empresa_slug || "default"}`);
  }, []);

  const carregarStatus = useCallback(() => {
    req("get", "/status").then((d) => { setStatus(d); setStatusErro(""); })
      .catch((e) => setStatusErro(erroDe(e, "Não foi possível ver o estado da publicação.")));
  }, []);
  const carregarLista = useCallback(() => {
    req("get", "").then((d) => { setLista(Array.isArray(d) ? d : []); setListaErro(""); })
      .catch((e) => { setLista([]); setListaErro(erroDe(e, "Não foi possível carregar as atualizações publicadas.")); });
  }, []);
  const carregarAut = useCallback(() => {
    req("get", "/autorizados").then((d) => { setAut(Array.isArray(d) ? d : []); setAutErro(""); })
      .catch((e) => { setAut([]); setAutErro(erroDe(e, "Não foi possível carregar os servidores autorizados.")); });
  }, []);

  useEffect(() => {
    carregarStatus();
    carregarLista();
    carregarAut();
  }, []);

  // ---------- 1. detectar ----------
  const tirarSnapshot = async () => {
    setTirandoSnap(true);
    setDetMsg(null);
    try {
      const d = await req("post", "/snapshot");
      setDetMsg({ tipo: "ok", texto: `${d.message || "Retrato tirado."} (${d.total ?? 0} arquivos, ${d.total_tables ?? 0} tabelas)` });
      setDet(null);
      carregarStatus();
    } catch (e) {
      setDetMsg({ tipo: "erro", texto: erroDe(e, "Não foi possível tirar o retrato.") });
    } finally {
      setTirandoSnap(false);
      setConfirmar(null);
    }
  };

  const detectar = async () => {
    setDetectando(true);
    setDetMsg(null);
    try {
      const d = await req("post", "/detect-changes");
      setDet(d);
      setSelAlt(new Set(d.alterados || []));
      setSelNov(new Set(d.novos || []));
      setSelRem(new Set(d.removidos || []));
      if (d.suggested_migrations_sql) setSql(d.suggested_migrations_sql);
      setFiltro("");
      if (!d.total && !d.schema_total) setDetMsg({ tipo: "info", texto: "Nenhuma alteração encontrada desde o último retrato." });
      carregarStatus();
    } catch (e) {
      setDetMsg({ tipo: "erro", texto: erroDe(e, "Não foi possível detectar as alterações.") });
    } finally {
      setDetectando(false);
    }
  };

  // ---------- 2. publicar ----------
  const blocosSql = sql.split(/\r?\n/).reduce(
    (acc, linha) => {
      if (linha.trim() === "---") acc.push([]);
      else acc[acc.length - 1].push(linha);
      return acc;
    },
    [[]]
  ).map((b) => b.join("\n").trim()).filter(Boolean);
  const totalArquivos = selAlt.size + selNov.size + selRem.size;
  const podePublicar = descricao.trim().length > 0 && (totalArquivos > 0 || blocosSql.length > 0) && !publicando;

  const publicar = async () => {
    setPublicando(true);
    setPubMsg(null);
    try {
      const files = [
        ...[...selAlt].map((path) => ({ path, action: "update" })),
        ...[...selNov].map((path) => ({ path, action: "create" })),
        ...[...selRem].map((path) => ({ path, action: "delete" })),
      ];
      const d = await req("post", "/create", {
        descricao: descricao.trim(),
        changelog: changelog.trim(),
        files,
        migrations: blocosSql,
      });
      setPubMsg({ tipo: "ok", texto: `${d.message || "Atualização publicada."} Número: ${d.id}` });
      setDescricao("");
      setChangelog("");
      setSql("");
      setDet(null);
      setSelAlt(new Set());
      setSelNov(new Set());
      setSelRem(new Set());
      carregarLista();
      carregarStatus();
    } catch (e) {
      setPubMsg({ tipo: "erro", texto: erroDe(e, "Não foi possível publicar a atualização.") });
    } finally {
      setPublicando(false);
      setConfirmar(null);
    }
  };

  // ---------- 3. lista ----------
  const ver = async (id) => {
    setDetalhe({ carregando: true });
    try {
      setDetalhe({ dados: await req("get", `/${encodeURIComponent(id)}`) });
    } catch (e) {
      setDetalhe({ erro: erroDe(e, "Não foi possível abrir esta atualização.") });
    }
  };
  const excluir = async (id) => {
    setExcluindo(id);
    setListaMsg(null);
    try {
      await req("delete", `/${encodeURIComponent(id)}`);
      setListaMsg({ tipo: "ok", texto: "Atualização excluída." });
      carregarLista();
    } catch (e) {
      setListaMsg({ tipo: "erro", texto: erroDe(e, "Não foi possível excluir.") });
    } finally {
      setExcluindo(null);
      setConfirmar(null);
    }
  };

  // ---------- 4. autorizados ----------
  const autorizar = async (e) => {
    e.preventDefault();
    setCriando(true);
    setAutMsg(null);
    try {
      const d = await req("post", "/autorizados", { nome: novoNome.trim(), email: novoEmail.trim() });
      setChaveMostrada({ nome: d.nome, email: d.email, chave: d.chave });
      setNovoNome("");
      setNovoEmail("");
      carregarAut();
    } catch (er) {
      setAutMsg({ tipo: "erro", texto: erroDe(er, "Não foi possível autorizar este servidor.") });
    } finally {
      setCriando(false);
    }
  };
  const agir = async (chave, fn, sucesso) => {
    setOcupado(chave);
    setAutMsg(null);
    try {
      await fn();
      if (sucesso) setAutMsg({ tipo: "ok", texto: sucesso });
      carregarAut();
    } catch (er) {
      setAutMsg({ tipo: "erro", texto: erroDe(er, "Não foi possível concluir a ação.") });
    } finally {
      setOcupado(null);
      setConfirmar(null);
    }
  };
  const alternarAtivo = (a) => agir(`ativo:${a.id}`, () => req("put", `/autorizados/${a.id}`, { ativo: !a.ativo }), a.ativo ? "Servidor bloqueado." : "Servidor liberado.");
  const novaChave = (a) =>
    agir(`chave:${a.id}`, async () => {
      const d = await req("post", `/autorizados/${a.id}/nova-chave`);
      setChaveMostrada({ nome: a.nome, email: a.email, chave: d.chave, nova: true });
    });
  const remover = (a) => agir(`rem:${a.id}`, () => req("delete", `/autorizados/${a.id}`), "Servidor removido da lista.");

  const endereco = window.location.origin;
  const linhasEnv = chaveMostrada
    ? `UPDATE_ACCESS_KEY=${chaveMostrada.chave}\nUPDATE_SERVER_URL=${endereco}`
    : "";

  const grupos = det
    ? [
        { t: "Alterados", c: "text-yellow-400", itens: det.alterados || [], sel: selAlt, set: setSelAlt },
        { t: "Novos", c: "text-green-400", itens: det.novos || [], sel: selNov, set: setSelNov },
        { t: "Removidos", c: "text-red-400", itens: det.removidos || [], sel: selRem, set: setSelRem },
      ]
    : [];
  const sc = det?.schema_changes || {};
  const nTab = (k) => (Array.isArray(sc[k]) ? sc[k].length : sc[k] && typeof sc[k] === "object" ? Object.keys(sc[k]).length : 0);

  return (
    <div ref={raizRef} className="super-pagina painel min-h-screen bg-[#0f111a] text-gray-300 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto space-y-6 min-w-0">
        {/* Cabeçalho */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-bold text-white">Publicar atualização</h1>
            <p className="text-gray-500 mt-1 text-sm">Envie novas versões do sistema para os servidores autorizados.</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <ToggleTema className="text-gray-400" />
            <Link to="/super" className={btnCinza}>Voltar</Link>
            <button onClick={() => { logout(); navigate("/login"); }} className="px-4 py-2 bg-red-600/20 text-red-400 rounded-lg hover:bg-red-600/30 text-sm">
              Sair
            </button>
          </div>
        </div>

        {/* Avisos de status */}
        <div className="space-y-3">
          {statusErro && <Aviso>{statusErro}</Aviso>}
          {status && status.tabelas_ok === false && (
            <Aviso tipo="aviso">As tabelas da publicação ainda não existem neste servidor. Rode as migrations pendentes (node migrations/&lt;número&gt;_*.js) e recarregue a página.</Aviso>
          )}
          {status && (status.assinatura_configurada ? (
            <Aviso tipo="ok">Pacotes assinados.</Aviso>
          ) : (
            <Aviso tipo="aviso">Os pacotes estão saindo SEM assinatura. Rode <code className="font-mono">node scripts/gerar-chave-update.js</code> neste servidor e coloque a linha UPDATE_SIGNING_KEY no .env.</Aviso>
          ))}
          {status && status.has_snapshot === false && (
            <Aviso tipo="aviso">Tire o primeiro retrato do sistema antes de detectar alterações.</Aviso>
          )}
        </div>

        {/* 1. Detectar */}
        <section className={cartao}>
          <h2 className="text-lg font-semibold text-white">1. Detectar o que mudou</h2>
          <p className="text-xs text-gray-500 mt-1">
            O retrato marca o estado atual como ponto de partida. Use só na primeira vez ou para descartar mudanças pendentes.
          </p>
          <div className="flex flex-wrap gap-3 mt-4">
            {confirmar === "snap" ? (
              <>
                <button className={btnAmarelo + " !py-2 !text-sm"} disabled={tirandoSnap} onClick={tirarSnapshot}>
                  {tirandoSnap ? "Aguarde..." : "Confirmar: tirar retrato"}
                </button>
                <button className={btnCinza} disabled={tirandoSnap} onClick={() => setConfirmar(null)}>Cancelar</button>
              </>
            ) : (
              <button className={btnCinza} disabled={tirandoSnap || detectando} onClick={() => setConfirmar("snap")}>
                Tirar retrato agora (snapshot)
              </button>
            )}
            <button className={btnAzul} disabled={detectando || tirandoSnap} onClick={detectar}>
              {detectando ? "Procurando..." : "Detectar alterações"}
            </button>
          </div>
          {confirmar === "snap" && (
            <p className="text-xs text-yellow-300 mt-2">Isso descarta as mudanças que ainda não foram publicadas. Tem certeza?</p>
          )}
          {detMsg && <div className="mt-4"><Aviso tipo={detMsg.tipo}>{detMsg.texto}</Aviso></div>}

          {det && (
            <div className="mt-5 space-y-4">
              <input
                value={filtro}
                onChange={(e) => setFiltro(e.target.value)}
                placeholder="Filtrar arquivos por texto"
                className={campo}
              />
              <div className="grid gap-4">
                {grupos.map((g) => (
                  <GrupoArquivos key={g.t} titulo={g.t} cor={g.c} itens={g.itens} marcados={g.sel} onMudar={g.set} filtro={filtro} />
                ))}
              </div>
              <div className="border border-gray-800 rounded-lg px-3 py-2 text-sm">
                <span className="text-gray-400">Mudanças no banco de dados: </span>
                <span className="text-white">
                  {nTab("tabelas_novas")} tabela(s) nova(s), {nTab("tabelas_alteradas")} alterada(s), {nTab("tabelas_removidas")} removida(s)
                </span>
                {det.suggested_migrations_sql && <p className="text-xs text-gray-500 mt-1">Os comandos sugeridos foram colocados no passo 2. Revise antes de publicar.</p>}
              </div>
            </div>
          )}
        </section>

        {/* 2. Descrever e publicar */}
        <section className={cartao}>
          <h2 className="text-lg font-semibold text-white">2. Descrever e publicar</h2>
          <div className="space-y-4 mt-4">
            <div>
              <label className="block text-sm text-gray-400 mb-1">Descrição (obrigatória)</label>
              <input value={descricao} maxLength={500} onChange={(e) => setDescricao(e.target.value)} className={campo} placeholder="Ex.: Correções no portal de vouchers" />
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-1">O que mudou (opcional)</label>
              <textarea value={changelog} maxLength={5000} rows={4} onChange={(e) => setChangelog(e.target.value)} className={campo} placeholder="Explique em linguagem simples o que ficou diferente." />
            </div>
            <div>
              <label className="block text-sm text-gray-400 mb-1">Comandos de banco (SQL)</label>
              <textarea value={sql} rows={6} onChange={(e) => setSql(e.target.value)} className={campo + " font-mono text-xs"} spellCheck={false} />
              <p className="text-xs text-gray-500 mt-1">Um bloco por alteração, separados por uma linha com ---. Revise antes de publicar.</p>
            </div>
            <p className="text-sm text-gray-400">{totalArquivos} arquivo(s) e {blocosSql.length} comando(s) de banco serão enviados.</p>
            <div className="flex flex-wrap gap-3">
              {confirmar === "pub" ? (
                <>
                  <button className={btnAzul + " !bg-green-600 hover:!bg-green-500"} disabled={!podePublicar} onClick={publicar}>
                    {publicando ? "Publicando..." : "Confirmar publicação"}
                  </button>
                  <button className={btnCinza} disabled={publicando} onClick={() => setConfirmar(null)}>Cancelar</button>
                </>
              ) : (
                <button className={btnAzul} disabled={!podePublicar} onClick={() => setConfirmar("pub")}>Publicar atualização</button>
              )}
            </div>
            {pubMsg && <Aviso tipo={pubMsg.tipo}>{pubMsg.texto}</Aviso>}
          </div>
        </section>

        {/* 3. Publicadas */}
        <section className={cartao}>
          <h2 className="text-lg font-semibold text-white mb-3">Atualizações publicadas</h2>
          {listaErro && <Aviso>{listaErro}</Aviso>}
          {listaMsg && <div className="mb-3"><Aviso tipo={listaMsg.tipo}>{listaMsg.texto}</Aviso></div>}
          {lista === null ? (
            <p className="text-sm text-gray-500">Carregando...</p>
          ) : lista.length === 0 ? (
            <p className="text-sm text-gray-500">Nenhuma atualização publicada ainda.</p>
          ) : (
            <div className="border border-gray-800 rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-gray-800 text-gray-500">
                    <th className="text-left p-3">Id</th>
                    <th className="text-left p-3">Descrição</th>
                    <th className="text-left p-3">Data</th>
                    <th className="text-center p-3">Arquivos</th>
                    <th className="text-center p-3">Banco</th>
                    <th className="text-center p-3">Ações</th>
                  </tr>
                </thead>
                <tbody>
                  {lista.map((u) => (
                    <tr key={u.id} className="border-b border-gray-800/50">
                      <td className="p-3 font-mono text-xs break-all">{u.id}</td>
                      <td className="p-3 text-gray-200 break-words">{u.descricao}</td>
                      <td className="p-3">{fmtData(u.criado_em)}</td>
                      <td className="p-3 text-center">{u.total_files ?? 0}</td>
                      <td className="p-3 text-center">{u.total_migrations ?? 0}</td>
                      <td className="p-3">
                        <div className="flex flex-wrap items-center justify-center gap-2">
                          <button className={btnPeq} onClick={() => ver(u.id)}>Ver</button>
                          {confirmar === `del:${u.id}` ? (
                            <>
                              <button className={btnVermelho} disabled={excluindo === u.id} onClick={() => excluir(u.id)}>
                                {excluindo === u.id ? "Excluindo..." : "Confirmar exclusão"}
                              </button>
                              <button className={btnPeq} onClick={() => setConfirmar(null)}>Cancelar</button>
                            </>
                          ) : (
                            <button className={btnVermelho} onClick={() => setConfirmar(`del:${u.id}`)}>Excluir</button>
                          )}
                        </div>
                        {confirmar === `del:${u.id}` && (
                          <p className="text-xs text-yellow-300 mt-2 text-center">Servidores que ainda não aplicaram esta atualização deixam de recebê-la.</p>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* 4. Autorizados */}
        <section className={cartao}>
          <h2 className="text-lg font-semibold text-white">Servidores autorizados a receber</h2>
          <p className="text-xs text-gray-500 mt-1">
            Só os servidores desta lista conseguem baixar as atualizações. Cada um usa o e-mail na tela "Atualizar sistema" e a chave no arquivo .env.
          </p>
          <form onSubmit={autorizar} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] mt-4 items-end">
            <div className="min-w-0">
              <label className="block text-sm text-gray-400 mb-1">Nome</label>
              <input required value={novoNome} onChange={(e) => setNovoNome(e.target.value)} className={campo} placeholder="Ex.: Servidor do cliente João" />
            </div>
            <div className="min-w-0">
              <label className="block text-sm text-gray-400 mb-1">E-mail</label>
              <input required type="email" value={novoEmail} onChange={(e) => setNovoEmail(e.target.value)} className={campo} placeholder="cliente@email.com" />
            </div>
            <button type="submit" className={btnAzul} disabled={criando}>{criando ? "Autorizando..." : "Autorizar"}</button>
          </form>
          {autMsg && <div className="mt-4"><Aviso tipo={autMsg.tipo}>{autMsg.texto}</Aviso></div>}

          {chaveMostrada && (
            <div className="mt-4 border-2 border-yellow-500/60 bg-yellow-900/10 rounded-xl p-4 space-y-3 min-w-0">
              <p className="text-sm text-yellow-200 font-semibold">
                {chaveMostrada.nova ? "Nova chave" : "Servidor autorizado"}: {chaveMostrada.nome} ({chaveMostrada.email})
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <code className="font-mono text-sm text-white bg-[#0f111a] border border-gray-700 rounded px-2 py-1 break-all min-w-0">{chaveMostrada.chave}</code>
                <BotaoCopiar texto={chaveMostrada.chave} />
              </div>
              <p className="text-xs text-gray-300">
                Guarde agora: ela não aparece de novo. No servidor que vai receber, coloque no backend/.env a linha UPDATE_ACCESS_KEY=&lt;chave&gt; e reinicie (pm2 restart hotspot-api). Lá também precisa existir UPDATE_SERVER_URL=https://&lt;endereço deste painel&gt;.
              </p>
              <pre className="font-mono text-xs bg-[#0f111a] border border-gray-700 rounded p-2 whitespace-pre-wrap break-all text-gray-200">{linhasEnv}</pre>
              <div className="flex flex-wrap gap-2">
                <BotaoCopiar texto={linhasEnv} />
                <button className={btnPeq} onClick={() => setChaveMostrada(null)}>Já guardei, fechar</button>
              </div>
            </div>
          )}

          <div className="mt-4">
            {autErro && <Aviso>{autErro}</Aviso>}
            {aut === null ? (
              <p className="text-sm text-gray-500">Carregando...</p>
            ) : aut.length === 0 ? (
              <p className="text-sm text-gray-500">Nenhum servidor autorizado ainda.</p>
            ) : (
              <div className="border border-gray-800 rounded-lg overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-800 text-gray-500">
                      <th className="text-left p-3">Nome</th>
                      <th className="text-left p-3">E-mail</th>
                      <th className="text-left p-3">Situação</th>
                      <th className="text-left p-3">Último acesso</th>
                      <th className="text-center p-3">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {aut.map((a) => (
                      <tr key={a.id} className="border-b border-gray-800/50">
                        <td className="p-3 text-gray-200 break-words">{a.nome}</td>
                        <td className="p-3 break-all">{a.email}</td>
                        <td className="p-3">
                          <span className={`px-2 py-1 rounded text-xs ${a.ativo ? "bg-green-900/30 text-green-400" : "bg-red-900/30 text-red-400"}`}>
                            {a.ativo ? "Ativo" : "Bloqueado"}
                          </span>
                        </td>
                        <td className="p-3">{a.ultimo_acesso_em ? fmtData(a.ultimo_acesso_em) : "Nunca"}</td>
                        <td className="p-3">
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            <button className={btnPeq} disabled={ocupado === `ativo:${a.id}`} onClick={() => alternarAtivo(a)}>
                              {a.ativo ? "Bloquear" : "Liberar"}
                            </button>
                            {confirmar === `chave:${a.id}` ? (
                              <>
                                <button className={btnAmarelo} disabled={ocupado === `chave:${a.id}`} onClick={() => novaChave(a)}>
                                  {ocupado === `chave:${a.id}` ? "Gerando..." : "Confirmar nova chave"}
                                </button>
                                <button className={btnPeq} onClick={() => setConfirmar(null)}>Cancelar</button>
                              </>
                            ) : (
                              <button className={btnAmarelo} onClick={() => setConfirmar(`chave:${a.id}`)}>Gerar nova chave</button>
                            )}
                            {confirmar === `rem:${a.id}` ? (
                              <>
                                <button className={btnVermelho} disabled={ocupado === `rem:${a.id}`} onClick={() => remover(a)}>
                                  {ocupado === `rem:${a.id}` ? "Removendo..." : "Confirmar remoção"}
                                </button>
                                <button className={btnPeq} onClick={() => setConfirmar(null)}>Cancelar</button>
                              </>
                            ) : (
                              <button className={btnVermelho} onClick={() => setConfirmar(`rem:${a.id}`)}>Remover</button>
                            )}
                          </div>
                          {confirmar === `chave:${a.id}` && <p className="text-xs text-yellow-300 mt-2 text-center">A chave antiga deixa de funcionar.</p>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Modal Ver */}
      {detalhe && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onClick={() => setDetalhe(null)}>
          <div className="bg-[#1a1d27] border border-gray-800 rounded-xl p-4 sm:p-6 max-w-3xl w-full max-h-[85vh] flex flex-col min-w-0" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3 gap-2">
              <h3 className="text-white text-lg font-semibold">Detalhes da atualização</h3>
              <button onClick={() => setDetalhe(null)} className="text-gray-500 hover:text-gray-300" aria-label="Fechar">✕</button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-4 min-w-0">
              {detalhe.carregando && <p className="text-sm text-gray-500">Carregando...</p>}
              {detalhe.erro && <Aviso>{detalhe.erro}</Aviso>}
              {detalhe.dados && (
                <>
                  <div>
                    <p className="text-white font-medium break-words">{detalhe.dados.descricao}</p>
                    <p className="text-xs text-gray-500">{fmtData(detalhe.dados.criado_em)} · <span className="font-mono break-all">{detalhe.dados.id}</span></p>
                    {detalhe.dados.changelog && <p className="text-sm text-gray-300 mt-2 whitespace-pre-wrap break-words">{detalhe.dados.changelog}</p>}
                  </div>
                  <div>
                    <p className="text-sm text-gray-400 mb-1">Arquivos ({detalhe.dados.files?.length || 0})</p>
                    <ul className="max-h-60 overflow-y-auto border border-gray-800 rounded-lg divide-y divide-gray-800/60">
                      {(detalhe.dados.files || []).map((f, i) => (
                        <li key={i} className="px-3 py-1.5 text-xs flex flex-wrap gap-x-2">
                          <span className="text-blue-300 uppercase shrink-0">{f.action === "create" ? "novo" : f.action === "delete" ? "remover" : "alterar"}</span>
                          <span className="font-mono break-all min-w-0 flex-1">{f.file_path}</span>
                          {f.tamanho != null && <span className="text-gray-500">{fmtTam(f.tamanho)}</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-sm text-gray-400 mb-1">Comandos de banco ({detalhe.dados.migrations?.length || 0})</p>
                    <div className="space-y-2">
                      {(detalhe.dados.migrations || []).map((m, i) => (
                        <pre key={i} className="font-mono text-xs bg-[#0d1117] border border-gray-800 rounded p-2 whitespace-pre-wrap break-all text-gray-200 max-h-48 overflow-y-auto">{m.sql_content}</pre>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <button className={btnCinza} onClick={() => setDetalhe(null)}>Fechar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
