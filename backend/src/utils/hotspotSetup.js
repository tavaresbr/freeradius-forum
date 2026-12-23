const { criarConexao: criarConexaoRouterOS } = require("./conexaoRouterOS");
require("./routerosPatch"); // !empty do RouterOS 7 (ver utils/routerosPatch.js)
const { lerDoRoteador, paraORoteador } = require("./textoRouterOS"); // a lib fala win1252; o RouterOS guarda UTF-8
const { calcularRede, validarPool, redesSobrepoem, ipParaInt, intParaIp } = require("./redeHotspot");
const { HOTSPOT_PADROES, DNS_SEGURO, BRIDGE_HOTSPOT, ON_LOGOUT_HOTSPOT, scriptOnLogout, BLOCK_REDIRECT, LOG_CONEXOES, BLOQUEIO_GERENCIA } = require("../constants/hotspotDefaults");

const NOME_PORTA_VALIDO = /^[A-Za-z0-9._-]{1,32}$/;
const TIPOS_PORTA_BRIDGE = /^(ether|wlan|wifi)/i;

/** Normaliza o pedido de bridge vindo do corpo da requisicao (nunca confiar no cliente). */
function sanitizarBridge(config = {}) {
  if (config.criarBridge !== true) return { criarBridge: false, portasBridge: [] };
  const lista = Array.isArray(config.portasBridge) ? config.portasBridge : [];
  const portas = [...new Set(lista.filter((p) => typeof p === "string" && NOME_PORTA_VALIDO.test(p)))]
    .slice(0, BRIDGE_HOTSPOT.maxPortas);
  return { criarBridge: true, portasBridge: portas };
}

// Tunel/VPN/loopback nunca pode ser a interface do hotspot: o hotspot, o DHCP e o IP do hotspot em cima
// do WireGuard (wg-hotspot) derrubam a VPN pela qual o painel administra o roteador.
const TIPOS_TUNEL = /^(wg|wireguard|ovpn|ovpn-out|ovpn-in|l2tp|l2tp-out|sstp|sstp-out|pptp|pptp-out|gre|eoip|ipip|6to4|vxlan|lo|loopback)$/i;
const ehInterfaceTunel = (nome = "", tipo = "") => TIPOS_TUNEL.test(String(tipo)) || /^(wg|wireguard|ovpn|l2tp|sstp|pptp|gre|eoip|ipip)[-_]?/i.test(String(nome)) || String(nome).toLowerCase() === "lo";

const ehInterfaceWifi = (nome = "", tipo = "") => /^wlan|^wifi/i.test(nome) || /^(wlan|wireless)/i.test(tipo);

// RouterOS 7.15+ exige Message-Authenticator na resposta e descarta o Access-Accept do FreeRADIUS
// sem ele; no v6 o parametro nao existe (erro esperado, nao e falha).
const SEM_MESSAGE_AUTH = /no such command|unknown parameter|expected end of command|no such item/i;
async function desligarRequireMessageAuth(escrever, id) {
  try {
    await escrever("/radius/set", [`=.id=${id}`, "=require-message-auth=no"]);
    return true;
  } catch (e) {
    if (SEM_MESSAGE_AUTH.test(e.message || "")) return false;
    throw e;
  }
}

/**
 * Coloca a interface Wi-Fi em modo AP com o SSID informado (pacote wireless legado).
 * `print`/`write` sao os helpers do assistente (safePrint/safeWrite). Nunca lanca:
 * devolve { status: "ok" | "aviso", message } para virar um step.
 */
async function configurarWifiAP({ ifName, ssid, print, write }) {
  const nome = String(ssid || "").trim();
  if (!validarSsid(nome).ok) {
    return { status: "aviso", message: "Nome do Wi-Fi (SSID) invalido (1 a 32 caracteres); Wi-Fi nao alterado." };
  }
  try {
    const lista = await print("/interface/wireless/print");
    const atual = lista.find((w) => w.name === ifName);
    if (!atual) {
      return { status: "aviso", message: `Este roteador nao usa o pacote wireless legado (ou ${ifName} nao e Wi-Fi). Configure o SSID manualmente em /interface wifi.` };
    }
    await write("/interface/wireless/set", [
      `=numbers=${ifName}`, "=mode=ap-bridge", `=ssid=${paraORoteador(nome)}`, "=security-profile=default", "=disabled=no",
    ]);
    const depois = (await print("/interface/wireless/print")).find((w) => w.name === ifName);
    if (depois && depois.mode === "ap-bridge" && lerDoRoteador(depois.ssid) === nome) {
      return { status: "ok", message: `Wi-Fi ${ifName}: modo AP, SSID "${nome}"` };
    }
    return { status: "aviso", message: `Sem confirmacao do Wi-Fi. Confira: /interface wireless set ${ifName} mode=ap-bridge ssid="${nome}" disabled=no` };
  } catch (e) {
    return { status: "aviso", message: `Wi-Fi nao configurado: ${e.message}` };
  }
}

/**
 * Troca SO o nome (SSID) dos radios Wi-Fi de um equipamento ja configurado.
 * Diferente de `configurarWifiAP` (primeiro envio), NAO mexe em modo, perfil de seguranca nem em
 * habilitar/desabilitar o radio. `ler(path)` devolve { ok, itens } (leitura que expira = ok:false:
 * nunca vira "nao existe"); `escrever(path, args)` e' o write do roteador. Nunca lanca.
 * Devolve { status: 'ok'|'aviso'|'erro', message, radios: [{ nome, status, message }] }.
 */
