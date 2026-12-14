const axios = require('axios');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { execSync } = require('child_process');
const db = require('../../db');
const { temColuna } = require('../utils/schemaCache');
const { TIPOS_GATEWAY } = require('../constants/tiposGateway');
const { ssidDoPeer } = require('../utils/ssid');
const { linhasWifi } = require('../utils/wifiScript');
const { comTrava } = require('../utils/limitePlano');
const { obterStatus, tabelaInexistente } = require('../utils/assinatura');
const { ehDonoPlataforma } = require('../utils/donoPlataforma');
const { subredeVpn } = require('../utils/vpnIp');

const FOLGA_PEERS = 2;      // peers alem dos equipamentos do plano (o peer nasce antes do equipamento)
const TETO_PEERS_ILIMITADO = 50;

const WG_URL = `http://127.0.0.1:${process.env.WG_PANEL_PORT || '51821'}`;
const WG_PASS = process.env.WG_PASS || '';
const COMPOSE_PATH = path.resolve(__dirname, '../../../infra/wireguard/docker-compose.yml');

let wgCookie = null;

const authenticate = async () => {
  try {
    const res = await axios.post(`${WG_URL}/api/session`, { password: WG_PASS });
    const setCookieHeader = res.headers['set-cookie'];
    if (Array.isArray(setCookieHeader)) {
      wgCookie = setCookieHeader[0].split(';')[0];
    } else if (setCookieHeader) {
      wgCookie = setCookieHeader.split(';')[0];
    }
    return true;
  } catch (error) {
    console.error('Erro ao autenticar no wg-easy:', error.message);
    return false;
  }
};

const makeRequest = async (method, path, data = null) => {
  if (!wgCookie) await authenticate();
  try {
    const res = await axios({
      method,
      url: `${WG_URL}${path}`,
      data,
      headers: { Cookie: wgCookie }
    });
    return res.data;
  } catch (error) {
    if (error.response && error.response.status === 401) {
      await authenticate();
      const res = await axios({
        method,
        url: `${WG_URL}${path}`,
        data,
        headers: { Cookie: wgCookie }
      });
      return res.data;
    }
    throw error;
  }
};

// Read current server settings from docker-compose.yml
const readComposeSettings = () => {
  const content = fs.readFileSync(COMPOSE_PATH, 'utf8');
  const wgPortMatch = content.match(/WG_PORT=(\d+)/);
  const wgHostMatch = content.match(/WG_HOST=([\d.]+)/);
  const panelPortMatch = content.match(/PORT=(\d+)/);
  return {
    wgPort: wgPortMatch ? wgPortMatch[1] : '51820',
    wgHost: wgHostMatch ? wgHostMatch[1] : (process.env.WG_HOST || ''),
    panelPort: panelPortMatch ? panelPortMatch[1] : '51821'
  };
};

exports.getServerSettings = async (req, res) => {
  try {
    const settings = readComposeSettings();
    res.json(settings);
  } catch (err) {
    res.status(500).json({ message: "Erro ao ler configurações" });
  }
};

exports.updateServerSettings = async (req, res) => {
  try {
    const { wgPort, wgHost } = req.body;
    // Valores entram no docker-compose.yml: formato estrito (sem quebra de linha / YAML injetado).
    if (wgPort !== undefined && wgPort !== '' && !(/^\d{1,5}$/.test(String(wgPort)) && Number(wgPort) >= 1 && Number(wgPort) <= 65535)) {
      return res.status(400).json({ message: "Porta inválida" });
    }
    if (wgHost !== undefined && wgHost !== '' && !require('net').isIPv4(String(wgHost))) {
      return res.status(400).json({ message: "Host inválido (use o IPv4 público do servidor)" });
    }
    let content = fs.readFileSync(COMPOSE_PATH, 'utf8');

    if (wgPort) {
      content = content.replace(/WG_PORT=\d+/, () => `WG_PORT=${String(wgPort)}`);
    }
    if (wgHost) {
      content = content.replace(/WG_HOST=[\d.]+/, () => `WG_HOST=${String(wgHost)}`);
    }

    fs.writeFileSync(COMPOSE_PATH, content, 'utf8');

    // Restart Docker container with new settings
    const composeDir = path.dirname(COMPOSE_PATH);
    execSync('docker compose down && docker compose up -d', { cwd: composeDir, timeout: 30000 });

    // Wait for wg-easy to be ready
    await new Promise(resolve => setTimeout(resolve, 3000));
    wgCookie = null; // Reset session

    const settings = readComposeSettings();
    res.json({ success: true, settings });
  } catch (err) {
    console.error("Erro ao atualizar configurações:", err.message);
    res.status(500).json({ message: "Erro ao atualizar configurações" });
  }
};

