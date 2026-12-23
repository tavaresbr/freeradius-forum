import { lazy, Suspense } from "react";
import { Routes, Route, Navigate, useParams } from "react-router-dom";
import { useAuth } from "./contexts/AuthContext";
import SeoRota from "./components/SeoRota";
import IconesSite from "./components/IconesSite";

// Cada página vira um arquivo separado, baixado só quando a rota é aberta (o portal do cliente não baixa o painel).
// Depois de uma atualização do sistema os arquivos antigos somem: se a página não carregar, recarrega UMA vez para pegar a versão nova.
const carregar = (importar) => lazy(() => importar().then((m) => { sessionStorage.removeItem("chunk_recarregado"); return m; }).catch((erro) => {
  const chave = "chunk_recarregado";
  if (!sessionStorage.getItem(chave)) { sessionStorage.setItem(chave, "1"); window.location.reload(); return new Promise(() => {}); }
  sessionStorage.removeItem(chave);
  throw erro;
}));

const Login = carregar(() => import("./pages/admin/Login"));
const Dashboard = carregar(() => import("./pages/admin/Dashboard"));
const Mikrotiks = carregar(() => import("./pages/admin/Mikrotiks"));
const Planos = carregar(() => import("./pages/admin/Planos"));
const Configuracoes = carregar(() => import("./pages/admin/Configuracoes"));
const Pagamentos = carregar(() => import("./pages/admin/Pagamentos"));
const UsuariosRadius = carregar(() => import("./pages/admin/UsuariosRadius"));
const LgpdCadastros = carregar(() => import("./pages/admin/LgpdCadastros"));
const Sessoes = carregar(() => import("./pages/admin/Sessoes"));
const SessoesLog = carregar(() => import("./pages/admin/SessoesLog"));
const Logs = carregar(() => import("./pages/admin/Logs"));
const Usuarios = carregar(() => import("./pages/admin/Usuarios"));
const Wireguard = carregar(() => import("./pages/admin/Wireguard"));
const Portais = carregar(() => import("./pages/admin/Portais"));
const PortalEditor = carregar(() => import("./pages/admin/PortalEditor"));
const MenuPortalEditor = carregar(() => import("./pages/admin/MenuPortalEditor"));
const MenuPortal = carregar(() => import("./pages/public/MenuPortal"));
const CadastroCelular = carregar(() => import("./pages/public/CadastroCelular"));
const Leads = carregar(() => import("./pages/admin/Leads"));
const ImportarClientes = carregar(() => import("./pages/admin/ImportarClientes"));
const Integracoes = carregar(() => import("./pages/admin/Integracoes"));
const DominioProprio = carregar(() => import("./pages/admin/DominioProprio"));
const IntegracaoSgp = carregar(() => import("./pages/admin/IntegracaoSgp"));
const IntegracaoMercadoPago = carregar(() => import("./pages/admin/IntegracaoMercadoPago"));
const IntegracaoAsaas = carregar(() => import("./pages/admin/IntegracaoAsaas"));
const IntegracaoEfi = carregar(() => import("./pages/admin/IntegracaoEfi"));
const Compliance = carregar(() => import("./pages/admin/Compliance"));
const EmpresasAdmin = carregar(() => import("./pages/admin/EmpresasAdmin"));
const Assinatura = carregar(() => import("./pages/admin/Assinatura"));
const PlanosSaas = carregar(() => import("./pages/admin/PlanosSaas"));
const IdentidadePlataforma = carregar(() => import("./pages/admin/IdentidadePlataforma"));
const GruposPermissao = carregar(() => import("./pages/admin/GruposPermissao"));
const WhatsApp = carregar(() => import("./pages/admin/WhatsApp"));
const WhatsAppHub = carregar(() => import("./pages/admin/WhatsAppHub"));
const Auditoria = carregar(() => import("./pages/admin/Auditoria"));
const Cupons = carregar(() => import("./pages/admin/Cupons"));
const Vouchers = carregar(() => import("./pages/admin/Vouchers"));
const Voucher = carregar(() => import("./pages/public/Voucher"));
const Campanhas = carregar(() => import("./pages/admin/Campanhas"));
const TutorialOmada = carregar(() => import("./pages/admin/TutorialOmada"));
const TutorialGrandstream = carregar(() => import("./pages/admin/TutorialGrandstream"));
const TutorialIntelbras = carregar(() => import("./pages/admin/TutorialIntelbras"));
const TutorialUnifi = carregar(() => import("./pages/admin/TutorialUnifi"));
const ComecePorAqui = carregar(() => import("./pages/admin/ComecePorAqui"));
const CampanhaEditor = carregar(() => import("./pages/admin/CampanhaEditor"));
const Empresas = carregar(() => import("./pages/super/Empresas"));
const EmpresaPainel = carregar(() => import("./pages/super/EmpresaPainel"));
const SuperDashboard = carregar(() => import("./pages/super/SuperDashboard"));
const Backups = carregar(() => import("./pages/super/Backups"));
const UsoIA = carregar(() => import("./pages/super/UsoIA"));
const AtualizarSistema = carregar(() => import("./pages/super/AtualizarSistema"));
const PublicarAtualizacao = carregar(() => import("./pages/super/PublicarAtualizacao"));

