import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useAuth } from '../../contexts/AuthContext'
import BolinhaSuporte from '../../components/public/BolinhaSuporte'
import SiteHeader from '../../components/public/SiteHeader'
import useBranding from '../../hooks/useBranding'

export default function Login() {
  const { empresaSlug } = useParams() // /login/<slug>: logo da empresa
  const { nome } = useBranding(empresaSlug)
  const navigate = useNavigate()
  const { login } = useAuth()
  const [email, setEmail] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState(null)
  const [verSenha, setVerSenha] = useState(false)
  const [enviando, setEnviando] = useState(false)

  const handleLogin = async (e) => {
    e.preventDefault()
    if (enviando) return
    setErro(null)
    setEnviando(true)

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), senha })
      })

      const data = await res.json().catch(() => ({}))

      if (res.ok) {
        login(data.token, data.user, data.empresas, data.permissoes)
        const slug = data.user?.empresa_slug || 'default'
        navigate(`/admin/${slug}`)
      } else {
        setErro(data.message || data.error || 'Erro ao fazer login')
      }
    } catch (err) {
      setErro('Erro de conexão com o servidor')
    } finally {
      setSenha('')
      setEnviando(false)
    }
  }

  const inp = 'w-full bg-white border border-gray-300 text-gray-900 rounded-controle px-3 py-3 text-base focus:outline-none focus:border-apex-500 focus:ring-2 focus:ring-apex-100'
  return (
    <div className="tema-site min-h-screen pt-16 bg-nevoa flex">
      <SiteHeader empresa={empresaSlug} />
      <BolinhaSuporte />
      <div className="hidden lg:flex flex-1 flex-col justify-center px-16 bg-tinta text-white relative overflow-hidden">
        <svg aria-hidden="true" className="absolute -right-40 -bottom-40" width="700" height="700" fill="none" stroke="#00A28F"><circle cx="350" cy="350" r="60" opacity=".7"/><circle cx="350" cy="350" r="150" opacity=".45"/><circle cx="350" cy="350" r="250" opacity=".25"/><circle cx="350" cy="350" r="340" opacity=".12"/></svg>
        <h1 className="relative text-5xl font-bold leading-[1.05] tracking-tight max-w-md">Gerencie seu Wi-Fi em um só lugar.</h1>
        <ul className="relative mt-8 space-y-3 text-white/75">
          <li>✓ Portal de acesso com PIX e cartão</li>
          <li>✓ LGPD e Marco Civil em dia</li>
          <li>✓ MikroTik, Omada, UniFi e Grandstream</li>
        </ul>
      </div>
      <div className="flex flex-1 items-center justify-center p-4">
        <form onSubmit={handleLogin} className="bg-white border border-nevoa-linha p-6 sm:p-8 rounded-painel w-full max-w-sm">
          <div className="mb-6 text-center">
            <h2 className="text-2xl font-bold text-apex-900">Entrar</h2>
            <p className="text-sm text-gray-500 mt-1">Acesse o painel de {nome}</p>
          </div>
          {erro && <p role="alert" className="text-red-600 text-sm mb-4 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{erro}</p>}

          <div className="mb-4">
            <label className="block text-gray-600 mb-2 text-sm">Email</label>
            <input type="email" name="email" autoFocus maxLength={254} autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="email" enterKeyHint="next" value={email} onChange={(e) => setEmail(e.target.value)} className={inp} required />
          </div>

          <div className="mb-6">
            <label className="block text-gray-600 mb-2 text-sm">Senha</label>
            <div className="relative">
              <input type={verSenha ? "text" : "password"} name="password" maxLength={256} autoComplete="current-password" enterKeyHint="go" value={senha} onChange={(e) => setSenha(e.target.value)} className={`${inp} pr-16`} required />
              <button type="button" onClick={() => setVerSenha((v) => !v)} className="absolute inset-y-0 right-0 px-3 text-sm text-apex-600 cursor-pointer" aria-label={verSenha ? "Ocultar senha" : "Mostrar senha"}>
                {verSenha ? "Ocultar" : "Mostrar"}
              </button>
            </div>
          </div>

          <button type="submit" disabled={enviando} className="w-full bg-ambar text-[#2A1500] py-3 rounded-controle hover:brightness-95 transition-colors duration-200 cursor-pointer font-medium disabled:opacity-60 disabled:cursor-wait">
            {enviando ? 'Entrando...' : 'Entrar'}
          </button>
        </form>
      </div>
    </div>
  )
}