const SSID_MAX = 32;
function validarSsid(ssid) {
  const nome = String(ssid == null ? "" : ssid).trim();
  if (!nome) return { ok: false, message: "Informe o nome do Wi-Fi." };
  if (Buffer.byteLength(nome, "utf8") > SSID_MAX) return { ok: false, message: `O nome do Wi-Fi pode ter no maximo ${SSID_MAX} bytes (acentos e emojis ocupam mais de 1).` };
  if (/[\x00-\x1f\x7f-\x9f"\\]/.test(nome)) return { ok: false, message: "O nome do Wi-Fi nao pode ter aspas, barra invertida nem caracteres de controle." };
  return { ok: true, nome };
}

async function lerWifi({ ler }) {
  const r = await ler("/interface/wireless/print");
  if (!r.ok) return { ok: false, legado: null, radios: [], message: "Nao consegui ler o Wi-Fi do roteador (demorou). Tente de novo." };
  const radios = r.itens.filter((w) => w && w.name).map((w) => ({
    nome: w.name, ssid: lerDoRoteador(w.ssid || ""), ligado: !(w.disabled === true || w.disabled === "true" || w.disabled === "yes"),
    rodando: w.running === true || w.running === "true" || w.running === "yes",
  }));
  if (radios.length === 0) {
    const novo = await ler("/interface/wifi/print");
    if (novo.ok && novo.itens.length > 0) {
      return { ok: true, legado: false, radios: [], message: "Este roteador usa o pacote Wi-Fi novo do RouterOS 7 (/interface wifi). Troque o nome em: /interface wifi configuration set [find] ssid=\"NOVO NOME\"" };
    }
    return { ok: true, legado: true, radios: [], message: "Nenhum radio Wi-Fi encontrado neste roteador." };
  }
  return { ok: true, legado: true, radios };
}

async function renomearWifi({ radios, ssid, ler, escrever }) {
  const v = validarSsid(ssid);
  if (!v.ok) return { status: "erro", message: v.message, radios: [] };
  if (!Array.isArray(radios) || radios.length === 0) return { status: "erro", message: "Escolha ao menos um radio.", radios: [] };
  try {
    const atual = await lerWifi({ ler });
    if (!atual.ok) return { status: "aviso", message: atual.message, radios: [] };
    if (!atual.legado || atual.radios.length === 0) return { status: "aviso", message: atual.message, radios: [] };
    const nomes = new Set(atual.radios.map((r) => r.nome));
    const inexistente = radios.find((r) => !nomes.has(r));
    if (inexistente) return { status: "erro", message: `O radio ${inexistente} nao existe neste roteador. Nada foi alterado.`, radios: [] };

    const resultado = [];
    for (const nome of radios) {
      try {
        await escrever("/interface/wireless/set", [`=numbers=${nome}`, `=ssid=${paraORoteador(v.nome)}`]);
        resultado.push({ nome, status: "pendente", message: "" });
      } catch (e) {
        resultado.push({ nome, status: "erro", message: `Falha ao gravar: ${e.message || "sem detalhe"}` });
      }
    }
    // Confere no roteador (a API do RB951 pode expirar ao gravar mesmo com o comando aplicado)
    let depois = null;
    for (let i = 0; i < 3 && !depois; i++) {
      if (i > 0) await new Promise((r) => setTimeout(r, 2000));
      const l = await lerWifi({ ler });
      if (l.ok && l.legado && l.radios.length > 0) depois = l;
    }
    for (const r of resultado) {
      if (r.status === "erro") continue;
      const lido = depois && depois.radios.find((x) => x.nome === r.nome);
      if (!depois) { r.status = "aviso"; r.message = "Gravado, mas nao consegui conferir. Confira em /interface wireless print."; }
      else if (lido && lido.ssid === v.nome) { r.status = "ok"; r.message = `Nome alterado para "${v.nome}"`; }
      else { r.status = "aviso"; r.message = `Sem confirmacao. Confira: /interface wireless set ${r.nome} ssid="${v.nome}"`; }
    }
    const status = resultado.some((r) => r.status === "erro") ? "erro" : resultado.some((r) => r.status === "aviso") ? "aviso" : "ok";
    return { status, message: status === "ok" ? "Nome do Wi-Fi alterado." : "Alguns radios nao foram confirmados.", radios: resultado };
  } catch (e) {
    return { status: "erro", message: `Nao foi possivel alterar o Wi-Fi: ${e.message || "sem detalhe"}`, radios: [] };
  }
}

/**
 * Prepara a bridge do hotspot: cria `BRIDGE_HOTSPOT.nome` se faltar e coloca nela as portas escolhidas.
 * Recusa porta inexistente, de tipo nao suportado, WAN, de outra bridge, com IP ou com DHCP server
 * proprio (entrar na bridge invalidaria o IP e pode derrubar o acesso). Idempotente. Nunca lanca:
 * devolve { ok, message, wifiPortas } e so escreve no roteador se TODAS as portas forem aceitas.
 */
async function prepararBridgeHotspot({ portas, print, write, nome = BRIDGE_HOTSPOT.nome, esperarMs = 2000 }) {
  const falha = (message) => ({ ok: false, message, wifiPortas: [] });
  try {
    if (!Array.isArray(portas) || portas.length === 0) return falha("Escolha ao menos uma porta/radio para a bridge do hotspot.");
    if (portas.length > BRIDGE_HOTSPOT.maxPortas) return falha(`Maximo de ${BRIDGE_HOTSPOT.maxPortas} portas na bridge.`);

    const interfaces = await print("/interface/print");
    const bridges = await print("/interface/bridge/print");
    const portasBridge = await print("/interface/bridge/port/print");
    const enderecos = await print("/ip/address/print");
    const dhcps = await print("/ip/dhcp-server/print");
    const dhcpClients = await print("/ip/dhcp-client/print");
    const pppoe = await print("/interface/pppoe-client/print");
    const rotas = await print("/ip/route/print");

    const wan = new Set([
      ...dhcpClients.map((d) => d.interface),
      ...pppoe.map((x) => x.interface),
      ...rotas.filter((r) => r["dst-address"] === "0.0.0.0/0")
        .map((r) => ((r["gateway-status"] || "").match(/via\s+(\S+)/) || [])[1] || r.gateway),
    ].filter(Boolean));

    for (const porta of portas) {
      const itf = interfaces.find((i) => i.name === porta);
      if (!itf) return falha(`A interface ${porta} nao existe neste roteador.`);
      if (!TIPOS_PORTA_BRIDGE.test(porta) && !TIPOS_PORTA_BRIDGE.test(itf.type || "")) {
        return falha(`A interface ${porta} (${itf.type || "?"}) nao pode entrar na bridge do hotspot (so ethernet e Wi-Fi).`);
      }
      if (wan.has(porta)) return falha(`A interface ${porta} e a WAN (uplink de internet); nao pode entrar na bridge do hotspot.`);
      const jaBridge = portasBridge.find((b) => b.interface === porta);
      if (jaBridge && jaBridge.bridge !== nome) {
        return falha(`A interface ${porta} ja e porta da bridge ${jaBridge.bridge}. Remova-a de la antes (/interface bridge port remove).`);
      }
      if (enderecos.some((a) => a.interface === porta)) {
        return falha(`A interface ${porta} tem IP configurado; adicionar a uma bridge invalidaria o IP e pode derrubar o acesso. Remova o IP antes.`);
      }
      if (dhcps.some((d) => d.interface === porta)) {
        return falha(`A interface ${porta} tem DHCP server proprio; remova-o antes de usar a porta na bridge do hotspot.`);
      }
    }

    // O RouterOS aplica o "add" mas a resposta da API as vezes nao chega (timeout). Em vez de falhar na
    // hora, espera um pouco e confere no roteador se a bridge/porta foi criada de fato.
    const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let houveTimeout = false;
    if (!bridges.some((b) => b.name === nome)) {
      const r = await write("/interface/bridge/add", [`=name=${nome}`, "=comment=hotspot"], 30000);
      if (r === "timeout") {
        // Ate 3 leituras (print vazio por expirar nao prova que a bridge nao existe); se continuar
        // ausente, repete o add 1x ("ja existe" nao e erro).
        let existe = false;
        for (let tentativa = 1; tentativa <= 3 && !existe; tentativa++) {
          await esperar(esperarMs);
          const agora = await print("/interface/bridge/print", 8000);
          existe = agora.some((b) => b.name === nome);
          if (!existe && tentativa === 2) await write("/interface/bridge/add", [`=name=${nome}`, "=comment=hotspot"]);
        }
        if (!existe) return falha(`Sem resposta ao criar a bridge ${nome} e ela nao apareceu no roteador. Confira /interface bridge print e tente de novo.`);
      }
    }
    for (const porta of portas) {
      if (portasBridge.some((b) => b.interface === porta && b.bridge === nome)) continue;
      // O switch do RB951 leva alguns segundos para reconfigurar cada porta; 30 s evita empilhar adds.
      const r = await write("/interface/bridge/port/add", [`=bridge=${nome}`, `=interface=${porta}`], 30000);
      if (r === "timeout") houveTimeout = true;
    }

    // Roteador lento: cada porta que entra na bridge faz o switch do RB951 se reconfigurar e a API
    // responde as leituras so depois (caso real RB08/RB09: as 5 portas JA estavam na bridge quando o
    // assistente desistiu). Entao a conferencia e paciente: ate 8 leituras (8 s cada, espera entre elas)
    // e so re-adiciona o que falta nas leituras 4 e 7, para nao empilhar comandos num roteador ocupado.
    if (houveTimeout) await esperar(esperarMs);
    let faltando = portas;
    for (let tentativa = 1; tentativa <= 8; tentativa++) {
      const depois = await print("/interface/bridge/port/print", 8000);
      faltando = portas.filter((p) => !depois.some((b) => b.interface === p && b.bridge === nome));
      if (!faltando.length) break;
      if (tentativa < 8) {
        await esperar(esperarMs * 2);
        if (tentativa === 4 || tentativa === 7) {
          for (const porta of faltando) await write("/interface/bridge/port/add", [`=bridge=${nome}`, `=interface=${porta}`], 30000);
        }
      }
    }
    if (faltando.length) return falha(`Sem confirmacao de que ${faltando.join(", ")} entrou na bridge ${nome}. Confira no roteador: /interface bridge port print (se as portas estiverem la, rode o assistente de novo).`);

    const wifiPortas = portas.filter((p) => ehInterfaceWifi(p));
    // Isolamento entre clientes do mesmo radio (pacote wireless legado); best-effort, como no script de instalacao.
    for (const p of wifiPortas) {
      try { await write("/interface/wireless/set", [`=numbers=${p}`, "=default-forwarding=no"]); } catch (e) { /* pacote wifi novo */ }
    }
    return { ok: true, message: `Bridge ${nome} com ${portas.join(", ")}`, wifiPortas };
  } catch (e) {
    return falha(`Bridge do hotspot nao preparada: ${e.message}`);
  }
}

/**
 * Garante que o cliente do hotspot use o PROPRIO roteador como DNS (o hotspot so intercepta o
 * DNS que passa por ele; com 8.8.8.8 direto o redirect ao portal nunca dispara) e que o roteador
 * aceite consultas dos clientes. Nunca lanca: devolve { status: "ok" | "aviso", message }.
 * Leitura vazia/expirada nunca vira escrita (so a rede ja lida e diferente do gateway e' alterada).
 */
async function garantirDnsDoHotspot({ gateway, network, print, write }) {
  const avisos = [];
  const feitos = [];
  try {
    const nets = await print("/ip/dhcp-server/network/print");
    const rede = (nets || []).find((n) => n.address === network);
    if (!rede) {
      await write("/ip/dhcp-server/network/add", [`=address=${network}`, `=gateway=${gateway}`, `=dns-server=${gateway}`]);
      feitos.push(`rede DHCP criada com DNS ${gateway}`);
    } else if (String(rede["dns-server"] || "") !== gateway) {
      await write("/ip/dhcp-server/network/set", [`=.id=${rede[".id"]}`, `=dns-server=${gateway}`]);
      feitos.push(`DNS do DHCP trocado para ${gateway}`);
    }
  } catch (e) {
    avisos.push(`DNS do DHCP nao conferido: ${e.message}`);
  }
  try {
    const dns = ((await print("/ip/dns/print")) || [])[0];
    if (!dns) avisos.push("nao consegui ler o DNS do roteador (allow-remote-requests nao conferido)");
    else if (!["yes", "true"].includes(String(dns["allow-remote-requests"]))) {
      await write("/ip/dns/set", ["=allow-remote-requests=yes"]);
      feitos.push("DNS do roteador liberado para os clientes");
    }
  } catch (e) {
    avisos.push(`DNS do roteador nao conferido: ${e.message}`);
  }
  if (avisos.length) return { status: "aviso", message: [...feitos, ...avisos].join("; ") };
  return { status: "ok", message: feitos.length ? feitos.join("; ") : `Clientes usam ${gateway} como DNS` };
}

/**
 * Liga ou desliga o DNS seguro (filtro de conteudo adulto) do hotspot. Nunca lanca: devolve
 * { status: "ok" | "aviso", message }. `ligar` = true aplica; false so reverte se o roteador estiver
 * usando os servidores filtrados (nao desfaz DNS configurado a mao).
 */
async function configurarDnsSeguro({ ligar, gateway, network, print, write }) {
  try {
    const nets = await print("/ip/dhcp-server/network/print");
    const rede = nets.find((n) => n.address === network);
    if (ligar) {
      await write("/ip/dns/set", [`=servers=${DNS_SEGURO.servidores}`, "=allow-remote-requests=yes"]);
      if (rede) await write("/ip/dhcp-server/network/set", [`=.id=${rede[".id"]}`, `=dns-server=${gateway}`]);
      return { status: "ok", message: `DNS seguro ligado (OpenDNS FamilyShield); clientes usam ${gateway} como DNS` };
    }
    const dns = (await print("/ip/dns/print"))[0];
    if (!dns) return { status: "aviso", message: "Nao foi possivel ler o DNS do roteador; DNS seguro nao alterado." };
    if (!String(dns.servers || "").includes(DNS_SEGURO.servidores.split(",")[0])) {
      return { status: "ok", message: "DNS seguro ja estava desligado" };
    }
    await write("/ip/dns/set", [`=servers=${DNS_SEGURO.padrao}`, "=allow-remote-requests=yes"]);
    if (rede) await write("/ip/dhcp-server/network/set", [`=.id=${rede[".id"]}`, `=dns-server=${gateway}`]);
    return { status: "ok", message: "DNS seguro desligado (DNS padrao restaurado)" };
  } catch (e) {
    return { status: "aviso", message: `DNS seguro nao alterado: ${e.message}` };
  }
}

/**
 * on-logout opcional do user profile "default" (nunca lanca). Nunca sobrescreve script alheio:
 * so grava se estiver vazio ou for o nosso (marcador); leitura que falha = nao grava.
 */
async function configurarOnLogout({ ligar, print, write }) {
  try {
    const perfis = await print("/ip/hotspot/user/profile/print", ["=.proplist=.id,name,on-logout"]);
    const padrao = Array.isArray(perfis) ? perfis.find((p) => p.name === "default") : null;
    if (!padrao) return { status: "aviso", message: "Nao foi possivel ler o user profile default; on-logout nao alterado." };
    const atual = String(padrao["on-logout"] || "").trim();
    const nosso = atual.includes(ON_LOGOUT_HOTSPOT.marcador);
    if (atual && !nosso) {
      return { status: "aviso", message: "O user profile default ja tem um on-logout proprio; nao foi alterado." };
    }
    if (ligar) {
      await write("/ip/hotspot/user/profile/set", ["=numbers=default", `=on-logout=${scriptOnLogout()}`]);
      return { status: "ok", message: "on-logout ligado: ao fim da sessao o aparelho e' desconectado do Wi-Fi (se nao houver outra sessao dele)" };
    }
    if (!nosso) return { status: "ok", message: "on-logout ja estava desligado" };
    await write("/ip/hotspot/user/profile/set", ["=numbers=default", "=on-logout="]);
    return { status: "ok", message: "on-logout desligado" };
  } catch (e) {
    return { status: "aviso", message: `on-logout nao alterado: ${e.message}` };
  }
}

/**
 * BlockRedirect opcional (nunca lanca): regras deny no walled garden para os hosts de teste de conexao
 * (BLOCK_REDIRECT). Ligar so cria o que falta; desligar remove SO as regras com o nosso comentario.
 */
async function configurarBlockRedirect({ ligar, print, write }) {
  try {
    const regras = await print("/ip/hotspot/walled-garden/print");
    if (!Array.isArray(regras)) return { status: "aviso", message: "Nao foi possivel ler o walled garden; BlockRedirect nao alterado." };
    const nossas = regras.filter((r) => r.comment === BLOCK_REDIRECT.comentario);
    if (ligar) {
      let criadas = 0;
      for (const host of BLOCK_REDIRECT.hosts) {
        if (nossas.some((r) => r["dst-host"] === host)) continue;
        await write("/ip/hotspot/walled-garden/add", [`=dst-host=${host}`, "=action=deny", `=comment=${BLOCK_REDIRECT.comentario}`]);
        criadas++;
      }
      return { status: "ok", message: criadas ? `BlockRedirect ligado (${criadas} regra(s) criada(s))` : "BlockRedirect ja estava ligado" };
    }
    if (!nossas.length) return { status: "ok", message: "BlockRedirect ja estava desligado" };
    for (const r of nossas) await write("/ip/hotspot/walled-garden/remove", [`=.id=${r[".id"]}`]);
    return { status: "ok", message: `BlockRedirect desligado (${nossas.length} regra(s) removida(s))` };
  } catch (e) {
    return { status: "aviso", message: `BlockRedirect nao alterado: ${e.message}` };
  }
}

/**
 * Log de conexoes novas (opcional, nunca lanca): regra mangle log (so a rede do hotspot, com teto de taxa),
 * acao de log em memoria propria e regra de logging firewall -> essa acao. Desligar remove SO o que tem o
 * nosso nome/comentario. Limite: o log geral do roteador (regra padrao "info") tambem recebe estas linhas.
 */
async function configurarLogConexoes({ ligar, network, print, write }) {
  try {
    const mangle = await print("/ip/firewall/mangle/print");
    const acoes = await print("/system/logging/action/print");
    const regras = await print("/system/logging/print");
    if (![mangle, acoes, regras].every(Array.isArray)) {
      return { status: "aviso", message: "Nao foi possivel ler a configuracao de log; log de conexoes nao alterado." };
    }
    const meuMangle = mangle.filter((m) => m.comment === LOG_CONEXOES.comentario);
    const minhaAcao = acoes.find((a) => a.name === LOG_CONEXOES.acao);
    const minhasRegras = regras.filter((r) => r.action === LOG_CONEXOES.acao);
    if (ligar) {
      if (!network) return { status: "aviso", message: "Rede do hotspot desconhecida; log de conexoes nao ligado." };
      if (!minhaAcao) await write("/system/logging/action/add", [`=name=${LOG_CONEXOES.acao}`, "=target=memory", `=memory-lines=${LOG_CONEXOES.linhas}`]);
      if (!minhasRegras.length) await write("/system/logging/add", ["=topics=firewall", `=action=${LOG_CONEXOES.acao}`]);
      if (!meuMangle.length) {
        await write("/ip/firewall/mangle/add", [
          "=chain=forward", `=src-address=${network}`, "=connection-state=new", `=limit=${LOG_CONEXOES.limite}`,
          "=action=log", `=log-prefix=${LOG_CONEXOES.prefixo}`, `=comment=${LOG_CONEXOES.comentario}`,
        ]);
      }
      return { status: "ok", message: `Log de conexoes ligado (prefixo ${LOG_CONEXOES.prefixo}, ate ${LOG_CONEXOES.linhas} linhas na acao ${LOG_CONEXOES.acao})` };
    }
    if (!meuMangle.length && !minhaAcao && !minhasRegras.length) return { status: "ok", message: "Log de conexoes ja estava desligado" };
    for (const m of meuMangle) await write("/ip/firewall/mangle/remove", [`=.id=${m[".id"]}`]);
    for (const r of minhasRegras) await write("/system/logging/remove", [`=.id=${r[".id"]}`]);
    if (minhaAcao) await write("/system/logging/action/remove", [`=.id=${minhaAcao[".id"]}`]);
    return { status: "ok", message: "Log de conexoes desligado" };
  } catch (e) {
    return { status: "aviso", message: `Log de conexoes nao alterado: ${e.message}` };
  }
}

/**
 * Bloqueia a gerencia do roteador (Winbox/SSH/Telnet/FTP/API) para a rede do hotspot (nunca lanca, idempotente).
 * Cria 1 regra `input drop` com o comentario fixo BLOQUEIO_GERENCIA.comentario, no TOPO da chain (antes de qualquer
 * accept generico). Nao escreve se a leitura do firewall falhar, se a rede for desconhecida ou se ela se sobrepoe a
 * faixa da VPN do painel (o servidor administra o roteador por la). Nunca remove nem altera regras alheias.
 * `network` = rede do hotspot em CIDR (ex.: 10.5.50.0/24).
 */
async function configurarBloqueioGerencia({ network, print, write }) {
  try {
    const cidr = String(network || "").trim().match(/^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/);
    const ip = cidr ? ipParaInt(cidr[1]) : null;
    const pfx = cidr ? Number(cidr[2]) : NaN;
    if (ip === null || !(pfx >= 8 && pfx <= 30)) {
      return { status: "aviso", message: "Rede do hotspot desconhecida; bloqueio da gerencia nao aplicado." };
    }
    const mascara = (0xffffffff << (32 - pfx)) >>> 0;
    const rede = (ip & mascara) >>> 0;
    const fim = (rede | (~mascara >>> 0)) >>> 0;
    const vpn = ipParaInt(BLOQUEIO_GERENCIA.vpn.split("/")[0]);
    if (vpn !== null && rede <= vpn + 255 && vpn <= fim) {
      return { status: "aviso", message: "A rede do hotspot se sobrepoe a faixa da VPN; bloqueio da gerencia nao aplicado." };
    }
    network = `${intParaIp(rede)}/${pfx}`; // sempre o endereco de rede (o fallback do assistente pode vir como IP do gateway)
    const regras = await print("/ip/firewall/filter/print");
    if (!Array.isArray(regras)) return { status: "aviso", message: "Nao foi possivel ler o firewall; bloqueio da gerencia nao alterado." };
    if (regras.some((r) => r.comment === BLOQUEIO_GERENCIA.comentario)) return { status: "ok", message: "Bloqueio da gerencia ja estava ativo" };
    const args = [
      "=chain=input", "=action=drop", "=protocol=tcp", `=dst-port=${BLOQUEIO_GERENCIA.portas}`,
      `=src-address=${network}`, `=comment=${BLOQUEIO_GERENCIA.comentario}`,
    ];
    try {
      await write("/ip/firewall/filter/add", [...args, "=place-before=0"]);
    } catch (_) {
      await write("/ip/firewall/filter/add", args); // sem posicao (firewall vazio): vai ao fim
    }
    return { status: "ok", message: `Bloqueio da gerencia do roteador criado (portas ${BLOQUEIO_GERENCIA.portas} para ${network})` };
  } catch (e) {
    return { status: "aviso", message: `Bloqueio da gerencia nao aplicado: ${e.message}` };
  }
}

/**
 * Configura hotspot completo no MikroTik via API com streaming de steps.
 * Cada step é enviado em tempo real via callback onStep(step).
 *
 * Etapas:
 * 1. IP na interface
 * 2. Pool de IPs
 * 3. DHCP server + network
 * 4. Hotspot profile (com RADIUS)
 * 5. Hotspot server
 * 6. RADIUS client
 * 7. Walled garden
 * 8. Masquerade (NAT)
 * 9. Login page (download via /tool/fetch)
 */
async function configurarHotspot(mikrotik, portal, systemDomain, config = {}, empresa = {}, onStep = null, portalHost = null) {
  // Dominio proprio do portal (SaaS): redirect do login.html e walled garden passam a incluir o dominio da empresa.
  const dominiosLiberados = [...new Set([systemDomain, portalHost].filter(Boolean))];
  const conn = criarConexaoRouterOS({
    host: mikrotik.ip,
    user: mikrotik.usuario,
    password: mikrotik.senha,
    port: mikrotik.porta || 8728,
    keepalive: false,
    timeout: 30000,
  });

  const steps = [];
  const { criarBridge, portasBridge } = sanitizarBridge(config);
  const ifName = criarBridge ? BRIDGE_HOTSPOT.nome : (config.interface || "ether2");
  const localAddress = config.localAddress || "10.5.50.1/24";
  const poolName = config.poolName || "hs-pool";
  const dnsName = config.dnsName || "";
  const wifiSsid = (config.wifiSsid || "").trim();
  const radiusServerIp = config.radiusServerIp || "10.8.0.1";
  const radiusSecret = config.radiusSecret || mikrotik.senha;

  // Rede calculada de verdade (antes assumia /24 alinhado e errava /23 e /22).
  const infoRede = calcularRede(localAddress);
  const gateway = infoRede.ok ? infoRede.gateway : localAddress.split("/")[0];
  const network = infoRede.ok ? infoRede.network : localAddress;
  // Sem faixa informada, o pool cobre a rede inteira (menos o gateway).
  const poolRange = (config.poolRange && String(config.poolRange).trim()) || (infoRede.ok ? infoRede.poolPadrao : "");

  // Print vazio de verdade volta na hora; 8 s so pesam quando a API do roteador esta lenta (RB951 expirava
  // em 3 s e gerava falso negativo: 'a bridge nao apareceu' com a bridge criada).
  const PRINT_TIMEOUT = 8000;
  const WRITE_TIMEOUT = 10000;
  // /tool/fetch conclui no roteador mas, em alguns modelos (hAP), a resposta da API
  // demora ou nunca volta; por isso o resultado e confirmado em /file/print.
  const FETCH_TIMEOUT = 45000;
  const esperar = (ms) => new Promise(resolve => setTimeout(resolve, ms));

  const safePrint = async (path, timeoutMs = PRINT_TIMEOUT) => {
    return Promise.race([
      conn.write(path).then(r => Array.isArray(r) ? r : []).catch(e => {
        if (e.errno === "UNKNOWNREPLY" || (e.message && e.message.includes("!empty"))) return [];
        throw e;
      }),
      new Promise(resolve => setTimeout(() => resolve([]), timeoutMs))
    ]);
  };

  const safeWrite = async (path, args, timeoutMs = WRITE_TIMEOUT) => {
    return Promise.race([
      conn.write(path, args).catch(e => {
        if (e.errno === "UNKNOWNREPLY") return "ok";
        if (e.message && e.message.includes("already")) return "exists";
        throw e;
      }),
      new Promise(resolve => setTimeout(() => resolve("timeout"), timeoutMs))
    ]);
  };

  // Le um arquivo do roteador. Lista todos os arquivos (nunca vem vazia, entao nao
  // sofre do !empty) e so pede o conteudo quando o arquivo existe.
  const lerArquivo = async (caminho) => {
    const lista = await Promise.race([
      conn.write("/file/print", ["=.proplist=name,size,creation-time"]).then(r => Array.isArray(r) ? r : []).catch(() => []),
      new Promise(resolve => setTimeout(() => resolve([]), 8000)),
    ]);
    const info = lista.find(f => f.name === caminho);
    if (!info) return null;
    const comConteudo = await Promise.race([
      conn.write("/file/print", [`?name=${caminho}`, "=.proplist=name,contents"]).then(r => Array.isArray(r) ? r : []).catch(() => []),
      new Promise(resolve => setTimeout(() => resolve([]), 8000)),
    ]);
    return { ...info, contents: (comConteudo[0] && comConteudo[0].contents) || "" };
  };

  const addStep = (name, status, message) => {
    const step = { step: name, status, message, timestamp: new Date().toISOString() };
    steps.push(step);
    console.log(`[hotspot] ${status}: ${message}`);
    if (onStep) onStep(step);
  };

  try {
    // Rede e pool invalidos param ANTES de qualquer conexao ou escrita no roteador.
    const poolOk = infoRede.ok ? validarPool(poolRange, infoRede) : { ok: false, erro: infoRede.erro };
    if (!poolOk.ok) {
      addStep("rede", "erro", poolOk.erro);
      return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
    }

    await conn.connect();
    addStep("conexao", "ok", `Conectado a ${mikrotik.ip}`);

    // === 00. Bridge do hotspot (opcional): varias radios/portas na mesma rede ===
    let wifiPortasBridge = [];
    if (criarBridge) {
      const b = await prepararBridgeHotspot({ portas: portasBridge, print: safePrint, write: safeWrite });
      if (!b.ok) {
        addStep("bridge", "erro", b.message);
        try { await conn.close(); } catch (e) {}
        return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
      }
      addStep("bridge", "ok", b.message);
      wifiPortasBridge = b.wifiPortas;
    }

    // === 0a. Interface nao pode ser VPN/tunel/loopback (derrubaria o acesso do painel ao roteador) ===
    if (!criarBridge) {
      const todas = await safePrint("/interface/print");
      const info = todas.find(i => i.name === ifName);
      if (ehInterfaceTunel(ifName, info && info.type)) {
        addStep("interface", "erro",
          `A interface ${ifName} e uma VPN/tunel (o painel administra o roteador por ela). Escolha uma porta ether ou o Wi-Fi da rede local.`);
        try { await conn.close(); } catch (e) {}
        return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
      }
    }

    // === 0. Interface nao pode ser porta de bridge (slave) ===
    // IP/DHCP em porta de bridge ficam invalidos e o hotspot nao atende os clientes.
    const bridgePorts = await safePrint("/interface/bridge/port/print");
    const bp = bridgePorts.find(b => b.interface === ifName);
    if (bp) {
      addStep("interface", "erro",
        `A interface ${ifName} e porta da bridge ${bp.bridge}. Remova-a da bridge (/interface bridge port remove) ou escolha outra interface livre.`);
      try { await conn.close(); } catch (e) {}
      return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
    }

    // === 0b. Interface nao pode ser a WAN (hotspot na uplink derruba a internet do roteador) ===
    const dhcpClients = await safePrint("/ip/dhcp-client/print");
    const pppoeClients = await safePrint("/interface/pppoe-client/print");
    const rotas = await safePrint("/ip/route/print");
    const ehWan = dhcpClients.some(d => d.interface === ifName)
      || pppoeClients.some(p => p.interface === ifName)
      || rotas.some(r => r["dst-address"] === "0.0.0.0/0"
        && (((r["gateway-status"] || "").match(/via\s+(\S+)/) || [])[1] === ifName || r.gateway === ifName));
    if (ehWan) {
      addStep("interface", "erro",
        `A interface ${ifName} e a WAN (uplink de internet) deste roteador. Escolha a interface da rede local/Wi-Fi.`);
      try { await conn.close(); } catch (e) {}
      return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
    }

    // === 0c. Wi-Fi: modo AP + SSID (so se a interface for Wi-Fi e o SSID foi informado) ===
    if (wifiSsid) {
      const radios = criarBridge ? wifiPortasBridge : (ehInterfaceWifi(ifName) ? [ifName] : []);
      for (const radio of radios) {
        const w = await configurarWifiAP({ ifName: radio, ssid: wifiSsid, print: safePrint, write: safeWrite });
        addStep("wifi", w.status, `${radio}: ${w.message}`);
      }
    }

    // === 0d. A rede nao pode se sobrepor a de outra interface (rota ambigua derruba clientes) ===
    {
      const jaTem = await safePrint("/ip/address/print");
      const conflito = jaTem.find((a) => a.interface !== ifName && a.address && redesSobrepoem(localAddress, a.address));
      if (conflito) {
        addStep("rede", "erro",
          `A rede ${network} se sobrepoe a ${conflito.address} da interface ${conflito.interface}. Escolha outra faixa de IP para o hotspot.`);
        try { await conn.close(); } catch (e) {}
        return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
      }
      if (infoRede.hosts) addStep("rede", "ok", `Rede ${network}: ate ${infoRede.hosts} clientes`);
    }

    // === 1. IP na interface ===
    try {
      const addresses = await safePrint("/ip/address/print");
      const hasAddr = addresses && addresses.find(a => a.interface === ifName);
      if (!hasAddr) {
        await safeWrite("/ip/address/add", [`=address=${localAddress}`, `=interface=${ifName}`]);
        addStep("ip", "ok", `IP ${localAddress} atribuido a ${ifName}`);
      } else {
        addStep("ip", "ok", `${ifName} ja tem IP: ${hasAddr.address}`);
      }
    } catch (e) {
      addStep("ip", "aviso", e.message);
    }

    // === 2. Pool ===
    try {
      const pools = await safePrint("/ip/pool/print");
      const exists = pools && pools.find(p => p.name === poolName);
      if (!exists) {
        await safeWrite("/ip/pool/add", [`=name=${poolName}`, `=ranges=${poolRange}`]);
        addStep("pool", "ok", `Pool ${poolName} criado (${poolRange})`);
      } else {
        addStep("pool", "ok", `Pool ${poolName} existe`);
      }
    } catch (e) {
      addStep("pool", "aviso", e.message);
    }

    // === 3. DHCP Server + Network ===
    try {
      const dnsR = await garantirDnsDoHotspot({ gateway, network, print: safePrint, write: safeWrite });
      addStep("dns_dhcp", dnsR.status, dnsR.message);

      const dhcps = await safePrint("/ip/dhcp-server/print");
      const dhcpExists = dhcps && dhcps.find(d => d.interface === ifName);
      if (!dhcpExists) {
        await safeWrite("/ip/dhcp-server/add", [
          `=name=dhcp-hotspot`,
          `=interface=${ifName}`,
          `=address-pool=${poolName}`,
          `=lease-time=${HOTSPOT_PADROES.dhcpLeaseTime}`,
          "=authoritative=after-2sec-delay",
          `=disabled=no`,
        ]);
        addStep("dhcp", "ok", `DHCP server criado em ${ifName}`);
      } else {
        addStep("dhcp", "ok", `DHCP ja existe em ${ifName}`);
      }
    } catch (e) {
      addStep("dhcp", "aviso", e.message);
    }

    // === 3b. DNS seguro (so se o assistente pediu: true liga, false desliga, ausente nao mexe) ===
    if (config.dnsSeguro === true || config.dnsSeguro === false) {
      const d = await configurarDnsSeguro({ ligar: config.dnsSeguro, gateway, network, print: safePrint, write: safeWrite });
      addStep("dns_seguro", d.status, d.message);
    }

    // === 4. Hotspot Profile ===
    try {
      const profiles = await safePrint("/ip/hotspot/profile/print");
      const prof = profiles && profiles.find(p => p.name === "hsprof-hotspot");
      const profArgs = [
        `=login-by=${HOTSPOT_PADROES.loginBy}`,
        "=use-radius=yes",
        "=radius-accounting=yes",
        "=html-directory=hotspot",
        `=radius-interim-update=${HOTSPOT_PADROES.radiusInterimUpdate}`,
        ...(dnsName ? [`=dns-name=${dnsName}`] : []),
      ];

      if (prof) {
        await safeWrite("/ip/hotspot/profile/set", [`=.id=${prof[".id"]}`, ...profArgs]);
        addStep("profile", "ok", "Profile atualizado (RADIUS habilitado)");
      } else {
        await safeWrite("/ip/hotspot/profile/add", ["=name=hsprof-hotspot", ...profArgs]);
        addStep("profile", "ok", "Profile hsprof-hotspot criado");
      }
    } catch (e) {
      addStep("profile", "aviso", e.message);
    }

    // === 5. Hotspot Server ===
    try {
      const servers = await safePrint("/ip/hotspot/print");
      const hs = servers && servers.find(s => s.name === "hotspot1");
      if (hs) {
        await safeWrite("/ip/hotspot/set", [
          `=.id=${hs[".id"]}`,
          `=interface=${ifName}`,
          `=address-pool=${poolName}`,
          "=profile=hsprof-hotspot",
          `=addresses-per-mac=${HOTSPOT_PADROES.addressesPerMac}`,
          "=disabled=no",
        ]);
        addStep("hotspot", "ok", "Hotspot server atualizado");
      } else {
        const r = await safeWrite("/ip/hotspot/add", [
          "=name=hotspot1",
          `=interface=${ifName}`,
          `=address-pool=${poolName}`,
          "=profile=hsprof-hotspot",
          `=addresses-per-mac=${HOTSPOT_PADROES.addressesPerMac}`,
          "=disabled=no",
        ]);
        if (r === "exists") {
          // hotspot1 ja existia (print pode ter estourado o timeout): forcar interface correta
          await safeWrite("/ip/hotspot/set", [
            "=numbers=hotspot1",
            `=interface=${ifName}`,
            `=address-pool=${poolName}`,
            "=profile=hsprof-hotspot",
            `=addresses-per-mac=${HOTSPOT_PADROES.addressesPerMac}`,
            "=disabled=no",
          ]);
          addStep("hotspot", "ok", `Hotspot server ja existia, atualizado para ${ifName}`);
        } else {
          addStep("hotspot", "ok", "Hotspot server criado");
        }
      }
    } catch (e) {
      addStep("hotspot", "aviso", e.message);
    }

    // === 5a. IP binding: o proprio gateway do hotspot nunca passa pelo login ===
    try {
      const binds = await safePrint("/ip/hotspot/ip-binding/print");
      if (!binds.find(b => b.address === gateway && b.type === "bypassed")) {
        await safeWrite("/ip/hotspot/ip-binding/add", [`=address=${gateway}`, "=type=bypassed", "=comment=hotspot-gateway"]);
      }
    } catch (e) {
      addStep("ip_binding", "aviso", e.message);
    }

    // === 5b. User Profile default - garante address-pool ===
    // Sem isso, quando o RADIUS retorna um groupname que nao existe como profile,
    // o MikroTik aplica o "default" que vem com address-pool=none de fabrica
    // e o login da "no address from ip pool" mesmo com Access-Accept.
    // Altera pelo NOME ("default"), sem depender do print (que expira em hAP lento e
    // fazia o wizard concluir, errado, que o perfil nao existia).
    try {
      const r = await safeWrite("/ip/hotspot/user/profile/set", [
        "=numbers=default",
        `=address-pool=${poolName}`,
        `=keepalive-timeout=${HOTSPOT_PADROES.keepaliveTimeout}`,
        `=idle-timeout=${HOTSPOT_PADROES.idleTimeout}`,
        "=add-mac-cookie=yes",
        `=mac-cookie-timeout=${HOTSPOT_PADROES.macCookieTimeout}`,
      ]);
      if (r === "timeout") {
        // O set pode ter sido aplicado mesmo sem resposta: confere o valor no roteador e,
        // se nao pegou, repete UMA vez com mais folga (API lenta, ex. RB951).
        const confere = async () => {
          await esperar(2000);
          const perfis = await Promise.race([
            conn.write("/ip/hotspot/user/profile/print", ["=.proplist=name,address-pool,keepalive-timeout"]).then(x => Array.isArray(x) ? x : []).catch(() => []),
            new Promise(resolve => setTimeout(() => resolve([]), 8000)),
          ]);
          const padrao = perfis.find(p => p.name === "default");
          return !!(padrao && padrao["address-pool"] === poolName);
        };
        let aplicado = await confere();
        if (!aplicado) {
          await safeWrite("/ip/hotspot/user/profile/set", [
            "=numbers=default",
            `=address-pool=${poolName}`,
            `=keepalive-timeout=${HOTSPOT_PADROES.keepaliveTimeout}`,
            `=idle-timeout=${HOTSPOT_PADROES.idleTimeout}`,
            "=add-mac-cookie=yes",
            `=mac-cookie-timeout=${HOTSPOT_PADROES.macCookieTimeout}`,
          ], 30000);
          aplicado = await confere();
        }
        if (aplicado) {
          addStep("user-profile", "ok", `User profile default apontando para ${poolName} (confirmado no roteador)`);
        } else {
          addStep("user-profile", "aviso",
            `Sem resposta ao ajustar o user profile default. Confirme no MikroTik: /ip hotspot user profile print (address-pool deve ser ${poolName})`);
        }
      } else {
        addStep("user-profile", "ok", `User profile default apontando para ${poolName}`);
      }
    } catch (e) {
      addStep("user-profile", "aviso", `User profile default nao ajustado: ${e.message}. Ajuste: /ip hotspot user profile set [find name=default] address-pool=${poolName}`);
    }

    // === 5c. on-logout (so se o assistente pediu: true liga, false desliga, ausente nao mexe) ===
    if (config.onLogout === true || config.onLogout === false) {
      const o = await configurarOnLogout({ ligar: config.onLogout, print: safePrint, write: safeWrite });
      addStep("on_logout", o.status, o.message);
    }

    // === 6. RADIUS Client ===
    try {
      const radiusList = await safePrint("/radius/print");
      const existing = radiusList && radiusList.find(r => r.service && r.service.includes("hotspot"));
      const radiusArgs = [
        `=address=${radiusServerIp}`,
        `=secret=${radiusSecret}`,
        "=service=hotspot",
        "=authentication-port=1812",
        "=accounting-port=1813",
        `=timeout=${HOTSPOT_PADROES.radiusTimeout}`,
      ];

      if (existing) {
        await safeWrite("/radius/set", [`=.id=${existing[".id"]}`, ...radiusArgs]);
        addStep("radius", "ok", `RADIUS atualizado (${radiusServerIp})`);
      } else {
        await safeWrite("/radius/add", radiusArgs);
        addStep("radius", "ok", `RADIUS criado (${radiusServerIp})`);
      }

      await safeWrite("/radius/incoming/set", ["=accept=yes", "=port=3799"]);

      const cliRadius = (await safePrint("/radius/print")).find(r => r.service && r.service.includes("hotspot"));
      if (cliRadius) {
        const aplicado = await desligarRequireMessageAuth(safeWrite, cliRadius[".id"]);
        if (aplicado) addStep("radius_msgauth", "ok", "RADIUS: require-message-auth=no (RouterOS 7.15+)");
      }
    } catch (e) {
      addStep("radius", "aviso", e.message);
    }

    // === 7. Walled Garden ===
    if (systemDomain) {
      try {
        const wg = await safePrint("/ip/hotspot/walled-garden/print");
        for (const dominio of dominiosLiberados) {
          const exists = wg && wg.find(w => w["dst-host"] && w["dst-host"].includes(dominio));
          if (!exists) {
            await safeWrite("/ip/hotspot/walled-garden/add", [
              `=dst-host=*${dominio}*`,
              "=action=allow",
            ]);
            addStep("walled_garden", "ok", `Dominio liberado: ${dominio}`);
          } else {
            addStep("walled_garden", "ok", `Walled garden ja tem ${dominio}`);
          }
        }
        // Dominios do Mercado Pago SDK (necessario para pagamento com cartao)
        // www.mercadopago.com hospeda o security.js (device fingerprint anti-fraude).
        // Sem ele o window.MP_DEVICE_SESSION_ID nao popula e o MP rejeita cartao como high_risk.
        const mpDomains = ["www.mercadopago.com", "sdk.mercadopago.com", "api.mercadopago.com", "http2.mlstatic.com", "secure-fields.mercadopago.com", "api-static.mercadopago.com", "api.mercadolibre.com"];
        for (const domain of mpDomains) {
          const mpExists = wg && wg.find(w => w["dst-host"] && w["dst-host"].includes(domain));
          if (!mpExists) {
            await safeWrite("/ip/hotspot/walled-garden/add", [
              `=dst-host=*${domain}*`,
              "=action=allow",
            ]);
          }
        }
        addStep("walled_garden_mp", "ok", "Dominios Mercado Pago SDK liberados");
        // Antifraude do cartao pela Efí (ClearSale): a biblioteca do portal carrega este script no navegador.
        // As chamadas a Efí em si passam pelo nosso dominio (/api/pagamentos/efi-lib).
        for (const domain of ["device.clearsale.com.br", "web.fpcs-monitor.com.br"]) {
          if (!(wg && wg.find(w => w["dst-host"] && w["dst-host"].includes(domain)))) {
            await safeWrite("/ip/hotspot/walled-garden/add", [`=dst-host=*${domain}*`, "=action=allow"]);
          }
        }
      } catch (e) {
        addStep("walled_garden", "aviso", e.message);
      }
    }

    // === 7b. BlockRedirect (so se o assistente pediu: true liga, false desliga, ausente nao mexe) ===
    if (config.blockRedirect === true || config.blockRedirect === false) {
      const b = await configurarBlockRedirect({ ligar: config.blockRedirect, print: safePrint, write: safeWrite });
      addStep("block_redirect", b.status, b.message);
    }

    // === 7c. Log de conexoes (so se o assistente pediu: true liga, false desliga, ausente nao mexe) ===
    if (config.logConexoes === true || config.logConexoes === false) {
      const l = await configurarLogConexoes({ ligar: config.logConexoes, network, print: safePrint, write: safeWrite });
      addStep("log_conexoes", l.status, l.message);
    }

    // === 7d. Bloqueio da gerencia do roteador para os clientes do Wi-Fi (sempre; idempotente) ===
    {
      const g = await configurarBloqueioGerencia({ network, print: safePrint, write: safeWrite });
      addStep("bloqueio_gerencia", g.status, g.message);
    }

    // === 8. Masquerade (NAT) ===
    try {
      const natRules = await safePrint("/ip/firewall/nat/print");
      const hasMasquerade = natRules && natRules.find(r =>
        r.chain === "srcnat" && r.action === "masquerade" && r["src-address"] === network
      );
      if (!hasMasquerade) {
        await safeWrite("/ip/firewall/nat/add", [
          "=chain=srcnat",
          `=src-address=${network}`,
          "=action=masquerade",
          `=comment=hotspot-masquerade`,
        ]);
        addStep("masquerade", "ok", `NAT masquerade criado para ${network}`);
      } else {
        addStep("masquerade", "ok", `Masquerade ja existe para ${network}`);
      }
    } catch (e) {
      addStep("masquerade", "aviso", e.message);
    }

    // === 8z. Paginas padrao do hotspot (redirect.html): ANTES de baixar login/error, pois o reset-html as sobrescreve ===
    try {
      const htmlDirPadrao = await resolveHotspotHtmlDir(conn);
      const pg = await garantirPaginasPadrao({
        htmlDir: htmlDirPadrao,
        listar: async () => {
          const r = await Promise.race([
            conn.write("/file/print", ["=.proplist=name"]).then(x => Array.isArray(x) ? x : null).catch(() => null),
            new Promise(resolve => setTimeout(() => resolve(null), 8000)),
          ]);
          return r ? r.map(f => f.name) : null;
        },
        resetar: async (dir) => {
          // reset-html exige o servidor do hotspot em "numbers" (sem ele: "incorrect usage, a comma-separated list is expected")
          const r = await safeWrite("/ip/hotspot/reset-html", ["=numbers=hotspot1"], 20000);
          if (r === "timeout") await esperar(3000);
        },
      });
      addStep("paginas_padrao", pg.status, pg.message);
    } catch (e) {
      addStep("paginas_padrao", "aviso", `Paginas padrao nao conferidas: ${e.message}`);
    }

    // === 9. Login Page (download via /tool/fetch) ===
    try {
      const empresaId = empresa.id || mikrotik.empresa_id || '';
      const empresaSlug = empresa.slug || 'default';
      const fetchUrl = `https://${systemDomain}/api/hotspot-login/${mikrotik.id}`;

      // Resolve html-directory real do profile ativo (fallback: "hotspot").
      const htmlDir = await resolveHotspotHtmlDir(conn);
      const dstLogin = `${htmlDir}/login.html`;

      let ok = false;
      const motivos = [];
      const motivo = (r, e) => e ? e.message : (r === "timeout" ? "timeout" : String(r));

      // Estado do arquivo ANTES do download, para distinguir arquivo novo de sobra antiga.
      const antes = await lerArquivo(dstLogin);

      // Depois de um timeout, confere no roteador se o arquivo foi (re)gravado:
      // o creation-time mudou ou o conteudo cita o ID deste equipamento.
      // Em roteador lento o arquivo pode aparecer depois da resposta expirar: reconfere
      // algumas vezes antes de desistir.
      const confirmarDownload = async () => {
        for (let i = 0; i < 3; i++) {
          if (i > 0) await esperar(4000);
          const depois = await lerArquivo(dstLogin);
          if (!depois || !(Number(depois.size) > 0)) continue;
          if (!antes || depois["creation-time"] !== antes["creation-time"]) return true;
          if (new RegExp(`(redirect/|mikrotik_id=)${mikrotik.id}\\b`).test(depois.contents)) return true;
        }
        return false;
      };

      try {
        const r = await safeWrite("/tool/fetch", [
          `=url=${fetchUrl}`,
          `=dst-path=${dstLogin}`,
          "=mode=https",
          "=check-certificate=no",
        ], FETCH_TIMEOUT);
        if (r !== "timeout") {
          addStep("login_page", "ok", `login.html baixado em ${dstLogin} (HTTPS)`);
          ok = true;
        } else if (await confirmarDownload()) {
          addStep("login_page", "ok", `login.html baixado em ${dstLogin} (HTTPS; confirmado no roteador)`);
          ok = true;
        } else {
          motivos.push(`HTTPS: ${motivo(r)}`);
        }
      } catch (e) { motivos.push(`HTTPS: ${motivo(null, e)}`); /* tenta HTTP */ }

      if (!ok) {
        try {
          const r = await safeWrite("/tool/fetch", [
            `=url=http://${systemDomain}/api/hotspot-login/${mikrotik.id}`,
            `=dst-path=${dstLogin}`,
            "=mode=http",
          ], FETCH_TIMEOUT);
          if (r !== "timeout") {
            addStep("login_page", "ok", `login.html baixado em ${dstLogin} (HTTP)`);
            ok = true;
          } else if (await confirmarDownload()) {
            addStep("login_page", "ok", `login.html baixado em ${dstLogin} (HTTP; confirmado no roteador)`);
            ok = true;
          } else {
            motivos.push(`HTTP: ${motivo(r)}`);
          }
        } catch (e) { motivos.push(`HTTP: ${motivo(null, e)}`); /* fallback manual */ }
      }

      if (!ok) {
        const fullUrl = `https://${portalHost || systemDomain}/hotspot/redirect/${mikrotik.id}?mac=$(mac)&ip=$(ip)&mikrotik_id=${mikrotik.id}&empresa_id=${empresaId}&empresa=${empresaSlug}`;
        addStep("login_page", "aviso",
          `Nao conseguiu baixar automaticamente (${motivos.join(' | ') || 'sem detalhe'}). Verifique DNS/rota do MikroTik ate ${systemDomain}. Substitua ${dstLogin} manualmente com redirect para: ${fullUrl}`
        );
      }
    } catch (e) {
      addStep("login_page", "aviso", e.message);
    }

    // === 9b. error.html: franquia esgotada / login recusado volta ao portal (nao e' critico) ===
    try {
      const htmlDir = await resolveHotspotHtmlDir(conn);
      const dstErro = `${htmlDir}/error.html`;
      const antesErro = await lerArquivo(dstErro);
      let okErro = false;
      for (let tentativa = 0; tentativa < 2 && !okErro; tentativa++) {
        const r = await safeWrite("/tool/fetch", [
          `=url=https://${systemDomain}/api/hotspot-erro/${mikrotik.id}`,
          `=dst-path=${dstErro}`,
          "=mode=https",
          "=check-certificate=no",
        ], FETCH_TIMEOUT);
        if (r !== "timeout") { okErro = true; break; }
        await esperar(3000);
        const depois = await lerArquivo(dstErro);
        if (depois && Number(depois.size) > 0 && (!antesErro || depois["creation-time"] !== antesErro["creation-time"])) okErro = true;
      }
      addStep("error_page", okErro ? "ok" : "aviso",
        okErro ? `error.html baixado em ${htmlDir}` : "error.html sem confirmacao (timeout); o login segue funcionando");
    } catch (e) {
      addStep("error_page", "aviso", `error.html nao baixado: ${e.message}`);
    }

    // === 9c. status.html: pagina de status do cliente logado (nao e' critico) ===
    try {
      const htmlDir = await resolveHotspotHtmlDir(conn);
      const dstStatus = `${htmlDir}/status.html`;
      const antesStatus = await lerArquivo(dstStatus);
      let okStatus = false;
      for (let tentativa = 0; tentativa < 2 && !okStatus; tentativa++) {
        const r = await safeWrite("/tool/fetch", [
          `=url=https://${systemDomain}/api/hotspot-status/${mikrotik.id}`,
          `=dst-path=${dstStatus}`,
          "=mode=https",
          "=check-certificate=no",
        ], FETCH_TIMEOUT);
        if (r !== "timeout") { okStatus = true; break; }
        await esperar(3000);
        const depois = await lerArquivo(dstStatus);
        if (depois && Number(depois.size) > 0 && (!antesStatus || depois["creation-time"] !== antesStatus["creation-time"])) okStatus = true;
      }
      addStep("status_page", okStatus ? "ok" : "aviso",
        okStatus ? `status.html baixado em ${htmlDir}` : "status.html sem confirmacao (timeout); use o botao 'Status' da linha do equipamento");
    } catch (e) {
      addStep("status_page", "aviso", `status.html nao baixado: ${e.message}`);
    }

    // === 10. Conferencia final: o que foi criado esta mesmo no roteador? ===
    {
      const v = await verificarConfiguracaoHotspot({ print: safePrint, ifName, poolName, htmlDir: await resolveHotspotHtmlDir(conn) });
      if (v.ok) {
        addStep("verificacao", "ok", "Conferido no roteador: hotspot, pool, profile com RADIUS e cliente RADIUS presentes");
      } else {
        addStep("verificacao", "erro",
          `O roteador NAO confirma a configuracao: ${v.faltando.join("; ")}. Confira /ip hotspot print, /ip pool print e /radius print; se faltar, rode o assistente de novo (e nao reaplique o script de instalacao rapida depois).`);
      }
    }

    try { await conn.close(); } catch (e) {}
    const faltouVerificar = steps.some(s => s.step === "verificacao" && s.status === "erro");
    addStep("finalizado", faltouVerificar ? "aviso" : "ok",
      faltouVerificar ? "Assistente terminou, mas a conferencia final falhou (veja acima)" : "Configuracao concluida!");

    const hasErrors = steps.some(s => s.status === "erro");
    return { success: !hasErrors, steps, log: steps.map(s => `[${s.status}] ${s.message}`) };
  } catch (err) {
    addStep("fatal", "erro", err.message);
    try { await conn.close(); } catch (e) {}
    return { success: false, steps, log: steps.map(s => `[${s.status}] ${s.message}`), error: err.message };
  }
}

/**
 * Garante as paginas padrao do hotspot (redirect.html). Sem elas o hotspot responde 404 a qualquer
 * site HTTP e o portal so abre digitando o IP. `listar()` devolve a lista de nomes de arquivo ou
 * null se a leitura expirou (nunca confundir "nao li" com "nao existe"); `resetar(dir)` roda o
 * reset-html. Nunca lanca. Devolve { status: 'ok'|'aviso'|'erro', message, resetou }.
 */
async function garantirPaginasPadrao({ htmlDir, listar, resetar, tentativas = 3, esperarMs = 2000 }) {
  const dorme = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const { PAGINAS_PADRAO_HOTSPOT } = require("../constants/hotspotDefaults");
  const alvo = `${htmlDir}/${PAGINAS_PADRAO_HOTSPOT.obrigatoria}`;
  const existe = async () => {
    for (let i = 0; i < tentativas; i++) {
      if (i > 0) await dorme(esperarMs);
      let nomes = null;
      try { nomes = await listar(); } catch (e) { nomes = null; }
      if (Array.isArray(nomes) && nomes.length > 0) return nomes.includes(alvo);
    }
    return null; // nao consegui ler
  };
  try {
    const antes = await existe();
    if (antes === true) return { status: "ok", message: `Paginas padrao do hotspot presentes em ${htmlDir}`, resetou: false };
    if (antes === null) return { status: "aviso", message: `Nao consegui ler a pasta ${htmlDir} para conferir o redirect.html`, resetou: false };
    try { await resetar(htmlDir); } catch (e) {
      return { status: "erro", message: `Faltam as paginas padrao (${alvo}) e o reset-html falhou: ${e.message || "sem detalhe"}. No roteador rode: /ip hotspot reset-html hotspot1`, resetou: false };
    }
    const depois = await existe();
    if (depois === true) return { status: "ok", message: `Paginas padrao do hotspot restauradas em ${htmlDir} (reset-html)`, resetou: true };
    return { status: "erro", message: `${alvo} continua ausente depois do reset-html: o portal so abrira digitando o IP. No roteador rode: /ip hotspot reset-html hotspot1`, resetou: true };
  } catch (e) {
    return { status: "aviso", message: `Falha ao conferir as paginas padrao: ${e.message}`, resetou: false };
  }
}

/**
 * Conferencia final do assistente: le do roteador se o hotspot realmente existe.
 * Sem isso o assistente dizia "concluida" mesmo quando as escritas nao pegaram (API lenta,
 * reset/reboot do roteador). `print(path)` e' o safePrint (devolve [] se expirar), entao cada
 * leitura e' repetida algumas vezes antes de dar o item como ausente. Nunca lanca.
 * Devolve { ok, faltando: [textos] }.
 */
async function verificarConfiguracaoHotspot({ print, ifName, poolName, htmlDir, tentativas = 3, esperarMs = 2000 }) {
  const dorme = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  const verdadeiro = (v) => v === true || v === "true" || v === "yes";
  const ler = async (path) => {
    for (let i = 0; i < tentativas; i++) {
      if (i > 0) await dorme(esperarMs);
      try {
        const r = await print(path, 8000);
        if (Array.isArray(r) && r.length > 0) return r;
      } catch (e) { /* tenta de novo */ }
    }
    return [];
  };
  const faltando = [];
  try {
    const servers = await ler("/ip/hotspot/print");
    const hs = servers.find(s => s.name === "hotspot1");
    if (!hs) faltando.push("hotspot server hotspot1 nao existe");
    else {
      if (hs.interface && hs.interface !== ifName) faltando.push(`hotspot1 esta em ${hs.interface} (esperado ${ifName})`);
      if (verdadeiro(hs.disabled)) faltando.push("hotspot1 esta desabilitado");
    }
    const pools = await ler("/ip/pool/print");
    if (!pools.find(p => p.name === poolName)) faltando.push(`pool ${poolName} nao existe`);
    const perfis = await ler("/ip/hotspot/profile/print");
    const prof = perfis.find(p => p.name === "hsprof-hotspot");
    if (!prof) faltando.push("profile hsprof-hotspot nao existe");
    else if (!verdadeiro(prof["use-radius"])) faltando.push("profile hsprof-hotspot sem use-radius");
    const radius = await ler("/radius/print");
    if (!radius.find(r => r.service && String(r.service).includes("hotspot"))) faltando.push("cliente RADIUS do hotspot nao existe");
    if (htmlDir) {
      const arquivos = await ler("/file/print");
      if (arquivos.length > 0 && !arquivos.find(f => f.name === `${htmlDir}/redirect.html`)) faltando.push(`${htmlDir}/redirect.html nao existe (sem ele o portal so abre digitando o IP; rode /ip hotspot reset-html hotspot1)`);
    }
  } catch (e) {
    faltando.push(`verificacao interrompida: ${e.message}`);
  }
  return { ok: faltando.length === 0, faltando };
}

// Descobre o html-directory do hotspot ativo no MikroTik.
// Necessario porque nem todo MikroTik usa "hotspot/" — o caminho real
// vem do "html-directory" do hotspot profile vinculado ao server ativo.
// Fallback: "hotspot" (default do RouterOS).
async function resolveHotspotHtmlDir(conn) {
  try {
    const safePrint = (path, args = []) => Promise.race([
      conn.write(path, args).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), 10000))
    ]);

    const servers = await safePrint("/ip/hotspot/print");
    let profileName = null;
    if (Array.isArray(servers) && servers.length) {
      const active = servers.find(s => s.disabled !== "true" && s.invalid !== "true") || servers[0];
      profileName = active && active.profile;
    }
    if (!profileName) profileName = "default";

    const profiles = await safePrint("/ip/hotspot/profile/print");
    const prof = Array.isArray(profiles) ? profiles.find(p => p.name === profileName) : null;
    const htmlDir = prof && prof["html-directory"];
    if (htmlDir && String(htmlDir).trim()) return String(htmlDir).trim();
    return await dirPadraoPorArquivos(safePrint);
  } catch (e) {
    return "hotspot";
  }
}