const PlanosCliente = carregar(() => import("./pages/public/PlanosCliente"));
const RetomarPagamento = carregar(() => import("./pages/public/RetomarPagamento"));
const Pagamento = carregar(() => import("./pages/public/Pagamento"));
const LgpdAuto = carregar(() => import("./pages/public/LgpdAuto"));
const CadastroLGPD = carregar(() => import("./pages/public/CadastroLGPD"));
const CadastroLead = carregar(() => import("./pages/public/CadastroLead"));
const CadastroLeadPassivo = carregar(() => import("./pages/public/CadastroLeadPassivo"));
const CadastroCliente = carregar(() => import("./pages/public/CadastroCliente"));
const Registro = carregar(() => import("./pages/public/Registro"));
const CampanhaPlayer = carregar(() => import("./pages/public/CampanhaPlayer"));
const LoginHotspot = carregar(() => import("./pages/public/LoginHotspot"));
const ApexHome = carregar(() => import("./pages/public/ApexHome"));

// Componente de proteção
const RotaPrivada = ({ children }) => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" />;
  return children;
};

// Areas da plataforma (SaaS, empresas, atualizacao, logs): so o dono da plataforma
const RotaDono = ({ children }) => {
  const { user, loading, donoPlataforma, donoCarregando } = useAuth();
  if (loading || donoCarregando) return null;
  if (!user) return <Navigate to="/login" />;
  if (!donoPlataforma) return <Navigate to={`/admin/${user.empresa_slug}`} replace />;
  return children;
};

// Redireciona /admin para /admin/:slug
const AdminRedirect = () => {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" />;
  return <Navigate to={`/admin/${user.empresa_slug}`} replace />;
};

// URLs antigas (Promocoes WhatsApp, Aviso operacional) agora sao abas do hub WhatsApp
const RedirecionaAba = ({ aba }) => {
  const { empresaSlug } = useParams();
  return <Navigate to={`/admin/${empresaSlug}/atendimento/${aba}`} replace />;
};

