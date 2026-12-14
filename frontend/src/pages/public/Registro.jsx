import { useState, useEffect } from "react";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../../contexts/AuthContext";
import BolinhaSuporte from '../../components/public/BolinhaSuporte'
import SiteHeader from "../../components/public/SiteHeader";
import { PERIODOS, periodosDoPlano, rotuloPeriodo, totalDoPeriodo } from "../../utils/periodoPlano";
import CamposEmpresa, { CAMPOS_EMPRESA_VAZIOS } from "../../components/CamposEmpresa";

export default function Registro() {
  const navigate = useNavigate();
  const { login } = useAuth();
  const [searchParams] = useSearchParams();
  const planoId = searchParams.get("plano");
  const [form, setForm] = useState({
    nome: "",
    cnpj: "",
    email: "",
    telefone: "",
    senha: "",
    confirmarSenha: "",
    ...CAMPOS_EMPRESA_VAZIOS,
  });
  const [planoEscolhido, setPlanoEscolhido] = useState(null);
  const [meses, setMeses] = useState(() => { const m = parseInt(searchParams.get("meses"), 10); return PERIODOS.includes(m) ? m : 1; });
  const [erro, setErro] = useState(null);
  const [loading, setLoading] = useState(false);

  // Plano escolhido na landing: mostra o periodo de contrato (o cadastro inicia o teste, sem cobranca).
  useEffect(() => {
    if (!planoId) return;
    fetch("/api/assinatura/planos").then((r) => (r.ok ? r.json() : [])).then((l) => setPlanoEscolhido(l.find((p) => String(p.id) === String(planoId)) || null)).catch(() => {});
  }, [planoId]);

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErro(null);

    const tel = form.telefone.replace(/\D/g, "");
    if (tel.length < 10 || tel.length > 11) {
      setErro("Informe o telefone com DDD (10 ou 11 dígitos)");
      return;
    }

    if (form.senha !== form.confirmarSenha) {
      setErro("As senhas não coincidem");
      return;
    }

    if (form.senha.length < 8) {
      setErro("A senha deve ter pelo menos 8 caracteres");
      return;
    }

    setLoading(true);

    try {
      const res = await fetch("/api/registro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome: form.nome,
          cnpj: form.cnpj,
          email: form.email,
          telefone: form.telefone,
          ...Object.fromEntries(Object.keys(CAMPOS_EMPRESA_VAZIOS).map((k) => [k, form[k]])),
          senha: form.senha,
          plano_id: planoId || undefined,
        }),
      });

      const data = await res.json();

      if (res.ok) {
        try { localStorage.setItem("periodo_assinatura", String(planoEscolhido && periodosDoPlano(planoEscolhido).includes(meses) ? meses : 1)); } catch { /* ignora */ }
        login(data.token, data.user, data.empresas);
        navigate(`/admin/${data.user.empresa_slug}`);
      } else {
        setErro(data.message || "Erro ao registrar empresa");
      }
    } catch (err) {
      setErro("Erro de conexão com o servidor");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="tema-site flex items-center justify-center min-h-screen bg-apex-50 p-4 pt-24">
      <SiteHeader />
      <BolinhaSuporte />
      <form
        onSubmit={handleSubmit}
        className="bg-white border border-apex-100 p-8 rounded-xl shadow-xl w-full max-w-md"
      >
        <h2 className="text-2xl font-bold mb-6 text-center text-apex-900">
          Cadastre sua Empresa
        </h2>
        <p className="text-sm text-center text-gray-600 -mt-4 mb-6">Teste grátis por 7 dias, sem cartão.</p>

        {erro && (
          <p className="text-red-600 text-sm mb-4 text-center">{erro}</p>
        )}

        {planoEscolhido && periodosDoPlano(planoEscolhido).length > 1 && (
          <div className="mb-4" data-testid="periodo-registro">
            <label className="block text-gray-600 mb-2 text-sm">Período do contrato ({planoEscolhido.nome})</label>
            <select value={periodosDoPlano(planoEscolhido).includes(meses) ? meses : 1} onChange={(e) => setMeses(parseInt(e.target.value, 10))} className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2">
              {periodosDoPlano(planoEscolhido).map((m) => (
                <option key={m} value={m}>{rotuloPeriodo(m)} — {m === 1 ? `R$ ${Number(planoEscolhido.valor).toFixed(2)}/mês` : `R$ ${totalDoPeriodo(planoEscolhido, m).toFixed(2)}`}</option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">Você testa grátis primeiro; o pagamento do período é feito depois, na tela Assinatura.</p>
          </div>
        )}

        <div className="space-y-4 mb-4">
          <CamposEmpresa
            form={form}
            setForm={setForm}
            labelClass="block text-gray-600 mb-2 text-sm"
            inputClass="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
          />
        </div>

        <div className="mb-4">
          <label className="block text-gray-600 mb-2 text-sm">
            {form.tipo_pessoa === "PF" ? "Seu nome" : "Nome da Empresa"} *
          </label>
          <input
            type="text"
            name="nome"
            value={form.nome}
            onChange={handleChange}
            className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
            required
          />
        </div>

        <div className="mb-4">
          <label className="block text-gray-600 mb-2 text-sm">Email *</label>
          <input
            type="email"
            name="email"
            value={form.email}
            onChange={handleChange}
            className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
            required
          />
        </div>

        <div className="mb-4">
          <label className="block text-gray-600 mb-2 text-sm">Telefone *</label>
          <input
            type="text"
            name="telefone"
            required
            value={form.telefone}
            onChange={handleChange}
            className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
            placeholder="(00) 00000-0000"
          />
        </div>

        <div className="mb-4">
          <label className="block text-gray-600 mb-2 text-sm">Senha *</label>
          <input
            type="password"
            name="senha"
            value={form.senha}
            onChange={handleChange}
            className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
            required
            minLength={8}
          />
          <p className="text-xs text-gray-500 mt-1">Mínimo de 8 caracteres.</p>
        </div>

        <div className="mb-6">
          <label className="block text-gray-600 mb-2 text-sm">
            Confirmar Senha *
          </label>
          <input
            type="password"
            name="confirmarSenha"
            value={form.confirmarSenha}
            onChange={handleChange}
            className="w-full bg-white border border-gray-300 text-gray-900 rounded px-3 py-2 focus:outline-none focus:border-apex-500"
            required
          />
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full bg-ambar text-[#2A1500] py-2.5 rounded-controle hover:brightness-95 transition-colors duration-200 cursor-pointer font-medium disabled:opacity-50"
        >
          {loading ? "Cadastrando..." : "Cadastrar Empresa"}
        </button>

        <p className="text-center text-gray-500 text-sm mt-4">
          Já tem conta?{" "}
          <Link to="/login" className="text-apex-600 hover:text-apex-700">
            Fazer login
          </Link>
        </p>
      </form>
    </div>
  );
}
