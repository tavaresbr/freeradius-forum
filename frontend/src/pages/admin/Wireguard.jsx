import React, { useEffect, useState } from "react";
import useFiltroLista from "../../components/admin/FiltroLista";
import AdminLayout from "../../components/admin/AdminLayout";
import AdicionarPeerFlow, { PeerConfigModal } from "../../components/admin/AdicionarPeerFlow";
import { VENDORS, vendorDoTipo } from "../../constants/gatewayTipos";

export default function Wireguard() {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const { lista: clientesVisiveis, barra: barraFiltro } = useFiltroLista(status?.clients, {
    placeholder: "Buscar peer por nome ou IP…",
    campos: (c) => [c.name, c.address],
    selects: [
      { key: "tipo", label: "Tipo", get: (c) => vendorDoTipo(c.tipo).nome },
      { key: "online", label: "Situação", get: (c) => (c.latestHandshakeAt ? "Online" : "Offline") },
    ],
  });
  const [showAddModal, setShowAddModal] = useState(false);
  const [showScriptModal, setShowScriptModal] = useState(false);
  const [scriptData, setScriptData] = useState({ tipo: "mikrotik", script: "", conf: "", nome: "" });
  const [renomear, setRenomear] = useState(null); // { id, nome, tipo, erro, salvando }
  const [serverSettings, setServerSettings] = useState({ wgPort: '51820', wgHost: '92.113.34.197' });
  const [editSettings, setEditSettings] = useState({ wgPort: '', wgHost: '' });
  const [savingSettings, setSavingSettings] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const token = localStorage.getItem("admin_token");

  const loadStatus = async () => {
    try {
      // In a real scenario we use the token, here the proxy is unprotected for now but we send it anyway
      const res = await fetch("/api/wireguard/status", {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json();
      setStatus(data);
    } catch (err) {
      console.error("Erro ao carregar VPN:", err);
    } finally {
      setLoading(false);
    }
  };

  const loadSettings = async () => {
    try {
      const res = await fetch("/api/wireguard/settings", { headers: { Authorization: `Bearer ${token}` } });
      const data = await res.json();
      setServerSettings(data);
      setEditSettings({ wgPort: data.wgPort, wgHost: data.wgHost });
    } catch (err) {
      console.error("Erro ao carregar settings:", err);
    }
  };

  useEffect(() => {
    loadStatus();
    loadSettings();
    const interval = setInterval(loadStatus, 10000);
    return () => clearInterval(interval);
  }, []);

  const handleDelete = async (id) => {
    if (!confirm("Deseja deletar este peer? Isso derrubará a VPN do Mikrotik!")) return;
    try {
      await fetch(`/api/wireguard/clients/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` }
      });
      loadStatus();
    } catch (err) {
      alert("Erro ao deletar");
    }
  };

  const salvarNome = async (e) => {
    e.preventDefault();
    const nome = (renomear?.nome || "").trim();
    if (!nome) { setRenomear({ ...renomear, erro: "Informe o nome." }); return; }
    setRenomear({ ...renomear, salvando: true, erro: "" });
    try {
      const res = await fetch(`/api/wireguard/clients/${renomear.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ name: nome, tipo: renomear.tipo })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || "Erro ao renomear");
      setRenomear(null);
      loadStatus();
    } catch (err) {
      setRenomear((r) => ({ ...r, salvando: false, erro: err.message || "Erro ao renomear" }));
    }
  };

  const showScript = async (client) => {
    try {
      const scriptRes = await fetch(`/api/wireguard/clients/${client.id}/config`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const scriptJson = await scriptRes.json();
      setScriptData({ tipo: scriptJson.tipo || client.tipo || "mikrotik", script: scriptJson.routerOsScript || "", conf: scriptJson.conf || "", nome: client.name });
      setShowScriptModal(true);
    } catch (err) {
      alert("Erro ao carregar a configuração do peer");
    }
  };

  const formatBytes = (bytes) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  if (loading && !status) return <AdminLayout><div className="p-8 text-center bg-[#0d1117] min-h-screen text-white">Carregando VPN...</div></AdminLayout>;

  return (
    <AdminLayout>
      {/* Wrapper to override light theme of AdminLayout with Dark theme for this page */}
      <div className="space-y-6">
        
        <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
          <h1 className="text-2xl font-bold text-white flex items-center gap-3">
            <svg className="w-6 h-6 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19.428 15.428a2 2 0 00-1.022-.547l-2.387-.477a6 6 0 00-3.86.517l-.318.158a6 6 0 01-3.86.517L6.05 15.21a2 2 0 00-1.806.547M8 4h8l-1 1v5.172a2 2 0 00.586 1.414l5 5c1.26 1.26.367 3.414-1.415 3.414H4.828c-1.782 0-2.674-2.154-1.414-3.414l5-5A2 2 0 009 10.172V5L8 4z"></path></svg>
            VPN WireGuard
          </h1>
          <button 
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-2 px-5 py-2.5 rounded-lg bg-green-600 text-white text-sm font-semibold shadow-lg shadow-green-900/40 hover:bg-green-500 transition-colors"
          >
            <span className="text-lg leading-none">+</span> Adicionar Peer
          </button>
          <button 
            onClick={() => setShowSettings(!showSettings)}
            className="flex items-center gap-2 text-sm text-gray-300 hover:text-white transition-colors sm:ml-4"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"></path><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>
            Configurações
          </button>
        </div>

        {/* Settings Panel */}
        {showSettings && (
          <div className="bg-[#1a1d27] rounded-lg p-5 border border-gray-800 mb-4">
            <h3 className="text-sm font-semibold text-white mb-4 flex items-center gap-2">
              <svg className="w-4 h-4 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.066 2.573c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.573 1.066c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.066-2.573c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"></path><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path></svg>
              Configurações do Servidor VPN
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="text-xs text-gray-500 block mb-1">IP Público / Domínio</label>
                <input
                  className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
                  value={editSettings.wgHost}
                  onChange={(e) => setEditSettings({...editSettings, wgHost: e.target.value})}
                />
              </div>
              <div>
                <label className="text-xs text-gray-500 block mb-1">Porta UDP do WireGuard</label>
                <input
                  type="number"
                  className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 text-sm focus:outline-none focus:border-blue-500"
                  value={editSettings.wgPort}
                  onChange={(e) => setEditSettings({...editSettings, wgPort: e.target.value})}
                  min="1024"
                  max="65535"
                />
              </div>
            </div>
            <div className="flex items-center gap-3 mt-4">
              <button
                disabled={savingSettings}
                onClick={async () => {
                  setSavingSettings(true);
                  try {
                    const res = await fetch("/api/wireguard/settings", {
                      method: "PUT",
                      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
                      body: JSON.stringify(editSettings)
                    });
                    const data = await res.json();
                    if (data.success) {
                      setServerSettings(data.settings);
                      alert("Configurações salvas! O servidor WireGuard foi reiniciado.");
                      loadStatus();
                    } else {
                      alert("Erro: " + (data.message || "Falha ao salvar"));
                    }
                  } catch (err) {
                    alert("Erro ao salvar configurações");
                  } finally {
                    setSavingSettings(false);
                  }
                }}
                className="px-4 py-2 bg-blue-600 text-white text-sm rounded hover:bg-blue-500 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
              >
                {savingSettings ? (
                  <><svg className="animate-spin w-4 h-4" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"></path></svg> Reiniciando VPN...</>
                ) : 'Salvar e Reiniciar VPN'}
              </button>
              <p className="text-xs text-yellow-500">⚠️ Alterar a porta irá desconectar todos os peers temporariamente.</p>
            </div>
          </div>
        )}

        {/* Info Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
          <div className="bg-[#1a1d27] rounded-lg p-5 border border-gray-800">
            <h3 className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Sub-rede</h3>
            <p className="text-xl font-bold text-white">{status?.server?.subNet}</p>
          </div>
          <div className="bg-[#1a1d27] rounded-lg p-5 border border-gray-800">
            <h3 className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Endpoint</h3>
            <p className="text-xl font-bold text-blue-400 dado-sensivel">{status?.server?.endpoint}</p>
          </div>
          <div className="bg-[#1a1d27] rounded-lg p-5 border border-gray-800">
            <h3 className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Server IP / Peers</h3>
            <p className="text-xl font-bold text-white">
              <span className="dado-sensivel">{status?.server?.address}</span> <span className="text-sm font-normal text-gray-500 ml-2">{status?.clients?.filter(c => c.latestHandshakeAt).length} / {status?.clients?.length} online</span>
            </p>
          </div>
        </div>

        {/* Public Key Bar */}
        <div className="bg-[#1a1d27] rounded-lg p-4 mb-6 border border-gray-800 flex items-center gap-4">
          <svg className="w-5 h-5 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z"></path></svg>
          <div>
            <h3 className="text-xs font-semibold text-gray-500 uppercase tracking-wide">Server Public Key</h3>
            <p className="text-sm font-mono text-gray-300 select-all dado-sensivel">{status?.server?.publicKey}</p>
          </div>
        </div>

        {barraFiltro}
        {/* Table */}
        <div className="bg-[#1e2330] rounded-xl overflow-hidden border border-gray-800">
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-[#1a1d27] text-xs uppercase text-gray-500 font-semibold tracking-wide">
                <tr>
                  <th className="px-6 py-4">Status</th>
                  <th className="px-6 py-4">Identificação</th>
                  <th className="px-6 py-4">IP VPN</th>
                  <th className="px-6 py-4">Tipo</th>
                  <th className="px-6 py-4">Último Handshake</th>
                  <th className="px-6 py-4">Tráfego</th>
                  <th className="px-6 py-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {clientesVisiveis.map((client) => {
                  const isOnline = client.latestHandshakeAt && (new Date() - new Date(client.latestHandshakeAt)) < 180000; // 3 min
                  return (
                    <tr key={client.id} className="hover:bg-[#252b3b] transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${isOnline ? 'bg-green-500 shadow-[0_0_8px_#22c55e]' : 'bg-red-500'}`}></span>
                          <span className={isOnline ? 'text-green-400' : 'text-gray-500'}>{isOnline ? 'Online' : 'Offline'}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4 font-medium text-white"><span className="dado-sensivel">{client.name}</span></td>
                      <td className="px-6 py-4 text-gray-400"><span className="dado-sensivel">{client.address}</span></td>
                      <td className="px-6 py-4">
                        <span className={`px-2 py-1 text-xs rounded border ${vendorDoTipo(client.tipo).badge}`}>{vendorDoTipo(client.tipo).nome}</span>
                      </td>
                      <td className="px-6 py-4 text-gray-500">
                        {client.latestHandshakeAt ? new Date(client.latestHandshakeAt).toLocaleString() : '—'}
                      </td>
                      <td className="px-6 py-4 text-gray-400 text-xs">
                        <span className="text-green-400">↓ {formatBytes(client.transferRx)}</span> &nbsp; <span className="text-blue-400">↑ {formatBytes(client.transferTx)}</span>
                      </td>
                      <td className="px-6 py-4 text-right flex justify-end gap-3">
                        <button onClick={() => setRenomear({ id: client.id, nome: client.name, tipo: client.tipo || "mikrotik", erro: "", salvando: false })} className="text-gray-300 hover:text-white" title="Renomear identificação">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.232 5.232l3.536 3.536M9 13l6.768-6.768a2 2 0 112.828 2.828L11.828 15.83a4 4 0 01-1.414.943L6 18l1.227-4.414A4 4 0 018.17 12.17L9 13z"></path></svg>
                        </button>
                        <button onClick={() => showScript(client)} className="text-blue-400 hover:text-blue-300" title={client.tipo && client.tipo !== "mikrotik" ? "Ver configuração WireGuard (.conf)" : "Ver Script Mikrotik"}>
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"></path></svg>
                        </button>
                        <button onClick={() => handleDelete(client.id)} className="text-red-500 hover:text-red-400" title="Deletar">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                        </button>
                      </td>
                    </tr>
                  )
                })}
                {(!status?.clients || status.clients.length === 0) && (
                  <tr>
                    <td colSpan="7" className="px-6 py-8 text-center text-gray-500">Nenhum peer cadastrado.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="md:hidden divide-y divide-gray-800">
            {clientesVisiveis.map((client) => {
              const isOnline = client.latestHandshakeAt && (new Date() - new Date(client.latestHandshakeAt)) < 180000;
              return (
                <div key={client.id} className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-white break-words min-w-0 dado-sensivel">{client.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className={`w-2 h-2 rounded-full ${isOnline ? 'bg-green-500' : 'bg-red-500'}`}></span>
                      <span className={`text-sm ${isOnline ? 'text-green-400' : 'text-gray-500'}`}>{isOnline ? 'Online' : 'Offline'}</span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-400">
                    <span className="dado-sensivel">{client.address}</span>
                    <span className={`px-2 py-0.5 rounded border ${vendorDoTipo(client.tipo).badge}`}>{vendorDoTipo(client.tipo).nome}</span>
                    <span>Handshake: {client.latestHandshakeAt ? new Date(client.latestHandshakeAt).toLocaleString() : '—'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-xs">
                      <span className="text-green-400">↓ {formatBytes(client.transferRx)}</span> &nbsp; <span className="text-blue-400">↑ {formatBytes(client.transferTx)}</span>
                    </span>
                    <div className="flex gap-4">
                      <button onClick={() => setRenomear({ id: client.id, nome: client.name, tipo: client.tipo || "mikrotik", erro: "", salvando: false })} className="text-gray-300 hover:text-white p-1" title="Renomear identificação">
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15.232 5.232l3.536 3.536M9 13l6.768-6.768a2 2 0 112.828 2.828L11.828 15.83a4 4 0 01-1.414.943L6 18l1.227-4.414A4 4 0 018.17 12.17L9 13z"></path></svg>
                        </button>
                        <button onClick={() => showScript(client)} className="text-blue-400 hover:text-blue-300 p-1" title={client.tipo && client.tipo !== "mikrotik" ? "Ver configuração WireGuard (.conf)" : "Ver Script Mikrotik"}>
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4"></path></svg>
                      </button>
                      <button onClick={() => handleDelete(client.id)} className="text-red-500 hover:text-red-400 p-1" title="Deletar">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"></path></svg>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
            {(!status?.clients || status.clients.length === 0) && (
              <p className="p-6 text-center text-gray-500 text-sm">Nenhum peer cadastrado.</p>
            )}
          </div>
        </div>
      </div>

      {/* Renomear Modal */}
      {renomear && (
        <div className="fixed inset-0 bg-black/80 flex items-center justify-center z-50 backdrop-blur-sm">
          <div className="bg-[#1a1d27] border border-gray-700 rounded-xl shadow-2xl w-full max-w-md p-6">
            <h3 className="text-xl font-bold text-white mb-4">Renomear identificação</h3>
            <form onSubmit={salvarNome} className="space-y-4">
              <div>
                <label className="text-sm text-gray-400 block mb-1">Identificação</label>
                <input
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  maxLength={60}
                  className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 focus:outline-none focus:border-blue-500"
                  value={renomear.nome}
                  onChange={(e) => setRenomear({ ...renomear, nome: e.target.value, erro: "" })}
                />
                <p className="text-xs text-gray-500 mt-1">{(renomear.nome || "").length}/60</p>
              </div>
              <div>
                <label className="text-sm text-gray-400 block mb-1">Tipo do equipamento</label>
                <select
                  className="w-full bg-[#0d1117] border border-gray-700 text-white rounded px-3 py-2 focus:outline-none focus:border-blue-500"
                  value={renomear.tipo}
                  onChange={(e) => setRenomear({ ...renomear, tipo: e.target.value, erro: "" })}
                >
                  {VENDORS.map((v) => <option key={v.id} value={v.id}>{v.nome}</option>)}
                </select>
              </div>
              <p className="text-xs text-yellow-500/90">O roteador já configurado continua com o nome antigo; o novo nome vale ao gerar um novo script.</p>
              {renomear.erro && <p className="text-sm text-red-400">{renomear.erro}</p>}
              <div className="flex justify-end gap-3 pt-2">
                <button type="button" onClick={() => setRenomear(null)} className="px-4 py-2 rounded text-gray-400 hover:text-white">Cancelar</button>
                <button type="submit" disabled={renomear.salvando} className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-500 disabled:opacity-50">{renomear.salvando ? "Salvando..." : "Salvar"}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Adicionar peer (modal de nome + script) */}
      <AdicionarPeerFlow
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onCreated={loadStatus}
        peers={status?.clients}
      />

      {/* Ver script de um peer existente */}
      <PeerConfigModal open={showScriptModal} tipo={scriptData.tipo} script={scriptData.script} conf={scriptData.conf} nome={scriptData.nome} onClose={() => setShowScriptModal(false)} />

    </AdminLayout>
  );
}