function App() {
  return (
    <>
    <SeoRota />
    <IconesSite />
    <Suspense fallback={<div style={{ minHeight: "100vh" }} aria-busy="true" />}>
    <Routes>
      {/* Público */}
      <Route path="/" element={<ApexHome />} />
      <Route path="/login" element={<Login />} />
      <Route path="/login/:empresaSlug" element={<Login />} />
      <Route path="/cadastro-cliente" element={<CadastroCliente />} />
      <Route path="/planos-cliente" element={<PlanosCliente />} />
      <Route path="/pagamento/:id" element={<Pagamento />} />
      <Route path="/retomar" element={<RetomarPagamento />} />
      <Route path="/lgpd" element={<LgpdAuto />} />
      <Route path="/cadastro" element={<CadastroLGPD />} />
      <Route path="/lead" element={<CadastroLead />} />
      <Route path="/voucher" element={<Voucher />} />
      <Route path="/menu-portal" element={<MenuPortal />} />
      <Route path="/cadastro-celular" element={<CadastroCelular />} />
      <Route path="/lead-passivo" element={<CadastroLeadPassivo />} />
      <Route path="/login-hotspot" element={<LoginHotspot />} />
      <Route path="/registro" element={<Registro />} />
      <Route path="/campanha/:portalId" element={<CampanhaPlayer />} />

      {/* Redirect /admin -> /admin/:slug */}
      <Route path="/admin" element={<AdminRedirect />} />

      {/* Admin (protegidas com empresa slug) */}
      <Route path="/admin/:empresaSlug" element={<RotaPrivada><Dashboard /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/empresas" element={<RotaDono><EmpresasAdmin /></RotaDono>} />
      <Route path="/admin/:empresaSlug/assinatura" element={<RotaPrivada><Assinatura /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/planos-saas" element={<RotaDono><PlanosSaas /></RotaDono>} />
      <Route path="/admin/:empresaSlug/identidade-plataforma" element={<RotaDono><IdentidadePlataforma /></RotaDono>} />
      <Route path="/admin/:empresaSlug/mikrotiks" element={<RotaPrivada><Mikrotiks /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/vpn" element={<RotaPrivada><Wireguard /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/comece-por-aqui" element={<RotaPrivada><ComecePorAqui /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/tutorial-omada" element={<RotaPrivada><TutorialOmada /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/tutorial-grandstream" element={<RotaPrivada><TutorialGrandstream /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/tutorial-intelbras" element={<RotaPrivada><TutorialIntelbras /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/tutorial-unifi" element={<RotaPrivada><TutorialUnifi /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/portais" element={<RotaPrivada><Portais /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/portais/:id/menu" element={<RotaPrivada><MenuPortalEditor /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/portais/:portalId/editor" element={<RotaPrivada><PortalEditor /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/planos" element={<RotaPrivada><Planos /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/configuracoes" element={<RotaPrivada><Configuracoes /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/pagamentos" element={<RotaPrivada><Pagamentos /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/radius" element={<RotaPrivada><UsuariosRadius /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/lgpd" element={<RotaPrivada><LgpdCadastros /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/sessoes" element={<RotaPrivada><Sessoes /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/sessoeslog" element={<RotaPrivada><SessoesLog /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/logs" element={<RotaDono><Logs /></RotaDono>} />
      <Route path="/admin/:empresaSlug/leads" element={<RotaPrivada><Leads /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/importar-clientes" element={<RotaPrivada><ImportarClientes /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/dominio" element={<RotaDono><DominioProprio /></RotaDono>} />
      <Route path="/admin/:empresaSlug/integracoes" element={<RotaPrivada><Integracoes /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/integracoes/sgp" element={<RotaPrivada><IntegracaoSgp /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/integracoes/mercado-pago" element={<RotaPrivada><IntegracaoMercadoPago /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/integracoes/asaas" element={<RotaPrivada><IntegracaoAsaas /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/integracoes/efi" element={<RotaPrivada><IntegracaoEfi /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/compliance" element={<RotaPrivada><Compliance /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/usuarios" element={<RotaPrivada><Usuarios /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/grupos-permissao" element={<RotaPrivada><GruposPermissao /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/atendimento/:aba?" element={<RotaPrivada><WhatsAppHub /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/auditoria" element={<RotaPrivada><Auditoria /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/whatsapp" element={<RotaPrivada><WhatsApp /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/vouchers" element={<RotaPrivada><Vouchers /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/aviso-operacional" element={<RotaPrivada><RedirecionaAba aba="campanhas?sub=aviso" /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/cupons" element={<RotaPrivada><Cupons /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/promocoes-whatsapp" element={<RotaPrivada><RedirecionaAba aba="campanhas" /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/campanhas" element={<RotaPrivada><Campanhas /></RotaPrivada>} />
      <Route path="/admin/:empresaSlug/campanhas/:id" element={<RotaPrivada><CampanhaEditor /></RotaPrivada>} />

      {/* Super Admin */}
      <Route path="/super" element={<RotaDono><SuperDashboard /></RotaDono>} />
      <Route path="/super/empresas" element={<RotaDono><Empresas /></RotaDono>} />
      <Route path="/super/empresas/:id" element={<RotaDono><EmpresaPainel /></RotaDono>} />
      <Route path="/super/atualizar" element={<RotaDono><AtualizarSistema /></RotaDono>} />
      <Route path="/super/uso-ia" element={<RotaDono><UsoIA /></RotaDono>} />
      <Route path="/super/backups" element={<RotaDono><Backups /></RotaDono>} />
      <Route path="/super/publicar-atualizacao" element={<RotaDono><PublicarAtualizacao /></RotaDono>} />
    </Routes>
    </Suspense>
    </>
  );
}

export default App;
