import { useState, useEffect } from "react";
import CamposEmpresa, { CAMPOS_EMPRESA_VAZIOS, mascaraCnpj, mascaraCpf } from "../../components/CamposEmpresa";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import ToggleTema from "../../components/ToggleTema";
import { estadoEmpresa, textoPrazo, filtrarEmpresas, ordenarEmpresas, contarEstados, empresasParaCsv, ORDENS_LISTA } from "../../utils/empresasFiltro";

const ETIQUETA = {
  ativa: ["Ativa", "bg-teal-600/20 text-teal-500"], teste: ["Teste", "bg-blue-600/20 text-blue-500"],
  vencida: ["Vencida", "bg-red-600/20 text-red-500"], suspensa: ["Suspensa", "bg-gray-600/30 text-gray-400"], sem: ["Sem assinatura", "bg-gray-600/20 text-gray-400"],
};
const iniciais = (n) => String(n || "?").trim().split(/\s+/).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
const doc = (e) => (e.tipo_pessoa === "PF" ? (e.cpf ? mascaraCpf(e.cpf) : "") : e.cnpj || "");

export default function Empresas() {
  const { isSuperAdmin } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [empresas, setEmpresas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [editId, setEditId] = useState(null);
  const [erro, setErro] = useState(null);
  const [filtro, setFiltro] = useState({ busca: "", estado: "todas", plano: "todos", tipo: "todos", semEquip: false, semAdmin: false, vence7: false });
  const [ordem, setOrdem] = useState("recentes");
  const [visao, setVisao] = useState(() => localStorage.getItem("empresas_visao") || "cartoes");
  const [marcadas, setMarcadas] = useState([]);
  const [massa, setMassa] = useState(null); // { acao, motivo, dias }
  const [massaMsg, setMassaMsg] = useState(null);
  const [massaBusy, setMassaBusy] = useState(false);
  const [form, setForm] = useState({ nome: "", cnpj: "", email: "", telefone: "", ...CAMPOS_EMPRESA_VAZIOS });

  const token = localStorage.getItem("admin_token");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  useEffect(() => {
    if (!isSuperAdmin) {
      navigate("/admin");
      return;
    }
    fetchEmpresas();
  }, []);

  // /super/empresas?editar=<id> (link "Cadastro" do painel) abre direto o cadastro da empresa
  useEffect(() => {
    const id = searchParams.get("editar");
    if (!id || loading) return;
    const empresa = empresas.find((e) => String(e.id) === id);
    if (empresa) handleEdit(empresa);
    setSearchParams({}, { replace: true });
  }, [loading, empresas]);

  const fetchEmpresas = async () => {
    try {
      const res = await fetch("/api/empresas", { headers });
      if (res.ok) setEmpresas(await res.json());
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErro(null);
    try {
      const url = editId ? `/api/empresas/${editId}` : "/api/empresas";
      const method = editId ? "PUT" : "POST";
      const res = await fetch(url, { method, headers, body: JSON.stringify(form) });
      if (res.ok) {
        setShowModal(false);
        setEditId(null);
        setForm({ nome: "", cnpj: "", email: "", telefone: "", ...CAMPOS_EMPRESA_VAZIOS });
        fetchEmpresas();
      } else {
        const data = await res.json().catch(() => ({}));
        setErro(data.message || "Erro ao salvar");
      }
    } catch (err) {
      setErro("Erro de conexão");
    }
  };

  const handleEdit = (empresa) => {
    setEditId(empresa.id);
    setForm({
      nome: empresa.nome, cnpj: mascaraCnpj(empresa.cnpj || ""), email: empresa.email, telefone: empresa.telefone || "",
      ...Object.fromEntries(Object.keys(CAMPOS_EMPRESA_VAZIOS).map((k) => [k, empresa[k] || ""])),
    });
    setShowModal(true);
  };

  const handleDelete = async (id) => {
    if (!confirm("Deseja realmente deletar esta empresa?")) return;
    try {
      await fetch(`/api/empresas/${id}`, { method: "DELETE", headers });
      fetchEmpresas();
    } catch (err) {
      console.error(err);
    }
  };

  const contagem = contarEstados(empresas);
  const planos = [...new Set(empresas.map((e) => e.assinatura_plano_nome).filter(Boolean))].sort();
  const lista = ordenarEmpresas(filtrarEmpresas(empresas, filtro), ordem);
  const setF = (k, v) => { setFiltro((f) => ({ ...f, [k]: v })); setMarcadas([]); };
  const alternar = (id) => setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  const todasMarcadas = lista.length > 0 && lista.every((e) => marcadas.includes(e.id));
  const mudarVisao = (v) => { setVisao(v); localStorage.setItem("empresas_visao", v); };

  const exportar = () => {
    const blob = new Blob([empresasParaCsv(lista)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `empresas-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const executarMassa = async () => {
    const { acao, motivo, dias } = massa;
    if (String(motivo || "").trim().length < 3) { setMassaMsg("Informe o motivo (mínimo 3 caracteres)."); return; }
    setMassaBusy(true); setMassaMsg(null);
    let ok = 0; const falhas = [];
    for (const id of marcadas) {
      const e = empresas.find((x) => x.id === id);
      try {
        const body = acao === "gratificacao" ? { dias: Number(dias) || 7, motivo } : { motivo };
        const r = await fetch(`/api/plataforma/empresas/${id}/${acao}`, { method: "POST", headers, body: JSON.stringify(body) });
        if (r.ok) ok += 1; else falhas.push(`${e?.nome || id}: ${(await r.json().catch(() => ({}))).message || "erro"}`);
      } catch { falhas.push(`${e?.nome || id}: erro de conexão`); }
    }
    setMassaBusy(false);
    await fetchEmpresas();
    if (falhas.length) { setMassaMsg(`${ok} concluída(s). Falhou: ${falhas.join(" | ")}`); setMarcadas([]); }
    else { setMassa(null); setMarcadas([]); setMassaMsg(null); }
  };

  const Acoes = ({ e }) => (
    <div className="flex flex-wrap gap-2">
      <Link to={`/admin/${e.slug}`} className="px-3 py-1.5 bg-blue-600/20 text-blue-400 rounded text-sm hover:bg-blue-600/30">Acessar</Link>
      <button onClick={() => handleEdit(e)} className="px-3 py-1.5 bg-yellow-600/20 text-yellow-400 rounded text-sm hover:bg-yellow-600/30">Editar</button>
      {e.slug !== "default" && <button onClick={() => handleDelete(e.id)} className="px-3 py-1.5 bg-red-600/20 text-red-400 rounded text-sm hover:bg-red-600/30">Deletar</button>}
    </div>
  );

  return (
    <div className="super-pagina painel min-h-screen bg-[#0f111a] text-gray-300 p-4 sm:p-8">
      <div className="max-w-6xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-8">
          <div>
            <Link to="/super" className="text-gray-500 hover:text-gray-300 text-sm mb-2 inline-block">
              &larr; Voltar ao Super Admin
            </Link>
            <h1 className="text-2xl font-bold text-white">Gerenciar Empresas</h1>
          </div>
          <div className="flex items-center gap-3">
          <ToggleTema className="text-gray-400" />
          <button
            onClick={() => { setEditId(null); setForm({ nome: "", cnpj: "", email: "", telefone: "", ...CAMPOS_EMPRESA_VAZIOS }); setShowModal(true); }}
            className="px-4 py-2 bg-green-600 text-white rounded-lg hover:bg-green-500 text-sm"
          >
            Nova Empresa
          </button>
          </div>
        </div>

        {loading ? (
          <p className="text-gray-500">Carregando...</p>
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mb-4">
              {[["todas", "Todas"], ["ativa", "Ativas"], ["teste", "Em teste"], ["vencida", "Vencidas"], ["suspensa", "Suspensas"]].map(([k, t]) => (
                <button key={k} type="button" onClick={() => setF("estado", k)}
                  className={`text-left bg-[#1a1d27] border rounded-xl px-4 py-2 cursor-pointer ${filtro.estado === k ? "border-blue-500" : "border-gray-800"}`}>
                  <span className={`block font-mono text-xl font-semibold ${k === "vencida" && contagem[k] ? "text-red-500" : "text-white"}`}>{contagem[k]}</span>
                  <span className="text-xs text-gray-500">{t}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap gap-2 mb-3">
              <input value={filtro.busca} onChange={(ev) => setF("busca", ev.target.value)} placeholder="Buscar por nome, e-mail, CNPJ/CPF ou slug…" aria-label="Buscar empresas"
                className="min-w-0 flex-1 basis-64 bg-[#1a1d27] border border-gray-800 text-white rounded-lg px-3 py-2 text-sm" />
              <select value={filtro.plano} onChange={(ev) => setF("plano", ev.target.value)} aria-label="Plano" className="bg-[#1a1d27] border border-gray-800 text-gray-300 rounded-lg px-3 py-2 text-sm">
                <option value="todos">Plano: todos</option>
                {planos.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
              <select value={filtro.tipo} onChange={(ev) => setF("tipo", ev.target.value)} aria-label="Tipo" className="bg-[#1a1d27] border border-gray-800 text-gray-300 rounded-lg px-3 py-2 text-sm">
                <option value="todos">Tipo: todos</option><option value="PJ">Empresa (PJ)</option><option value="PF">Pessoa física (PF)</option>
              </select>
              <select value={ordem} onChange={(ev) => setOrdem(ev.target.value)} aria-label="Ordenar" className="bg-[#1a1d27] border border-gray-800 text-gray-300 rounded-lg px-3 py-2 text-sm">
                {ORDENS_LISTA.map(([k, t]) => <option key={k} value={k}>Ordenar: {t}</option>)}
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 mb-4 text-xs">
              {[["semEquip", "Sem equipamento"], ["vence7", "Vence em 7 dias"], ["semAdmin", "Sem admin"]].map(([k, t]) => (
                <button key={k} type="button" onClick={() => setF(k, !filtro[k])} aria-pressed={filtro[k]}
                  className={`px-3 py-1.5 rounded-full border cursor-pointer ${filtro[k] ? "bg-white text-[#0F2533] border-white" : "bg-[#1a1d27] border-gray-800 text-gray-400"}`}>{t}</button>
              ))}
              <span className="text-gray-500 ml-1">{lista.length} de {empresas.length}</span>
              <div className="ml-auto flex gap-2">
                <button type="button" onClick={exportar} disabled={!lista.length} className="px-3 py-1.5 rounded-lg border border-gray-800 text-gray-300 disabled:opacity-40 cursor-pointer">Exportar CSV</button>
                <div className="flex rounded-lg border border-gray-800 overflow-hidden">
                  {[["cartoes", "Cartões"], ["tabela", "Tabela"]].map(([k, t]) => (
                    <button key={k} type="button" onClick={() => mudarVisao(k)} aria-pressed={visao === k} className={`px-3 py-1.5 cursor-pointer ${visao === k ? "bg-blue-600 text-white" : "text-gray-400"}`}>{t}</button>
                  ))}
                </div>
              </div>
            </div>

            {marcadas.length > 0 && (
              <div style={{ color: "#fff" }} className="mb-3 bg-[#0F2533] rounded-xl px-4 py-2 text-sm flex flex-wrap items-center gap-3">
                <span>{marcadas.length} selecionada(s)</span>
                {[["suspender", "Suspender"], ["reativar", "Reativar"], ["gratificacao", "Estender dias"]].map(([k, t]) => (
                  <button key={k} type="button" onClick={() => { setMassa({ acao: k, motivo: "", dias: 7 }); setMassaMsg(null); }} style={{ color: "#fff" }} className="underline cursor-pointer">{t}</button>
                ))}
                <button type="button" onClick={() => setMarcadas([])} style={{ color: "#cbd5e1" }} className="ml-auto cursor-pointer">Limpar</button>
              </div>
            )}
            {massaMsg && !massa && <p role="alert" className="mb-3 text-sm text-yellow-400">{massaMsg}</p>}

            {lista.length === 0 && <p className="text-gray-500 py-8 text-center">Nenhuma empresa encontrada com esses filtros.</p>}

            {visao === "cartoes" ? (
              <div className="space-y-3">
                {lista.map((e) => {
                  const st = estadoEmpresa(e); const [rot, cls] = ETIQUETA[st];
                  return (
                    <div key={e.id} className="bg-[#1a1d27] border border-gray-800 rounded-xl p-4 flex flex-col gap-3 sm:flex-row sm:items-center">
                      <div className="flex items-center gap-3 shrink-0">
                        <input type="checkbox" checked={marcadas.includes(e.id)} onChange={() => alternar(e.id)} aria-label={`Selecionar ${e.nome}`} className="w-4 h-4 shrink-0" />
                        <div className="w-10 h-10 shrink-0 rounded-full bg-blue-600/15 text-blue-500 font-bold flex items-center justify-center text-sm">{iniciais(e.nome)}</div>
                      </div>
                      <div className="min-w-0 flex-1">
                        <Link to={`/super/empresas/${e.id}`} className="font-medium text-white hover:text-blue-400 hover:underline"><span className="dado-sensivel">{e.nome}</span></Link>
                        <p className="text-sm text-gray-500 dado-sensivel break-words">{e.email} | slug: {e.slug}{doc(e) && ` | ${e.tipo_pessoa === "PF" ? "CPF" : "CNPJ"}: ${doc(e)}`}</p>
                        <p className="text-xs text-gray-500 mt-1 flex flex-wrap items-center gap-2">
                          <span className="px-2 py-0.5 rounded-full bg-gray-600/20">{e.tipo_pessoa === "PF" ? "PF" : "PJ"}</span>
                          <span className={`px-2 py-0.5 rounded-full font-semibold ${cls}`}>{rot}</span>
                          {e.total_mikrotiks || 0} equip. | {e.total_planos || 0} planos | {e.total_admins || 0} admins
                        </p>
                      </div>
                      <div className="text-xs text-gray-500 sm:text-right sm:w-44">
                        <b className="block text-sm text-gray-300">{e.assinatura_plano_nome || "Sem plano"}</b>{textoPrazo(e)}
                      </div>
                      <Acoes e={e} />
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="overflow-x-auto bg-[#1a1d27] border border-gray-800 rounded-xl">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs uppercase text-gray-500">
                    <th className="p-3"><input type="checkbox" checked={todasMarcadas} onChange={() => setMarcadas(todasMarcadas ? [] : lista.map((e) => e.id))} aria-label="Selecionar todas" /></th>
                    <th className="p-3">Empresa</th><th className="p-3">Documento</th><th className="p-3">Plano</th><th className="p-3">Status</th><th className="p-3">Prazo</th><th className="p-3">Equip.</th><th className="p-3">Admins</th><th className="p-3">Criada em</th><th className="p-3">Ações</th>
                  </tr></thead>
                  <tbody>
                    {lista.map((e) => {
                      const [rot, cls] = ETIQUETA[estadoEmpresa(e)];
                      return (
                        <tr key={e.id} className="border-t border-gray-800">
                          <td className="p-3"><input type="checkbox" checked={marcadas.includes(e.id)} onChange={() => alternar(e.id)} aria-label={`Selecionar ${e.nome}`} /></td>
                          <td className="p-3"><Link to={`/super/empresas/${e.id}`} className="text-white hover:underline dado-sensivel">{e.nome}</Link><div className="text-xs text-gray-500 dado-sensivel">{e.email}</div></td>
                          <td className="p-3 font-mono text-xs dado-sensivel">{doc(e) || "—"}</td>
                          <td className="p-3">{e.assinatura_plano_nome || "—"}</td>
                          <td className="p-3"><span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${cls}`}>{rot}</span></td>
                          <td className="p-3 text-xs">{textoPrazo(e)}</td>
                          <td className="p-3 font-mono">{e.total_mikrotiks || 0}</td>
                          <td className="p-3 font-mono">{e.total_admins || 0}</td>
                          <td className="p-3 text-xs">{e.criado_em ? new Date(e.criado_em).toLocaleDateString("pt-BR") : "—"}</td>
                          <td className="p-3"><Acoes e={e} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {massa && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
            <div className="bg-[#1a1d27] border border-gray-800 rounded-xl p-6 w-full max-w-md">
              <h2 className="text-lg font-bold text-white mb-1">
                {{ suspender: "Suspender", reativar: "Reativar", gratificacao: "Estender dias de" }[massa.acao]} {marcadas.length} empresa(s)
              </h2>
              <p className="text-xs text-gray-500 mb-3">A ação é aplicada uma a uma e fica registrada no histórico de cada empresa.</p>
              {massa.acao === "gratificacao" && (
                <label className="block text-sm text-gray-400 mb-3">Dias
                  <input type="number" min="1" max="365" value={massa.dias} onChange={(ev) => setMassa({ ...massa, dias: ev.target.value })} className="mt-1 w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm" />
                </label>
              )}
              <label className="block text-sm text-gray-400">Motivo *
                <input value={massa.motivo} onChange={(ev) => setMassa({ ...massa, motivo: ev.target.value })} maxLength={200} className="mt-1 w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm" />
              </label>
              {massaMsg && <p role="alert" className="mt-3 text-sm text-yellow-400 break-words">{massaMsg}</p>}
              <div className="flex gap-3 mt-5">
                <button type="button" disabled={massaBusy} onClick={executarMassa} className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-500 text-sm disabled:opacity-50">{massaBusy ? "Aplicando…" : "Confirmar"}</button>
                <button type="button" disabled={massaBusy} onClick={() => { setMassa(null); setMassaMsg(null); }} className="flex-1 bg-gray-700 text-gray-300 py-2 rounded-lg hover:bg-gray-600 text-sm">Cancelar</button>
              </div>
            </div>
          </div>
        )}

        {/* Modal */}
        {showModal && (
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50">
            <form onSubmit={handleSubmit} className="bg-[#1a1d27] border border-gray-800 rounded-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto">
              <h2 className="text-lg font-bold text-white mb-4">
                {editId ? "Editar Empresa" : "Nova Empresa"}
              </h2>
              {erro && <p className="text-red-400 text-sm mb-3 bg-red-900/20 p-2 rounded">{erro}</p>}

              <div className="space-y-3">
                <CamposEmpresa
                  form={form}
                  setForm={setForm}
                  labelClass="block text-sm text-gray-400 mb-1"
                  inputClass="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm"
                />
                <div>
                  <label className="block text-sm text-gray-400 mb-1">Nome *</label>
                  <input
                    type="text" required
                    value={form.nome} onChange={(e) => setForm({ ...form, nome: e.target.value })}
                    className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm text-gray-400 mb-1">Email *</label>
                  <input
                    type="email" required
                    value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })}
                    className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-sm text-gray-400 mb-1">Telefone *</label>
                  <input
                    type="text" required
                    value={form.telefone} onChange={(e) => setForm({ ...form, telefone: e.target.value })}
                    className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div className="flex gap-3 mt-6">
                <button type="submit" className="flex-1 bg-blue-600 text-white py-2 rounded-lg hover:bg-blue-500 text-sm">
                  {editId ? "Salvar" : "Criar"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="flex-1 bg-gray-700 text-gray-300 py-2 rounded-lg hover:bg-gray-600 text-sm"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