// Peers do wg-easy que pertencem a esta empresa (mapeados em empresa_vpn_peers).
const filtrarPeersDaEmpresa = async (allClients, empresaId) => {
  // `tipo` (migration 078): sem a coluna todo peer e' mikrotik, como antes.
  const comTipo = await temColuna("empresa_vpn_peers", "tipo");
  const [peerRows] = await db.execute(
    `SELECT wg_client_id, nome${comTipo ? ", tipo" : ""} FROM empresa_vpn_peers WHERE empresa_id = ?`,
    [empresaId]
  );
  // O wg-easy guarda um nome tecnico unico (emp<id>-<hex>-<nome>); a empresa ve o nome que digitou.
  const nomes = new Map(peerRows.map(r => [r.wg_client_id, r.nome]));
  const tipos = new Map(peerRows.map(r => [r.wg_client_id, TIPOS_GATEWAY.includes(r.tipo) ? r.tipo : "mikrotik"]));
  return allClients
    .filter(c => nomes.has(c.id))
    .map(c => ({ ...c, wg_name: c.name, name: nomes.get(c.id) || c.name, tipo: tipos.get(c.id) || "mikrotik" }));
};

// Lista os peers da empresa consultando o wg-easy. Lança erro se o wg-easy estiver fora do ar.
exports.listarPeersDaEmpresa = async (empresaId) => {
  const allClients = await makeRequest('GET', '/api/wireguard/client');
  return filtrarPeersDaEmpresa(allClients, empresaId);
};

exports.getVpnStatus = async (req, res) => {
  try {
    const allClients = await makeRequest('GET', '/api/wireguard/client');
    const settings = readComposeSettings();
    let serverPublicKey = "Carregando (adicione um peer para ver)";
    let serverAddress = "10.8.0.1";
    let endpoint = `${settings.wgHost}:${settings.wgPort}`;

    // Filter clients to only show those mapped to this empresa
    const clients = await filtrarPeersDaEmpresa(allClients, req.empresa_id);

    if (allClients.length > 0) {
      const conf = await makeRequest('GET', `/api/wireguard/client/${allClients[0].id}/configuration`);
      const pkMatch = conf.match(/PublicKey\s*=\s*(.*)/);
      if (pkMatch) serverPublicKey = pkMatch[1];
      const epMatch = conf.match(/Endpoint\s*=\s*(.*)/);
      if (epMatch) endpoint = epMatch[1];
    }

    res.json({
       clients,
       server: {
         publicKey: serverPublicKey,
         address: serverAddress,
         endpoint: endpoint,
         subNet: `${subredeVpn().base}/${subredeVpn().prefixo}`
       }
    });

  } catch (err) {
    console.error("Erro no getVpnStatus:", err.stack);
    res.status(500).json({ message: "Erro ao comunicar com WG" });
  }
};

/**
 * Limite de peers por empresa = limite efetivo de equipamentos do plano + 2 de folga; plano ilimitado = 50.
 * Cada peer e' um cliente WireGuard real (chave privada, IP da VPN): sem teto uma empresa enche a faixa 10.8.0.0/24.
 * @returns {Promise<null | {status:number, message:string}>} null = pode criar
 */