// Se o profile nao pode ser lido (print expirou), decide pela estrutura de arquivos:
// modelos com memoria flash (ex.: hAP) usam "flash/hotspot"; os demais, "hotspot".
async function dirPadraoPorArquivos(safePrint) {
  try {
    const arquivos = await safePrint("/file/print", ["=.proplist=name"]);
    if (Array.isArray(arquivos) && arquivos.some(f => String(f.name || "").startsWith("flash/hotspot"))) {
      return "flash/hotspot";
    }
  } catch (e) { /* usa o padrao */ }
  return "hotspot";
}

/**
 * Aplica SO os padroes do hotspot (keepalive, interim-update, timeout RADIUS) em um equipamento
 * ja configurado, sem refazer o resto. Usado por "Aplicar padroes em todos".
 * @param {Object} mikrotik - linha de `mikrotiks`
 * @param {Function} [criarConexao] - (opcoes) => conexao RouterOS (injetavel nos testes)
 * @returns {Promise<{ok: boolean, mensagem: string}>}
 */
async function aplicarPadroesHotspot(mikrotik, criarConexao = (opcoes) => criarConexaoRouterOS(opcoes)) {
  const conn = criarConexao({
    host: mikrotik.ip,
    user: mikrotik.usuario,
    password: mikrotik.senha,
    port: mikrotik.porta || 8728,
    keepalive: false,
    timeout: 8000,
  });
  const avisos = [];
  try {
    await conn.connect();

    // Cada ajuste e' independente: um que falha nao impede os outros.
    const aplicar = async (nome, fn) => {
      try { await fn(); } catch (e) { if (e.errno !== "UNKNOWNREPLY") avisos.push(`${nome}: ${e.message}`); }
    };

    await aplicar("hotspot profile", () => conn.write("/ip/hotspot/profile/set", [
      "=numbers=hsprof-hotspot",
      `=radius-interim-update=${HOTSPOT_PADROES.radiusInterimUpdate}`,
      `=login-by=${HOTSPOT_PADROES.loginBy}`,
    ]));
    await aplicar("user profile", () => conn.write("/ip/hotspot/user/profile/set", [
      "=numbers=default",
      `=keepalive-timeout=${HOTSPOT_PADROES.keepaliveTimeout}`,
      `=idle-timeout=${HOTSPOT_PADROES.idleTimeout}`,
      "=add-mac-cookie=yes",
      `=mac-cookie-timeout=${HOTSPOT_PADROES.macCookieTimeout}`,
    ]));
    await aplicar("radius", async () => {
      const lista = await conn.write("/radius/print").catch(() => []);
      const cli = (Array.isArray(lista) ? lista : []).find((r) => r.service && String(r.service).includes("hotspot"));
      if (!cli) throw new Error("cliente RADIUS do hotspot nao encontrado");
      await conn.write("/radius/set", [`=.id=${cli[".id"]}`, `=timeout=${HOTSPOT_PADROES.radiusTimeout}`]);
      await desligarRequireMessageAuth((c, a) => conn.write(c, a), cli[".id"]);
    });
    await aplicar("hotspot server", async () => {
      const lista = await conn.write("/ip/hotspot/print").catch(() => []);
      for (const h of (Array.isArray(lista) ? lista : [])) {
        await conn.write("/ip/hotspot/set", [`=.id=${h[".id"]}`, `=addresses-per-mac=${HOTSPOT_PADROES.addressesPerMac}`]);
      }
    });
    // Roteador na VPN: os outros enderecos 10.8.0.x sao roteadores de OUTRAS empresas. Descarta o que chega
    // pela wg-hotspot e nao vem do servidor (10.8.0.1). Nunca atinge o painel (que fala a partir do 10.8.0.1 ou
    // por outra interface). Sem a interface wg-hotspot nao faz nada; leitura que falha nao vira escrita.
    await aplicar("firewall VPN", async () => {
      const ifaces = await conn.write("/interface/print").catch(() => null);
      if (!Array.isArray(ifaces)) throw new Error("nao consegui ler as interfaces");
      if (!ifaces.some((i) => i.name === "wg-hotspot")) return;
      const regras = await conn.write("/ip/firewall/filter/print").catch(() => null);
      if (!Array.isArray(regras)) throw new Error("nao consegui ler o firewall");
      for (const [chain, comment] of [["input", "Bloqueia outros peers da VPN"], ["forward", "Bloqueia outros peers da VPN (forward)"]]) {
        if (regras.some((r) => r.comment === comment)) continue;
        await conn.write("/ip/firewall/filter/add", [
          `=chain=${chain}`, "=action=drop", "=in-interface=wg-hotspot", "=src-address=!10.8.0.1", `=comment=${comment}`,
        ]);
      }
    });

    // Bloqueia a gerencia do roteador (Winbox/SSH/API) para a rede do hotspot. A rede vem de /ip hotspot -> interface
    // -> /ip address; sem como descobrir com seguranca (leitura falha, varios IPs, rede invalida) nao escreve.
    await aplicar("bloqueio gerencia", async () => {
      const servers = await conn.write("/ip/hotspot/print").catch(() => null);
      const enderecos = await conn.write("/ip/address/print").catch(() => null);
      if (!Array.isArray(servers) || !Array.isArray(enderecos)) throw new Error("nao consegui ler o hotspot/enderecos");
      const ifaces = [...new Set(servers.map((h) => h.interface).filter(Boolean))];
      if (!ifaces.length) return; // sem hotspot server nao ha rede de clientes a proteger
      if (ifaces.length !== 1) throw new Error("nao descobri a interface do hotspot com seguranca");
      const doIf = enderecos.filter((a) => a.interface === ifaces[0] && a.address && String(a.disabled) !== "true");
      if (doIf.length !== 1) throw new Error("a interface do hotspot nao tem exatamente 1 IP; bloqueio da gerencia nao aplicado");
      const rede = calcularRede(doIf[0].address);
      if (!rede.ok) throw new Error(rede.erro);
      const r = await configurarBloqueioGerencia({
        network: rede.network,
        print: async (path) => { const l = await conn.write(path).catch(() => null); return Array.isArray(l) ? l : null; },
        write: (path, args) => conn.write(path, args),
      });
      if (r.status !== "ok") throw new Error(r.message);
    });

    return avisos.length
      ? { ok: false, mensagem: avisos.join(" | ") }
      : { ok: true, mensagem: "Padroes aplicados" };
  } catch (e) {
    return { ok: false, mensagem: `Falha ao conectar: ${e.message}` };
  } finally {
    try { await conn.close(); } catch { /* conexao ja caiu */ }
  }
}

module.exports = {
  garantirDnsDoHotspot, lerWifi, renomearWifi, validarSsid, garantirPaginasPadrao, ehInterfaceTunel, configurarHotspot, configurarOnLogout, configurarBlockRedirect, configurarLogConexoes, configurarBloqueioGerencia, configurarDnsSeguro, prepararBridgeHotspot, verificarConfiguracaoHotspot, sanitizarBridge, configurarWifiAP, ehInterfaceWifi, resolveHotspotHtmlDir, aplicarPadroesHotspot };
