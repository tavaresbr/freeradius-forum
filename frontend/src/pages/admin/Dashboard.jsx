import React, { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import AdminLayout from "../../components/admin/AdminLayout";
import GatewayWizard from "../../components/admin/GatewayWizard";
import AdicionarPeerFlow from "../../components/admin/AdicionarPeerFlow";
import { useAuth } from "../../contexts/AuthContext";

export default function Dashboard() {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [hoje, setHoje] = useState(null); // numeros do dia (falha silenciosa: o dashboard principal nao depende dele)

  const token = localStorage.getItem("admin_token");
  const navigate = useNavigate();
  const { empresaSlug } = useParams();
  const { hasPermission } = useAuth();
  const basePath = `/admin/${empresaSlug}`;
  const podePeer = hasPermission("vpn", "criar");
  const podeEquipamento = hasPermission("mikrotiks", "criar");
  const [showPeer, setShowPeer] = useState(false);
  const [showWizard, setShowWizard] = useState(false);
  const [portais, setPortais] = useState([]);

  const abrirWizard = () => {
    setShowWizard(true);
    fetch("/api/portais", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => setPortais(Array.isArray(d) ? d : []))
      .catch(() => {});
  };

  const aoSalvarEquipamento = () => {
    setShowWizard(false);
    carregarDados();
    navigate(`${basePath}/mikrotiks`); // a tela Equipamentos abre a Trilha do equipamento novo
  };

  const botoesAcao = (podePeer || podeEquipamento) && (
    <div className="flex flex-wrap gap-3">
      {podePeer && (
        <button
          onClick={() => setShowPeer(true)}
          className="flex items-center gap-2 px-5 py-2.5 rounded-controle border border-nevoa-linha bg-white text-sm font-semibold hover:bg-nevoa transition-colors"
        >
          <span className="text-lg leading-none">+</span> Adicionar Peer
        </button>
      )}
      {podeEquipamento && (
        <button
          onClick={abrirWizard}
          className="bg-ambar hover:brightness-95 text-[#2A1500] px-5 py-2.5 rounded-controle text-sm font-semibold transition-colors"
        >
          + Adicionar Equipamento
        </button>
      )}
    </div>
  );

  const carregarDados = async () => {
    try {
      const res = await fetch("/api/dashboard", {
        headers: { Authorization: `Bearer ${token}` }
      });
      const json = await res.json().catch(() => ({}));
      // Resposta de erro (403 sem grupo de permissao, 402 assinatura, 500...) nao tem os
      // totais: antes ia direto para `dados` e o Dashboard quebrava (tela branca).
      if (!res.ok || !json.pagamentos) {
        setErro(json.message || json.error || "Erro ao carregar dashboard");
        return;
      }
      setDados(json);
    } catch (err) {
      setErro("Erro ao carregar dashboard");
    }
  };

  useEffect(() => {
    carregarDados();
    fetch("/api/dashboard/hoje", { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : null)).then((d) => d && setHoje(d)).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cards = dados ? [
    {
      title: "Pagamentos (24h)",
      value: dados.pagamentos.ultimas_24h,
      icon: (
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
      ),
      color: "text-green-400",
      bg: "bg-green-500/10",
      border: "border-green-500/20"
    },
    {
      title: "Pagamentos (total)",
      value: dados.pagamentos.total,
      icon: (
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z"></path></svg>
      ),
      color: "text-blue-400",
      bg: "bg-blue-500/10",
      border: "border-blue-500/20"
    },
    {
      title: "Usuários Radius",
      value: dados.radius.total_usuarios,
      icon: (
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 4.354a4 4 0 110 5.292M15 21H3v-1a6 6 0 0112 0v1zm0 0h6v-1a6 6 0 00-9-5.197M13 7a4 4 0 11-8 0 4 4 0 018 0z"></path></svg>
      ),
      color: "text-cyan-400",
      bg: "bg-cyan-500/10",
      border: "border-cyan-500/20"
    },
    {
      title: "Mikrotiks Online",
      value: `${dados.mikrotiks.online} / ${dados.mikrotiks.total}`,
      icon: (
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01"></path></svg>
      ),
      color: "text-orange-400",
      bg: "bg-orange-500/10",
      border: "border-orange-500/20"
    }
  ] : [];

  return (
    <AdminLayout>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6 sm:mb-8">
        <div className="flex items-center gap-3">
        <svg className="w-7 h-7 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z"></path></svg>
        <h1 className="text-2xl font-bold text-white">Dashboard</h1>
        </div>
        {botoesAcao}
      </div>

      {dados && dados.mikrotiks?.total === 0 && (
        <section className="mb-6 bg-blue-500/10 border border-blue-500/30 rounded-xl p-4 sm:p-5" aria-label="Primeiros passos">
          <h2 className="text-lg font-semibold text-white">👋 Primeiros passos</h2>
          <p className="text-sm text-gray-300 mt-1">
            Você ainda não tem nenhum equipamento. O caminho é simples: crie a VPN do roteador (Adicionar Peer), cole o script nele e depois cadastre o equipamento.
          </p>
          <Link to={`${basePath}/comece-por-aqui`} className="inline-block mt-3 text-sm font-semibold text-blue-400 hover:text-blue-300 underline">
            Ver o passo a passo completo →
          </Link>
        </section>
      )}

      <AdicionarPeerFlow
        open={showPeer}
        onClose={() => setShowPeer(false)}
        proximoPasso={podeEquipamento ? { label: "Já colei, cadastrar equipamento", onClick: abrirWizard } : null}
      />
      <GatewayWizard
        open={showWizard}
        onClose={() => setShowWizard(false)}
        onSaved={aoSalvarEquipamento}
        portais={portais}
        token={token}
        editando={null}
      />

      {erro && <p className="text-red-400 mb-4">{erro}</p>}

      {!dados ? (
        <div className="flex items-center justify-center h-64">
          <div className="text-gray-500">Carregando...</div>
        </div>
      ) : (
        <>
          {dados.mikrotiks.total > dados.mikrotiks.online && (
            <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-painel border border-[#F3C2BE] bg-alerta-bg px-5 py-3 text-alerta-texto">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/70 px-2.5 py-1 text-xs font-semibold"><i className="h-1.5 w-1.5 rounded-full bg-alerta" />Offline</span>
              <span><b>{dados.mikrotiks.total - dados.mikrotiks.online} equipamento(s)</b> sem resposta.</span>
              <Link to={`${basePath}/mikrotiks`} className="ml-auto font-semibold underline">Ver equipamentos</Link>
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 mb-4">
            <div className="relative col-span-2 lg:col-span-1 overflow-hidden rounded-painel bg-tinta p-5" style={{ color: "#fff" }}>
              <p className="text-sm font-semibold" style={{ color: "#8FB1C4" }}>Conectados agora</p>
              <p className="mt-1 font-mono text-5xl font-bold tracking-tight" style={{ color: "#fff" }}>{(hoje?.conexoes ? hoje.conexoes.abertas : dados.radius.total_usuarios).toLocaleString("pt-BR")}</p>
              <p className="mt-1 text-sm font-semibold" style={{ color: "#7FE0D2" }}>{hoje?.conexoes ? `${hoje.conexoes.novas_hoje} conexões novas hoje` : "usuários Radius cadastrados"}</p>
              <svg aria-hidden="true" className="absolute -right-8 -bottom-16" width="200" height="200" fill="none" stroke="#00A28F" strokeWidth="2"><circle cx="100" cy="100" r="26" /><circle cx="100" cy="100" r="58" opacity=".6" /><circle cx="100" cy="100" r="90" opacity=".3" /><circle cx="100" cy="100" r="5" fill="#00A28F" /></svg>
            </div>
            <div className="rounded-painel border border-nevoa-linha bg-white p-5">
              <p className="text-sm font-semibold text-gray-500">{hoje?.vendas ? "Vendas hoje" : "Pagamentos (24h)"}</p>
              <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{hoje?.vendas ? (hoje.vendas.valor / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : dados.pagamentos.ultimas_24h}</p>
              <p className="mt-1 text-sm text-gray-500">{hoje?.vendas ? `${hoje.vendas.aprovadas} pagamentos aprovados` : `${dados.pagamentos.total} no total`}</p>
            </div>
            <div className="rounded-painel border border-nevoa-linha bg-white p-5">
              <p className="text-sm font-semibold text-gray-500">Usuários Radius</p>
              <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{Number(dados.radius.total_usuarios).toLocaleString("pt-BR")}</p>
              <p className="mt-1 text-sm text-gray-500">{dados.pagamentos.total} pagamentos no total</p>
            </div>
            <div className="rounded-painel border border-nevoa-linha bg-white p-5">
              <p className="text-sm font-semibold text-gray-500">Equipamentos online</p>
              <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{dados.mikrotiks.online}<span className="text-xl text-gray-500">/{dados.mikrotiks.total}</span></p>
              <p className="mt-2">
                {dados.mikrotiks.total > dados.mikrotiks.online
                  ? <span className="inline-flex items-center gap-1.5 rounded-full bg-alerta-bg px-2.5 py-1 text-xs font-semibold text-alerta-texto"><i className="h-1.5 w-1.5 rounded-full bg-alerta" />{dados.mikrotiks.total - dados.mikrotiks.online} offline</span>
                  : <span className="inline-flex items-center gap-1.5 rounded-full bg-aovivo-bg px-2.5 py-1 text-xs font-semibold text-aovivo-texto"><i className="h-1.5 w-1.5 rounded-full bg-aovivo" />Todos online</span>}
              </p>
            </div>
          </div>

          {hoje?.whatsapp && (
            <div className="mb-4 grid grid-cols-2 gap-3 sm:gap-4">
              <Link to={`${basePath}/atendimento`} className="rounded-painel border border-nevoa-linha bg-white p-5 hover:border-sinal transition-colors">
                <p className="text-sm font-semibold text-gray-500">WhatsApp: conversas abertas</p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{hoje.whatsapp.abertas}</p>
                <p className="mt-1 text-sm text-gray-500">{hoje.whatsapp.nao_lidas} mensagens não lidas</p>
              </Link>
              <div className="rounded-painel border border-nevoa-linha bg-white p-5">
                <p className="text-sm font-semibold text-gray-500">WhatsApp hoje</p>
                <p className="mt-1 font-mono text-3xl font-bold tracking-tight">{hoje.whatsapp.recebidas_hoje}<span className="text-xl text-gray-500"> / {hoje.whatsapp.enviadas_hoje}</span></p>
                <p className="mt-1 text-sm text-gray-500">recebidas / enviadas</p>
              </div>
            </div>
          )}

          {dados?.sessoes && (
            <div className="rounded-painel border border-nevoa-linha bg-white p-5">
              <h2 className="text-lg font-semibold mb-2">Conectados por equipamento</h2>
              <table data-sem-cartoes className="w-full text-sm">
                <tbody>
                  {dados.sessoes.map((s, i) => (
                    <tr key={i} className="border-t border-nevoa-linha first:border-0">
                      <td className="py-3 break-words"><span className="font-medium dado-sensivel">{s.nome}</span></td>
                      <td className="py-3 text-right">
                        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-mono text-xs font-semibold ${Number(s.conectados) > 0 ? "bg-aovivo-bg text-aovivo-texto" : "bg-nevoa text-gray-500"}`}>{s.conectados}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </AdminLayout>
  );
}