async function conferirLimitePeers(req, { depois = false } = {}) {
  if (req.user && req.user.role === 'super_admin' && (await ehDonoPlataforma(req.user.id, req.user.role).catch(() => false))) return null;
  let limite = TETO_PEERS_ILIMITADO;
  try {
    const st = await obterStatus(req.empresa_id);
    if (st && st.max_equipamentos != null) limite = Number(st.max_equipamentos) + FOLGA_PEERS;
  } catch (err) {
    if (!tabelaInexistente(err)) {
      console.error('Erro ao ler limite de peers:', err.message);
      return { status: 503, message: 'Não foi possível verificar o limite do plano agora. Tente novamente em instantes.' };
    }
  }
  const [[{ n }]] = await db.execute('SELECT COUNT(*) AS n FROM empresa_vpn_peers WHERE empresa_id = ?', [req.empresa_id]);
  // `depois`: reconferencia apos criar (o peer novo ja esta na contagem), entao so passa se n > limite.
  if (depois ? Number(n) > limite : Number(n) >= limite) {
    return { status: 403, message: `Limite de peers da VPN atingido (${limite}). Remova peers sem uso ou faça upgrade da assinatura.` };
  }
  return null;
}

// Nome do peer vai para o wg0.conf do wg-easy (comentario "# Client: <nome>"): so letras, numeros, espaco,
// ponto, hifen e sublinhado, sem quebra de linha nem colchetes (injecao de [Peer]/chaves no arquivo).
const NOME_PEER_RE = /^[\p{L}\p{N} ._-]{1,60}$/u;
const nomePeerValido = (nome) => typeof nome === "string" && NOME_PEER_RE.test(nome);
const MSG_NOME_PEER = "Nome do peer inválido: use de 1 a 60 caracteres entre letras, números, espaço, ponto, hífen e sublinhado.";

exports.createClient = async (req, res) => {
  // Serializa por empresa: contar + criar no wg-easy + gravar nao pode rodar em paralelo (furava o limite).
  return comTrava(`${req.empresa_id}:peers`, () => criarClienteSerializado(req, res));
};

const criarClienteSerializado = async (req, res) => {
  try {
    const nome = String(req.body && req.body.name != null ? req.body.name : "").trim();
    if (typeof (req.body && req.body.name) !== "string" || !nomePeerValido(nome)) {
      return res.status(400).json({ message: MSG_NOME_PEER });
    }
    // Tipo do equipamento (assistente "Adicionar Equipamento" ja o seleciona ao clicar no peer).
    const tipoBruto = req.body && req.body.tipo;
    if (tipoBruto != null && (typeof tipoBruto !== "string" || !TIPOS_GATEWAY.includes(tipoBruto))) {
      return res.status(400).json({ message: "Tipo de equipamento inválido" });
    }
    const tipo = tipoBruto || "mikrotik";
    const bloqueio = await conferirLimitePeers(req);
    if (bloqueio) return res.status(bloqueio.status).json({ message: bloqueio.message });
    const comTipo = await temColuna("empresa_vpn_peers", "tipo");
    if (!comTipo && tipo !== "mikrotik") {
      return res.status(503).json({ message: "Atualização pendente no servidor: rode `node migrations/078_vpn_peers_tipo.js` para escolher o tipo do equipamento." });
    }
    // Nome unico no wg-easy: o peer recem-criado e' localizado por ele, nunca pelo nome
    // digitado (dois tenants com o mesmo nome receberiam o peer - e a chave privada - um do outro).
    const nomeWg = `emp${req.empresa_id}-${crypto.randomBytes(4).toString("hex")}-${nome}`.slice(0, 80);
    const antes = new Set(((await makeRequest('GET', '/api/wireguard/client')) || []).map((c) => c.id));
    const client = await makeRequest('POST', '/api/wireguard/client', { name: nomeWg });

    const clients = await makeRequest('GET', '/api/wireguard/client');
    const novo = (clients || []).find((c) => c.name === nomeWg && !antes.has(c.id));
    if (!novo) {
      throw new Error("peer criado mas nao localizado no wg-easy");
    }
    if (comTipo) {
      await db.execute(
        "INSERT INTO empresa_vpn_peers (empresa_id, wg_client_id, nome, tipo) VALUES (?, ?, ?, ?)",
        [req.empresa_id, novo.id, nome, tipo]
      );
    } else {
      await db.execute(
        "INSERT INTO empresa_vpn_peers (empresa_id, wg_client_id, nome) VALUES (?, ?, ?)",
        [req.empresa_id, novo.id, nome]
      );
    }

    // Reconferencia depois de criar (a trava acima vale so neste processo; varios processos PM2 podem ter
    // passado juntos pela 1a checagem): se estourou o limite, desfaz o peer recem-criado.
    const excedeu = await conferirLimitePeers(req, { depois: true });
    if (excedeu) {
      try { await makeRequest('DELETE', `/api/wireguard/client/${novo.id}`); } catch (e) { console.error("Erro ao desfazer peer excedente:", e.message); }
      await db.execute("DELETE FROM empresa_vpn_peers WHERE wg_client_id = ? AND empresa_id = ?", [novo.id, req.empresa_id]);
      return res.status(excedeu.status).json({ message: excedeu.message });
    }

    // O front usa o id para pedir o script (o nome tecnico nao e o digitado).
    res.json({ ...(client && typeof client === "object" ? client : {}), id: novo.id, name: nome, tipo });
  } catch (err) {
    console.error("Erro ao criar peer:", err.message);
    res.status(500).json({ message: "Erro ao criar peer" });
  }
};

