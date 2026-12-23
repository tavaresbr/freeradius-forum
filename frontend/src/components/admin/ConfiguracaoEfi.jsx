import React, { useState, useEffect, useRef } from "react";
import axios from "axios";

const campo = "w-full p-2 bg-[#0d1117] border border-gray-700 text-white rounded focus:outline-none focus:border-blue-500";

export default function ConfiguracaoEfi() {
  const [form, setForm] = useState({ client_id: "", client_secret: "", chave_pix: "", ambiente: "producao", ativo: "0", payee_code: "", cartao: "0" });
  const [temCertificado, setTemCertificado] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [msg, setMsg] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const arquivoRef = useRef(null);

  const headers = { Authorization: `Bearer ${localStorage.getItem("admin_token")}` };

  const carregar = () =>
    axios.get("/api/empresa-config/efi", { headers }).then((res) => {
      setForm({
        client_id: res.data?.client_id || "",
        client_secret: res.data?.client_secret || "",
        chave_pix: res.data?.chave_pix || "",
        ambiente: ["homologacao", "sandbox"].includes(res.data?.ambiente) ? "homologacao" : "producao",
        ativo: res.data?.ativo === "1" ? "1" : "0",
        payee_code: res.data?.payee_code || "",
        cartao: res.data?.cartao === "1" ? "1" : "0",
      });
      setTemCertificado(!!res.data?.certificado_nome);
    });

  useEffect(() => {
    carregar().catch(() => setMsg({ ok: false, texto: "Não foi possível carregar a configuração." }));
    axios.get("/api/empresa-config/efi/webhook", { headers })
      .then((res) => setWebhookUrl(res.data?.url || ""))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const executar = async (fn, okTexto) => {
    setOcupado(true);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ ok: true, texto: typeof okTexto === "function" ? okTexto(r) : okTexto });
    } catch (e) {
      setMsg({ ok: false, texto: e.response?.data?.message || "Erro ao comunicar com o servidor." });
    } finally {
      setOcupado(false);
    }
  };

  const salvar = () =>
    executar(() => axios.post("/api/empresa-config/efi", form, { headers }), "Configurações salvas.");

  const enviarCertificado = (e) => {
    const arquivo = e.target.files?.[0];
    if (!arquivo) return;
    const dados = new FormData();
    dados.append("certificado", arquivo);
    executar(async () => {
      await axios.post("/api/empresa-config/efi/certificado", dados, { headers });
      setTemCertificado(true);
      if (arquivoRef.current) arquivoRef.current.value = "";
    }, "Certificado salvo.");
  };

  const testar = () =>
    executar(
      () => axios.post("/api/empresa-config/efi/testar", {}, { headers }),
      (r) => {
        const linha = (nome, t) => (t ? ` ${nome}: ${t.ok ? "OK" : `falhou (${t.message})`}.` : "");
        return `Efí (${r.data.ambiente === "homologacao" ? "homologação" : "produção"}).${linha("PIX", r.data.pix)}${linha("Cartão", r.data.cartao)}`;
      }
    );
  const ativarWebhook = () =>
    executar(
      () => axios.post("/api/empresa-config/efi/webhook/ativar", {}, { headers }),
      "Webhook registrado na sua chave Pix da Efí."
    );

  return (
    <div className="space-y-4">
      <div className="bg-[#1a1d27] border border-gray-800 rounded-lg p-4 text-sm text-gray-400 space-y-1">
        <p>
          Com a Efí ligada, o PIX dos planos pagos do portal é cobrado pela sua conta Efí (ela tem prioridade sobre o
          Asaas e o Mercado Pago). PIX e cartão são ligados separadamente: o que ficar desligado continua pelo provedor
          que já está configurado.
        </p>
        <p>
          Na conta Efí: API › Aplicações (crie uma aplicação com a API Pix e os escopos de cobrança e webhook), API › Meus
          Certificados (gere e baixe o .p12) e cadastre uma chave Pix.
        </p>
      </div>

      <div>
        <label className="block font-medium text-gray-300">Client ID</label>
        <input
          type="text"
          value={form.client_id}
          onChange={(e) => setForm({ ...form, client_id: e.target.value })}
          placeholder="Client_Id_..."
          className={`${campo} dado-sensivel`}
        />
      </div>

      <div>
        <label className="block font-medium text-gray-300">Client Secret</label>
        <input
          type="text"
          value={form.client_secret}
          onChange={(e) => setForm({ ...form, client_secret: e.target.value })}
          placeholder="Client_Secret_..."
          className={`${campo} dado-sensivel`}
        />
      </div>

      <div>
        <label className="block font-medium text-gray-300">Chave Pix</label>
        <input
          type="text"
          value={form.chave_pix}
          onChange={(e) => setForm({ ...form, chave_pix: e.target.value })}
          placeholder="Chave Pix cadastrada na conta Efí"
          className={campo}
        />
      </div>

      <div>
        <label className="block font-medium text-gray-300">Ambiente</label>
        <select value={form.ambiente} onChange={(e) => setForm({ ...form, ambiente: e.target.value })} className={campo}>
          <option value="producao">Produção</option>
          <option value="homologacao">Homologação (testes)</option>
        </select>
        <p className="text-xs text-gray-500 mt-1">Credenciais e certificado precisam ser do mesmo ambiente.</p>
      </div>

      <div>
        <label className="block font-medium text-gray-300">Certificado (.p12 ou .pem)</label>
        <input ref={arquivoRef} type="file" accept=".p12,.pem" onChange={enviarCertificado} disabled={ocupado} className="text-sm text-gray-300" />
        <p className={`text-xs mt-1 ${temCertificado ? "text-green-400" : "text-yellow-400"}`}>
          {temCertificado ? "Certificado enviado. Escolha outro arquivo para substituir." : "Nenhum certificado enviado ainda."}
        </p>
      </div>

      <label className="flex items-center gap-2 text-gray-300">
        <input
          type="checkbox"
          checked={form.ativo === "1"}
          onChange={(e) => setForm({ ...form, ativo: e.target.checked ? "1" : "0" })}
        />
        Usar a Efí para cobrar o PIX do portal
      </label>

      <div className="border-t border-gray-800 pt-4 space-y-3">
        <h3 className="font-semibold text-gray-200">Cartão de crédito</h3>
        <p className="text-sm text-gray-400">
          Usa o mesmo Client ID e Client Secret, sem certificado. Na conta Efí, ative a “API de Emissão de cobranças” na
          aplicação e copie o Identificador de conta em API › Introdução.
        </p>
        <div>
          <label className="block font-medium text-gray-300">Identificador de conta</label>
          <input
            type="text"
            value={form.payee_code}
            onChange={(e) => setForm({ ...form, payee_code: e.target.value.trim() })}
            placeholder="Código da conta (letras e números)"
            className={campo}
          />
        </div>
        <label className="flex items-center gap-2 text-gray-300">
          <input
            type="checkbox"
            checked={form.cartao === "1"}
            onChange={(e) => setForm({ ...form, cartao: e.target.checked ? "1" : "0" })}
          />
          Usar a Efí para cobrar o cartão do portal
        </label>
        <p className="text-xs text-gray-500">
          O cliente digita o cartão no portal e os dados seguem criptografados para a Efí; o número do cartão não passa
          pelo sistema. Cobrança à vista (1 parcela).
        </p>
      </div>

      <div>
        <label className="block font-medium text-gray-300">URL do webhook</label>
        <input type="text" value={webhookUrl} readOnly className="w-full p-2 border rounded bg-[#0d1117] text-gray-500" />
        <p className="text-xs text-gray-500 mt-1">
          Use “Registrar webhook” depois de salvar e testar. Mesmo sem o webhook o portal confirma o pagamento sozinho
          enquanto o cliente aguarda na tela do PIX.
        </p>
      </div>

      {msg && <p className={`text-sm ${msg.ok ? "text-green-400" : "text-red-400"}`}>{msg.texto}</p>}

      <div className="flex flex-wrap gap-2">
        <button onClick={salvar} disabled={ocupado} className="bg-blue-600 text-white px-4 py-2 rounded disabled:opacity-50">
          Salvar
        </button>
        <button onClick={testar} disabled={ocupado} className="bg-green-600 text-white px-4 py-2 rounded disabled:opacity-50">
          Testar conexão
        </button>
        <button onClick={ativarWebhook} disabled={ocupado} className="bg-gray-700 text-white px-4 py-2 rounded disabled:opacity-50">
          Registrar webhook
        </button>
      </div>
    </div>
  );
}