// Renomeia a identificacao do peer. O nome mostrado vem de empresa_vpn_peers.nome (o nome
// tecnico do wg-easy nunca aparece), entao e' so um UPDATE local escopado pela empresa.
exports.renameClient = async (req, res) => {
  try {
    const { id } = req.params;
    const bruto = req.body && req.body.name;
    const nome = typeof bruto === "string" ? bruto.trim() : "";
    if (!nomePeerValido(nome)) {
      return res.status(400).json({ message: MSG_NOME_PEER });
    }
    const tipoBruto = req.body && req.body.tipo;
    if (tipoBruto != null && (typeof tipoBruto !== "string" || !TIPOS_GATEWAY.includes(tipoBruto))) {
      return res.status(400).json({ message: "Tipo de equipamento inválido" });
    }
    const [[peer]] = await db.execute(
      "SELECT id FROM empresa_vpn_peers WHERE wg_client_id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );
    if (!peer) {
      return res.status(403).json({ message: "Peer não pertence a esta empresa" });
    }
    const [[repetido]] = await db.execute(
      "SELECT id FROM empresa_vpn_peers WHERE empresa_id = ? AND wg_client_id <> ? AND LOWER(nome) = LOWER(?) LIMIT 1",
      [req.empresa_id, id, nome]
    );
    if (repetido) {
      return res.status(409).json({ message: "Já existe um peer com esse nome" });
    }
    if (tipoBruto != null && (await temColuna("empresa_vpn_peers", "tipo"))) {
      await db.execute(
        "UPDATE empresa_vpn_peers SET nome = ?, tipo = ? WHERE wg_client_id = ? AND empresa_id = ?",
        [nome, tipoBruto, id, req.empresa_id]
      );
    } else {
      await db.execute(
        "UPDATE empresa_vpn_peers SET nome = ? WHERE wg_client_id = ? AND empresa_id = ?",
        [nome, id, req.empresa_id]
      );
    }
    res.json({ success: true, name: nome });
  } catch (err) {
    console.error("Erro ao renomear peer:", err.message);
    res.status(500).json({ message: "Erro ao renomear peer" });
  }
};

exports.deleteClient = async (req, res) => {
  try {
    const { id } = req.params;

    // Verify ownership before deleting
    const [[peer]] = await db.execute(
      "SELECT id FROM empresa_vpn_peers WHERE wg_client_id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );
    if (!peer) {
      return res.status(403).json({ message: "Peer não pertence a esta empresa" });
    }

    await makeRequest('DELETE', `/api/wireguard/client/${id}`);
    await db.execute(
      "DELETE FROM empresa_vpn_peers WHERE wg_client_id = ? AND empresa_id = ?",
      [id, req.empresa_id]
    );
    res.json({ success: true });
  } catch (err) {
    console.error("Erro ao deletar peer:", err.message);
    res.status(500).json({ message: "Erro ao deletar peer" });
  }
};

exports.getClientConfig = async (req, res) => {
  try {
    const { id } = req.params;

    // O retorno inclui a chave privada e a preshared do peer: so a empresa dona
    // do peer pode le-las (mesma regra do deleteClient).
    const comTipo = await temColuna("empresa_vpn_peers", "tipo");
    const [[peer]] = await db.execute(
      `SELECT nome${comTipo ? ", tipo" : ""} FROM empresa_vpn_peers WHERE wg_client_id = ? AND empresa_id = ?`,
      [id, req.empresa_id]
    );
    if (!peer) {
      return res.status(403).json({ message: "Peer não pertence a esta empresa" });
    }
    const tipo = TIPOS_GATEWAY.includes(peer.tipo) ? peer.tipo : "mikrotik";

    // Fora o MikroTik nao ha script de instalacao: so a configuracao WireGuard padrao (.conf).
    if (tipo !== "mikrotik") {
      const confOutro = await makeRequest('GET', `/api/wireguard/client/${id}/configuration`);
      return res.json({ conf: confOutro, tipo, routerOsScript: null });
    }

    // Nome do roteador = nome do peer (so letras, numeros, ponto, hifen e underline).
    const nomeRoteador = String(peer.nome || "").replace(/[^A-Za-z0-9._-]/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);

    const settings = readComposeSettings();
    const conf = await makeRequest('GET', `/api/wireguard/client/${id}/configuration`);
    
    const privKey = conf.match(/PrivateKey\s*=\s*(.*)/)[1].trim();
    const addressMatch = conf.match(/Address\s*=\s*(.*)/);
    const address = addressMatch ? addressMatch[1].trim() : "10.8.0.2/24";
    const pubKey = conf.match(/PublicKey\s*=\s*(.*)/)[1].trim();
    const pskMatch = conf.match(/PresharedKey\s*=\s*(.*)/);
    const presharedKey = pskMatch ? pskMatch[1].trim() : null;

    const pskLine = presharedKey ? ` preshared-key="${presharedKey}"` : '';

    // Script pensado para roteador RESETADO sem configuracao padrao
    // ("No Default Configuration"): nao ha bridge, DHCP client, DNS, NAT nem firewall.
    // Deixa o equipamento com internet, VPN, API e Wi-Fi prontos, esperando so o
    // wizard de Hotspot do painel. Cada linha e independente e idempotente (checa
    // antes de criar), entao tambem pode ser colado de novo sem erro.
    const WAN = "ether1";
    // Nome da rede Wi-Fi = nome do peer (padrao "Hotspot-WiFi" se vazio)
    const SSID = ssidDoPeer(peer.nome);
    const VPN_SERVER = "10.8.0.1";

    // Cria so se nao existir nenhum item com esse comment.
    const unicoPorComment = (menu, comment, cmdAdd) =>
      `:if ([:len [${menu} find comment="${comment}"]]=0) do={ ${cmdAdd} comment="${comment}" }`;

    // Regra accept no INICIO da chain input, so para o servidor da VPN.
    // Se a chain estiver vazia, place-before=0 falha e cai no add simples.
    const regraVpn = (comment, protocolo, portas) => {
      const base = `/ip firewall filter add chain=input action=accept protocol=${protocolo} src-address=${VPN_SERVER} dst-port=${portas} comment="${comment}"`;
      return `:if ([:len [/ip firewall filter find comment="${comment}"]]=0) do={ :do { ${base} place-before=0 } on-error={ ${base} } }`;
    };

    // Regras base da chain input, adicionadas no FIM (a ordem de criacao e a ordem final).
    const regraInput = (comment, extra) =>
      unicoPorComment("/ip firewall filter", comment, `/ip firewall filter add chain=input ${extra}`);

    const routerOsScript = [
      ...(nomeRoteador ? [`# --- Nome do roteador ---`, `/system identity set name="${nomeRoteador}"`] : []),
      `# --- VPN WireGuard ---`,
      `:if ([:len [/interface wireguard find name=wg-hotspot]]=0) do={ /interface wireguard add listen-port=13231 mtu=1420 name=wg-hotspot private-key="${privKey}" }`,
      `:if ([:len [/interface wireguard peers find interface=wg-hotspot public-key="${pubKey}"]]=0) do={ /interface wireguard peers add allowed-address=10.8.0.0/24 endpoint-address=${settings.wgHost} endpoint-port=${settings.wgPort} interface=wg-hotspot public-key="${pubKey}"${pskLine} persistent-keepalive=25s }`,
      `:if ([:len [/ip address find address="${address}" interface=wg-hotspot]]=0) do={ /ip address add address=${address} interface=wg-hotspot }`,

      `# --- Internet (${WAN}), DNS e hora ---`,
      `:if ([:len [/ip dhcp-client find interface=${WAN}]]=0) do={ /ip dhcp-client add interface=${WAN} disabled=no use-peer-dns=yes add-default-route=yes comment="WAN" }`,
      `/ip dns set servers=8.8.8.8,1.1.1.1 allow-remote-requests=yes`,
      `/system clock set time-zone-name=America/Sao_Paulo`,
      `/system ntp client set enabled=yes`,
      `:if ([:len [/system ntp client servers find address="a.ntp.br"]]=0) do={ /system ntp client servers add address=a.ntp.br }`,
      `:if ([:len [/system ntp client servers find address="b.ntp.br"]]=0) do={ /system ntp client servers add address=b.ntp.br }`,

      `# --- NAT da saida de internet ---`,
      unicoPorComment("/ip firewall nat", "Masquerade WAN", `/ip firewall nat add chain=srcnat out-interface=${WAN} action=masquerade`),

      `# --- Firewall: protege o roteador pela WAN e libera so o servidor na VPN ---`,
      regraInput("Aceita conexoes estabelecidas", "action=accept connection-state=established,related,untracked"),
      regraInput("Descarta conexoes invalidas", "action=drop connection-state=invalid"),
      regraInput("Aceita ICMP", "action=accept protocol=icmp"),
      regraVpn("API do painel via VPN", "tcp", "8728"),
      regraVpn("CoA RADIUS via VPN", "udp", "3799"),
      regraVpn("Winbox/SSH via VPN", "tcp", "8291,22"),
      // Os outros enderecos da VPN sao roteadores de OUTRAS empresas: so o servidor fala com este roteador.
      regraInput("Bloqueia outros peers da VPN", `action=drop in-interface=wg-hotspot src-address=!${VPN_SERVER}`),
      unicoPorComment("/ip firewall filter", "Bloqueia outros peers da VPN (forward)", `/ip firewall filter add chain=forward action=drop in-interface=wg-hotspot src-address=!${VPN_SERVER}`),
      regraInput("Bloqueia entrada pela WAN", `action=drop in-interface=${WAN}`),

      `# --- Servicos: API so pela VPN; fecha os inseguros ---`,
      `:do { /ip service set api disabled=no available-from=${VPN_SERVER}/32 } on-error={ /ip service set api disabled=no address=${VPN_SERVER}/32 }`,
      `/ip service set telnet disabled=yes`,
      `/ip service set ftp disabled=yes`,
      `/ip service set www disabled=yes`,

      `# --- Wi-Fi aberto, com clientes isolados entre si (o portal cativo controla o acesso) ---`,
      ...linhasWifi(SSID),

      // O script NAO mexe em usuario nem senha do roteador: vale a senha que ele ja tem (cadastre-a no equipamento).
      `# AVISO: se a conta admin do roteador estiver SEM senha, defina uma senha agora (Winbox > System > Users).`,
      `# --- Falta so: o wizard de Hotspot no painel ---`,
    ].join("\n");

    res.json({ conf, tipo, routerOsScript });
  } catch (err) {
    res.status(500).json({ message: "Erro ao obter config" });
  }
};

