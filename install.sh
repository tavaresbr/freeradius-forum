#!/bin/bash

# Parar na primeira falha critica
set -euo pipefail

# Versao major do Node.js instalada pelo NodeSource (22 = LTS em suporte)
NODE_MAJOR=22

# Evitar dialogos interativos do apt (kernel upgrade, etc)
export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

# Funcao para exibir erros
error_exit() {
  echo ""
  echo "ERRO: $1"
  echo "Instalacao interrompida na etapa: $2"
  echo "Corrija o problema e execute o script novamente."
  exit 1
}

# Funcao para verificar se comando anterior teve sucesso
check_step() {
  if [ $? -ne 0 ]; then
    error_exit "$1" "$2"
  fi
}

# Verificar privilegios de root
if [ "$EUID" -ne 0 ]; then
  echo "Este script deve ser executado como root (sudo)."
  exit 1
fi

echo "=========================================================="
echo "    INSTALADOR GLOBAL - HOTSPOT, RADIUS & EVOLUTION       "
echo "=========================================================="
echo ""

# ============================================================
# 1. MODO DE INSTALACAO
# ============================================================
echo "Selecione o modo de instalacao:"
echo ""
echo "  1) VPS com IP publico (direto na internet)"
echo "     - Nginx + Certbot para SSL"
echo "     - WireGuard com IP publico do servidor"
echo "     - Firewall UFW configurado"
echo ""
echo "  2) Servidor com IP privado (atras de Traefik/proxy reverso)"
echo "     - Nginx escuta em porta interna"
echo "     - SSL gerenciado pelo Traefik externo"
echo "     - WireGuard precisa de IP publico do host/roteador"
echo "     - Sem UFW (rede interna)"
echo ""
read -p "Escolha [1/2]: " INSTALL_MODE
if [[ "$INSTALL_MODE" != "1" && "$INSTALL_MODE" != "2" ]]; then
  echo "Erro: Escolha 1 ou 2."
  exit 1
fi

# ============================================================
# 2. PERGUNTAS INTERATIVAS
# ============================================================
read -p "Dominio do Painel/Hotspot (ex: painel.empresa.com.br): " DOMAIN_HOTSPOT
if [ -z "$DOMAIN_HOTSPOT" ]; then
  echo "Erro: Dominio do Hotspot e obrigatorio."
  exit 1
fi

read -p "Dominio da Evolution API (ex: mkt.empresa.com.br): " DOMAIN_EVOLUTION
if [ -z "$DOMAIN_EVOLUTION" ]; then
  echo "Erro: Dominio da Evolution API e obrigatorio."
  exit 1
fi

read -p "Email para registro (usado no Certbot se VPS): " SSL_EMAIL
if [ -z "$SSL_EMAIL" ]; then
  echo "Erro: Email e obrigatorio."
  exit 1
fi

# --- IP publico ---
if [ "$INSTALL_MODE" = "1" ]; then
  DETECTED_IP=$(curl -s -4 --connect-timeout 5 ifconfig.me 2>/dev/null || curl -s -4 --connect-timeout 5 icanhazip.com 2>/dev/null || echo "")
  if [ -n "$DETECTED_IP" ]; then
    read -p "IP publico da VPS (detectado: ${DETECTED_IP}): " PUBLIC_IP
    PUBLIC_IP=${PUBLIC_IP:-$DETECTED_IP}
  else
    read -p "IP publico da VPS: " PUBLIC_IP
  fi
else
  echo ""
  echo "O servidor esta atras de proxy. O WireGuard precisa do IP publico"
  echo "do host onde o Traefik roda (ou do roteador com port-forward)."
  read -p "IP publico do host/roteador externo: " PUBLIC_IP
fi
if [ -z "$PUBLIC_IP" ]; then
  echo "Erro: IP publico e obrigatorio (necessario para WireGuard)."
  exit 1
fi

# --- Perguntas por modo ---
if [ "$INSTALL_MODE" = "1" ]; then
  read -p "Gerar certificado SSL com Certbot? (s/n) [s]: " INSTALL_SSL
  INSTALL_SSL=${INSTALL_SSL:-s}
  NGINX_LISTEN_PORT="80"
  NGINX_EVO_PORT="80"
else
  INSTALL_SSL="n"
  read -p "Porta interna do Nginx para Hotspot [8080]: " NGINX_LISTEN_PORT
  NGINX_LISTEN_PORT=${NGINX_LISTEN_PORT:-8080}
  read -p "Porta interna do Nginx para Evolution [8090]: " NGINX_EVO_PORT
  NGINX_EVO_PORT=${NGINX_EVO_PORT:-8090}
  echo ""
  echo "Configure o Traefik para encaminhar:"
  echo "  ${DOMAIN_HOTSPOT}    -> este servidor:${NGINX_LISTEN_PORT}"
  echo "  ${DOMAIN_EVOLUTION}  -> este servidor:${NGINX_EVO_PORT}"
  echo ""
fi

read -p "Porta do backend Node.js [3001]: " BACKEND_PORT
BACKEND_PORT=${BACKEND_PORT:-3001}

read -p "Porta do painel WireGuard [51821]: " WG_PANEL_PORT
WG_PANEL_PORT=${WG_PANEL_PORT:-51821}

read -p "Porta VPN WireGuard [51820]: " WG_VPN_PORT
WG_VPN_PORT=${WG_VPN_PORT:-51820}

# Detectar porta SSH (essencial pra nao perder conexao quando UFW ligar)
SSH_PORT_DETECTED=""
# 1) tenta pela conexao SSH atual (mais confiavel)
if [ -n "${SSH_CONNECTION:-}" ]; then
  SSH_PORT_DETECTED=$(echo "$SSH_CONNECTION" | awk '{print $4}' || true)
fi
# 2) fallback: le do sshd_config (|| true pq sshd_config padrao vem com "#Port 22" comentado,
#    grep vazio + pipefail + set -e mata o script silenciosamente)
if [ -z "$SSH_PORT_DETECTED" ] && [ -f /etc/ssh/sshd_config ]; then
  SSH_PORT_DETECTED=$(grep -E "^[[:space:]]*Port[[:space:]]+[0-9]+" /etc/ssh/sshd_config 2>/dev/null | awk '{print $2}' | head -1 || true)
fi
# 3) fallback final: porta padrao
SSH_PORT_DETECTED=${SSH_PORT_DETECTED:-22}

echo ""
echo "ATENCAO: O firewall UFW sera habilitado. Se a porta SSH estiver errada, voce PERDE a conexao."
read -p "Porta SSH para liberar no firewall [${SSH_PORT_DETECTED}]: " SSH_PORT
SSH_PORT=${SSH_PORT:-$SSH_PORT_DETECTED}

# ============================================================
# 3. GERAR SENHAS ALEATORIAS
# ============================================================
echo ""
echo "Gerando credenciais seguras..."

generate_password() {
  # pede o dobro de bytes (depois de tirar / + = e quebras de linha sobra bem mais que $1 caracteres)
  openssl rand -base64 $(( $1 * 2 )) | tr -d '/+=\n' | head -c "$1"
}

MYSQL_PASS=$(generate_password 24)
JWT_SECRET=$(generate_password 48)
EVO_API_KEY=$(generate_password 32)
WG_PASS=$(generate_password 16)
ADMIN_PASS=$(generate_password 14)
POSTGRES_PASS=$(generate_password 24)
MYSQL_ROOT_PASS=$(generate_password 24)

# Reinstalacao: reaproveita os segredos de uma instalacao anterior. Senha nova nao bateria com o
# MySQL/Evolution que ja existem (CREATE USER IF NOT EXISTS nao troca senha) e invalidaria os tokens.
INSTALL_DIR="/var/www/hotspot"
OLD_ENV="${INSTALL_DIR}/backend/.env"
OLD_CRED="/root/hotspot-credenciais.txt"
REINSTALACAO=0
ADMIN_PASS_ANTIGA=""
# FONTE_ANTIGA = pasta que guarda a instalacao anterior de verdade (segredos, uploads, .wg-easy).
# Normalmente e' o proprio INSTALL_DIR. Se uma execucao anterior abortou depois de mover o codigo
# antigo, INSTALL_DIR ficou incompleto (sem backend/.env): a fonte passa a ser o ${INSTALL_DIR}.bak-*
# mais recente que tenha backend/.env.
FONTE_ANTIGA=""
if [ -f "${INSTALL_DIR}/backend/.env" ]; then
  FONTE_ANTIGA="$INSTALL_DIR"
else
  for d in $(ls -1d "${INSTALL_DIR}".bak-* 2>/dev/null | sort); do
    [ -f "${d}/backend/.env" ] && FONTE_ANTIGA="$d"
  done
  [ -n "$FONTE_ANTIGA" ] && OLD_ENV="${FONTE_ANTIGA}/backend/.env"
fi
valor_env() { grep -E "^$1=" "$OLD_ENV" 2>/dev/null | head -n1 | cut -d= -f2- || true; }
if [ -d "$INSTALL_DIR" ] || [ -n "$FONTE_ANTIGA" ]; then
  REINSTALACAO=1
  if [ -f "$OLD_ENV" ]; then
    v=$(valor_env DB_PASSWORD);        [ -n "$v" ] && MYSQL_PASS="$v"
    v=$(valor_env JWT_SECRET);         [ -n "$v" ] && [ "${#v}" -ge 32 ] && JWT_SECRET="$v"
    v=$(valor_env EVOLUTION_API_KEY);  [ -n "$v" ] && EVO_API_KEY="$v"
    v=$(valor_env WG_PASS);            [ -n "$v" ] && WG_PASS="$v"
  fi
  if [ -f "$OLD_CRED" ]; then
    v=$(awk '/Usuario: root/{getline; print $2; exit}' "$OLD_CRED" 2>/dev/null || true); [ -n "$v" ] && MYSQL_ROOT_PASS="$v"
    v=$(awk '/POSTGRESQL/{f=1} f&&/Senha:/{print $2; exit}' "$OLD_CRED" 2>/dev/null || true); [ -n "$v" ] && POSTGRES_PASS="$v"
    ADMIN_PASS_ANTIGA=$(awk '/LOGIN ADMIN/{f=1} f&&/Senha:/{print $2; exit}' "$OLD_CRED" 2>/dev/null || true)
  fi
  echo "  Instalacao anterior encontrada em ${FONTE_ANTIGA:-$INSTALL_DIR}: senhas e segredos existentes serao REAPROVEITADOS."
fi

# Arquivos de opcoes do MySQL (0600): a senha nunca vai na linha de comando (aparece em ps).
umask 077
MYSQL_TMP=$(mktemp -d)
trap 'rm -rf "$MYSQL_TMP"' EXIT
MYSQL_ROOT_CNF="${MYSQL_TMP}/root.cnf"
MYSQL_APP_CNF="${MYSQL_TMP}/app.cnf"
printf '[client]\nuser=root\npassword="%s"\n' "$MYSQL_ROOT_PASS" > "$MYSQL_ROOT_CNF"
printf '[client]\nuser=hotspotuser\npassword="%s"\n' "$MYSQL_PASS" > "$MYSQL_APP_CNF"
chmod 600 "$MYSQL_ROOT_CNF" "$MYSQL_APP_CNF"
umask 022

echo ""
echo "============================================================"
echo "  CREDENCIAIS GERADAS (SALVE EM LOCAL SEGURO!)              "
echo "============================================================"
echo "  Modo:               $([ "$INSTALL_MODE" = "1" ] && echo "VPS IP publico" || echo "Atras de Traefik")"
echo "  MySQL Password:     ${MYSQL_PASS}"
echo "  JWT Secret:         ${JWT_SECRET}"
echo "  Evolution API Key:  ${EVO_API_KEY}"
echo "  WireGuard Password: ${WG_PASS}"
echo "  PostgreSQL Password:${POSTGRES_PASS}"
echo "  Dominio Hotspot:    ${DOMAIN_HOTSPOT}"
echo "  Dominio Evolution:  ${DOMAIN_EVOLUTION}"
echo "  IP Publico:         ${PUBLIC_IP}"
echo "============================================================"
echo ""
read -p "Pressione ENTER para continuar ou Ctrl+C para cancelar..."

# Desabilitar set -e temporariamente para etapas que podem falhar parcialmente
set +e

# ============================================================
# 4. ATUALIZACOES E DEPENDENCIAS
# ============================================================
echo ""
echo "==> [1/16] Instalando pacotes do sistema..."
apt update -y
apt upgrade -y

# Pacotes base
apt install -y curl wget unzip git software-properties-common \
  nginx mysql-server \
  freeradius freeradius-mysql freeradius-utils \
  wireguard-tools python3-bcrypt

if [ "$INSTALL_MODE" = "1" ]; then
  apt install -y certbot python3-certbot-nginx
fi

# ============================================================
# 5. INSTALAR NODE.JS 22 LTS
# ============================================================
echo ""
echo "==> [2/16] Instalando Node.js..."
if ! command -v node &>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_${NODE_MAJOR}.x | bash -
  apt install -y nodejs
fi
if ! command -v node &>/dev/null; then
  error_exit "Node.js nao foi instalado corretamente" "Node.js"
fi
echo "  Node.js $(node -v) instalado"

npm install -g pm2
echo "  PM2 instalado"

# ============================================================
# 6. INSTALAR DOCKER
# ============================================================
echo ""
echo "==> [3/16] Instalando Docker..."
if ! command -v docker &>/dev/null; then
  echo "  Docker nao encontrado, instalando..."
  # Metodo 1: via apt (mais confiavel no Ubuntu 24.04)
  apt install -y docker.io docker-compose-plugin 2>/dev/null

  # Se nao instalou via apt, tentar script oficial
  if ! command -v docker &>/dev/null; then
    echo "  apt falhou, tentando script oficial..."
    curl -fsSL https://get.docker.com -o /tmp/get-docker.sh
    sh /tmp/get-docker.sh || true
    rm -f /tmp/get-docker.sh
  fi
fi

# Verificar se Docker esta disponivel
if ! command -v docker &>/dev/null; then
  echo ""
  echo "  AVISO: Docker NAO foi instalado!"
  echo "  WireGuard e Evolution API NAO vao funcionar."
  echo "  Instale manualmente depois: apt install docker.io docker-compose-plugin"
  echo ""
  DOCKER_OK=false
else
  # Garantir que Docker esta rodando
  systemctl enable docker 2>/dev/null
  systemctl start docker 2>/dev/null
  echo "  Docker $(docker --version | awk '{print $3}') instalado"

  # Verificar se docker compose (plugin) funciona
  if docker compose version &>/dev/null; then
    echo "  Docker Compose plugin OK"
    DOCKER_OK=true
  elif command -v docker-compose &>/dev/null; then
    echo "  docker-compose standalone encontrado"
    DOCKER_OK=true
    # Criar alias para compatibilidade
    alias docker\ compose='docker-compose'
  else
    echo "  Instalando docker-compose-plugin..."
    apt install -y docker-compose-plugin 2>/dev/null || true
    if docker compose version &>/dev/null; then
      echo "  Docker Compose plugin instalado"
      DOCKER_OK=true
    else
      echo "  AVISO: Docker Compose nao disponivel!"
      DOCKER_OK=false
    fi
  fi
fi

# ============================================================
# 7. EXTRACAO DOS ARQUIVOS
# ============================================================
echo ""
echo "==> [4/16] Extraindo arquivos..."
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

if [[ ! -f freeradius.zip || ! -f hotspot.zip ]]; then
  error_exit "freeradius.zip ou hotspot.zip nao encontrados em ${SCRIPT_DIR}" "Extracao"
fi

unzip -o freeradius.zip -d freeradius_conf
unzip -o hotspot.zip -d hotspot_temp
echo "  Arquivos extraidos"

# ============================================================
# 8. FREERADIUS
# ============================================================
echo ""
echo "==> [5/16] Configurando FreeRADIUS..."
if [ -d "freeradius_conf/freeradius/3.0" ]; then
  cp -r freeradius_conf/freeradius/3.0/* /etc/freeradius/3.0/
fi
ln -sf /etc/freeradius/3.0/mods-available/sql /etc/freeradius/3.0/mods-enabled/sql

FREERADIUS_SQL="/etc/freeradius/3.0/mods-available/sql"
if [ -f "$FREERADIUS_SQL" ]; then
  sed -i "s|password = \".*\"|password = \"${MYSQL_PASS}\"|" "$FREERADIUS_SQL"
  sed -i "s|login = \".*\"|login = \"hotspotuser\"|" "$FREERADIUS_SQL"
  sed -i "s|radius_db = \".*\"|radius_db = \"hotspot\"|" "$FREERADIUS_SQL"
  echo "  Credenciais SQL atualizadas"
fi

# Habilitar sqlcounter
# So copia se o enabled nao existir ou nao tiver o totalcounter (nao sobrescreve o customizado)
if [ -f "/etc/freeradius/3.0/mods-available/sqlcounter" ]; then
  if [ ! -e "/etc/freeradius/3.0/mods-enabled/sqlcounter" ] || ! grep -q "totalcounter" /etc/freeradius/3.0/mods-enabled/sqlcounter 2>/dev/null; then
    cp -f /etc/freeradius/3.0/mods-available/sqlcounter /etc/freeradius/3.0/mods-enabled/sqlcounter 2>/dev/null
  fi
fi

# Habilitar CoA
if [ -f "/etc/freeradius/3.0/sites-available/coa" ]; then
  ln -sf /etc/freeradius/3.0/sites-available/coa /etc/freeradius/3.0/sites-enabled/coa
fi

# Corrigir permissoes (CRITICO - sem isso FreeRADIUS nao inicia)
chown -R freerad:freerad /etc/freeradius/3.0/
echo "  Permissoes corrigidas"

# Os arquivos extraidos tem a senha do banco: nao deixa copia solta ao lado do instalador
rm -rf "${SCRIPT_DIR}/freeradius_conf"

# Testar config antes de reiniciar
echo "  Testando configuracao..."
if freeradius -XC 2>&1 | tail -1 | grep -q "Configuration appears to be OK"; then
  echo "  Configuracao OK"
else
  echo "  AVISO: Teste de configuracao pode ter problemas"
  echo "  Rode 'freeradius -X' para debug"
fi

# ============================================================
# 9. CODIGO FONTE
# ============================================================
echo ""
echo "==> [6/16] Instalando codigo fonte..."
BACKUP_ANTIGO=""
MOVEU_ANTIGO=0
DUMP_ANTES=""
BANCO_JA_VERIFICADO=0

# Dump do banco ANTES de mexer em qualquer pasta (se o dump falhar nada foi movido). O MySQL ja esta
# instalado (passo 4); se o acesso root ainda nao bate, o passo 7 repete a verificacao como antes.
if [ -n "$FONTE_ANTIGA" ] || [ -d "$INSTALL_DIR" ]; then
  systemctl start mysql 2>/dev/null
  N_PRE=$(mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -sN -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='hotspot'" 2>/dev/null)
  if [[ "$N_PRE" =~ ^[0-9]+$ ]]; then
    BANCO_JA_VERIFICADO=1
    if [ "$N_PRE" -gt 0 ]; then
      DUMP_ANTES="/root/hotspot-db-antes-reinstalacao-$(date +%Y%m%d-%H%M%S).sql.gz"
      echo "  Banco 'hotspot' ja tem ${N_PRE} tabela(s): fazendo dump completo em ${DUMP_ANTES} (antes de mover o codigo)..."
      if ! ( umask 077; set -o pipefail; mysqldump --defaults-extra-file="$MYSQL_ROOT_CNF" --single-transaction --quick --routines --triggers hotspot | gzip > "$DUMP_ANTES" ); then
        rm -f "$DUMP_ANTES"
        error_exit "o dump do banco existente falhou; nada foi movido nem alterado. O codigo antigo continua em ${FONTE_ANTIGA:-$INSTALL_DIR}" "Backup do banco"
      fi
      chmod 600 "$DUMP_ANTES"
    fi
  fi
fi

if [ -n "$FONTE_ANTIGA" ] && [ "$FONTE_ANTIGA" != "$INSTALL_DIR" ]; then
  # Reexecucao apos abort: a instalacao antiga ja esta em ${INSTALL_DIR}.bak-*. NAO cria outro .bak
  # em cima da pasta incompleta; a incompleta e' so afastada (nunca apagada).
  BACKUP_ANTIGO="$FONTE_ANTIGA"
  echo "  Reexecucao: usando ${BACKUP_ANTIGO} como fonte de segredos, uploads, certificados, backups e VPN"
  if [ -d "${BACKUP_ANTIGO}/infra/wireguard/.wg-easy" ] && command -v docker >/dev/null 2>&1; then
    docker stop wg-easy >/dev/null 2>&1 || true
  fi
  if [ -e "$INSTALL_DIR" ]; then
    INCOMPLETO="${INSTALL_DIR}.incompleto-$(date +%Y%m%d-%H%M%S)"
    mv "$INSTALL_DIR" "$INCOMPLETO" \
      || error_exit "nao foi possivel afastar a pasta incompleta ${INSTALL_DIR}" "Instalacao do codigo"
    echo "  Pasta incompleta de uma execucao anterior afastada para ${INCOMPLETO} (pode apagar depois)"
  fi
elif [ -d "$INSTALL_DIR" ]; then
  # NAO apaga: uploads, certificados, tokens, backups e o .env antigo ficam em ${INSTALL_DIR}.bak-<data>
  BACKUP_ANTIGO="${INSTALL_DIR}.bak-$(date +%Y%m%d-%H%M%S)"
  # a VPN para antes: o wg-easy grava em .wg-easy e a copia precisa sair consistente
  if [ -d "${INSTALL_DIR}/infra/wireguard/.wg-easy" ] && command -v docker >/dev/null 2>&1; then
    docker stop wg-easy >/dev/null 2>&1 || true
  fi
  mv "$INSTALL_DIR" "$BACKUP_ANTIGO" \
    || error_exit "nao foi possivel mover ${INSTALL_DIR} para ${BACKUP_ANTIGO}" "Instalacao do codigo"
  MOVEU_ANTIGO=1
  echo "  ATENCAO: ${INSTALL_DIR} ja existia e foi MOVIDO (nao apagado) para:"
  echo "           ${BACKUP_ANTIGO}"
fi
if [ ! -d hotspot_temp/hotspot ] || ! mv hotspot_temp/hotspot "$INSTALL_DIR"; then
  if [ "$MOVEU_ANTIGO" = "1" ] && [ -n "$BACKUP_ANTIGO" ] && [ ! -e "$INSTALL_DIR" ]; then
    mv "$BACKUP_ANTIGO" "$INSTALL_DIR" && echo "  Instalacao anterior restaurada em ${INSTALL_DIR}"
  fi
  error_exit "nao foi possivel instalar o codigo novo em ${INSTALL_DIR} (hotspot_temp/hotspot)" "Instalacao do codigo"
fi
WG_RESTAURADO=0
if [ -n "$BACKUP_ANTIGO" ]; then
  # restaura o que e' dado do cliente (nunca vem no pacote)
  for rel in backend/uploads backend/certificados backend/tokens backups frontend/public/uploads/logos; do
    if [ -d "${BACKUP_ANTIGO}/${rel}" ]; then
      mkdir -p "${INSTALL_DIR}/${rel}"
      cp -a "${BACKUP_ANTIGO}/${rel}/." "${INSTALL_DIR}/${rel}/" \
        && echo "  Restaurado: ${rel}" || echo "  AVISO: falha ao restaurar ${rel} (copie a mao de ${BACKUP_ANTIGO})"
    fi
  done
  chmod 700 "${INSTALL_DIR}/backups" 2>/dev/null || true
  # VPN: peers e chaves do servidor (.wg-easy) e o compose (com o hash da senha do painel)
  if [ -d "${BACKUP_ANTIGO}/infra/wireguard/.wg-easy" ]; then
    mkdir -p "${INSTALL_DIR}/infra/wireguard/.wg-easy"
    if cp -a "${BACKUP_ANTIGO}/infra/wireguard/.wg-easy/." "${INSTALL_DIR}/infra/wireguard/.wg-easy/"; then
      WG_RESTAURADO=1
      echo "  Restaurado: infra/wireguard/.wg-easy (peers e chaves da VPN)"
    else
      echo "  AVISO: falha ao restaurar a VPN (.wg-easy); copie a mao de ${BACKUP_ANTIGO}/infra/wireguard/.wg-easy"
    fi
  fi
  if [ -f "${BACKUP_ANTIGO}/infra/wireguard/docker-compose.yml" ]; then
    cp -a "${BACKUP_ANTIGO}/infra/wireguard/docker-compose.yml" "${INSTALL_DIR}/infra/wireguard/docker-compose.yml.anterior" \
      && echo "  Guardado: infra/wireguard/docker-compose.yml.anterior (hash do painel reaproveitado)"
  fi
fi
echo "  Instalado em /var/www/hotspot"
rm -rf "${SCRIPT_DIR}/hotspot_temp" # restos da extracao (podem ter configuracao com senha)

# ============================================================
# 10. BANCO DE DADOS MYSQL
# ============================================================
echo ""
echo "==> [7/16] Configurando MySQL..."

# Garantir que MySQL esta rodando
systemctl enable mysql 2>/dev/null
systemctl start mysql 2>/dev/null

# Configurar root (MySQL recem instalado pode ter auth via socket)
# (a senha vai por stdin: nunca no argv)
if mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -e "SELECT 1" >/dev/null 2>&1; then
  echo "  Root do MySQL ja usa a senha esperada"
elif echo "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '${MYSQL_ROOT_PASS}';" | mysql -uroot 2>/dev/null; then
  :
else
  # Tentar sem senha (MySQL recem instalado)
  if ! echo "ALTER USER 'root'@'localhost' IDENTIFIED WITH mysql_native_password BY '${MYSQL_ROOT_PASS}';" | mysql 2>/dev/null; then
    echo "  AVISO: Nao foi possivel alterar senha do root MySQL"
    echo "  Tentando autenticacao via socket..."
  fi
fi

# Erros do MySQL ficam visiveis (antes iam para /dev/null e a instalacao seguia com senha divergente)
mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -e "CREATE DATABASE IF NOT EXISTS hotspot CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" \
  || echo "  ERRO: nao foi possivel criar o banco 'hotspot'"
mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -e "CREATE USER IF NOT EXISTS 'hotspotuser'@'localhost' IDENTIFIED BY '${MYSQL_PASS}';" \
  || echo "  ERRO: nao foi possivel criar o usuario hotspotuser"
# CREATE USER IF NOT EXISTS nao troca a senha de um usuario que ja existe: forca a senha desta instalacao
mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -e "ALTER USER 'hotspotuser'@'localhost' IDENTIFIED BY '${MYSQL_PASS}';" \
  || echo "  ERRO: nao foi possivel definir a senha do hotspotuser (o backend nao vai conectar)"
mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -e "GRANT ALL PRIVILEGES ON hotspot.* TO 'hotspotuser'@'localhost'; FLUSH PRIVILEGES;" \
  || echo "  ERRO: nao foi possivel conceder permissoes ao hotspotuser"

# Reinstalacao com banco ja populado: dump completo antes de qualquer coisa e NAO reimporta o schema
# (as migrations idempotentes abaixo atualizam). Instalacao nova segue igual.
BANCO_EXISTENTE=0
N_TABELAS=$(mysql --defaults-extra-file="$MYSQL_ROOT_CNF" -sN -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='hotspot'" 2>/dev/null)
if ! [[ "$N_TABELAS" =~ ^[0-9]+$ ]]; then
  error_exit "nao foi possivel verificar se o banco 'hotspot' ja tem dados (acesso root ao MySQL falhou)" "Banco de dados"
fi
if [ "$N_TABELAS" -gt 0 ]; then
  BANCO_EXISTENTE=1
  if [ -n "$DUMP_ANTES" ] && [ -s "$DUMP_ANTES" ]; then
    echo "  Banco 'hotspot' ja tem ${N_TABELAS} tabela(s); dump feito antes da troca do codigo: ${DUMP_ANTES}"
  else
    DUMP_ANTES="/root/hotspot-db-antes-reinstalacao-$(date +%Y%m%d-%H%M%S).sql.gz"
    echo "  Banco 'hotspot' ja tem ${N_TABELAS} tabela(s): fazendo dump completo em ${DUMP_ANTES}..."
    if ! ( umask 077; set -o pipefail; mysqldump --defaults-extra-file="$MYSQL_ROOT_CNF" --single-transaction --quick --routines --triggers hotspot | gzip > "$DUMP_ANTES" ); then
      rm -f "$DUMP_ANTES"
      error_exit "o dump do banco existente falhou; nada foi alterado no banco. O codigo antigo esta em ${BACKUP_ANTIGO:-${INSTALL_DIR}}" "Backup do banco"
    fi
    chmod 600 "$DUMP_ANTES"
  fi
  echo "  Dump salvo (o schema NAO sera reimportado; as migrations atualizam o banco)"
fi

if [ "$BANCO_EXISTENTE" = "0" ] && [ -f "/var/www/hotspot/backend/jobs/estrutura.sql" ]; then
  echo "  Importando estrutura do banco..."
  mysql --defaults-extra-file="$MYSQL_APP_CNF" hotspot < /var/www/hotspot/backend/jobs/estrutura.sql 2>&1
  if [ $? -eq 0 ]; then
    echo "  Banco importado com sucesso"
  else
    echo "  ERRO ao importar banco! Verifique o log acima."
  fi
fi

# Verificar se seed foi inserido
ADMIN_COUNT=$(mysql --defaults-extra-file="$MYSQL_APP_CNF" hotspot -sN -e "SELECT COUNT(*) FROM admins;" 2>/dev/null || echo "0")
if [ "$ADMIN_COUNT" -gt 0 ]; then
  echo "  Admin seed OK (${ADMIN_COUNT} admin(s))"
else
  echo "  AVISO: Admin nao foi criado. Login pode falhar."
fi

# ============================================================
# 11. BACKEND
# ============================================================
echo ""
echo "==> [8/16] Configurando backend..."
cd /var/www/hotspot/backend || error_exit "diretorio /var/www/hotspot/backend nao existe" "Backend"

# umask 077: o arquivo ja nasce 0600 (sem janela legivel antes do chmod)
umask 077
cat > .env <<EOF
PORT=${BACKEND_PORT}
DB_HOST=127.0.0.1
DB_USER=hotspotuser
DB_PASSWORD=${MYSQL_PASS}
DB_NAME=hotspot
JWT_SECRET=${JWT_SECRET}

# Dominio do sistema (usado nos redirects do hotspot/MikroTik)
SYSTEM_DOMAIN=${DOMAIN_HOTSPOT}

# Email do Let's Encrypt (dominio proprio de empresas, emitido pelo painel via certbot)
SSL_EMAIL=${SSL_EMAIL}

# Evolution API (WhatsApp)
EVOLUTION_API_URL=http://127.0.0.1:8080
EVOLUTION_API_KEY=${EVO_API_KEY}
EVOLUTION_INSTANCE=hotspot

# WireGuard
WG_HOST=${PUBLIC_IP}
WG_PASS=${WG_PASS}
WG_PANEL_PORT=${WG_PANEL_PORT}

# Sistema de Atualizacoes OTA
UPDATE_SERVER_URL=https://glpi.forumtelecom.com.br
EOF
# Se o pacote ja traz a chave publica de assinatura das atualizacoes, exige assinatura valida no apply.
# (Sem chave no pacote nao grava: exigir sem chave bloquearia toda atualizacao.)
if grep -Eq 'UPDATE_PUBLIC_KEY: *"[^"]+"' src/constants/updatePublicKey.js 2>/dev/null; then
  echo "UPDATE_EXIGIR_ASSINATURA=1" >> .env
fi
# Reinstalacao: traz do .env anterior as chaves que o instalador nao gera (ANTHROPIC, ROUTER_ADMIN_*, ...)
if [ -n "${BACKUP_ANTIGO:-}" ] && [ -f "${BACKUP_ANTIGO}/backend/.env" ]; then
  while IFS= read -r linha; do
    chave="${linha%%=*}"
    case "$chave" in ''|\#*|*[!A-Za-z0-9_]*) continue ;; esac
    grep -q "^${chave}=" .env || echo "$linha" >> .env
  done < "${BACKUP_ANTIGO}/backend/.env"
  echo "  Chaves extras do .env anterior preservadas"
fi
chmod 600 .env
umask 022
echo "  .env gerado (permissao 600)"

echo "  Instalando dependencias (npm install)..."
npm install --production 2>&1 | tail -1
echo "  Dependencias instaladas"

echo "  Criando diretorio de backups..."
mkdir -p /var/www/hotspot/backups
chmod 700 /var/www/hotspot/backups

echo "  Criando diretorio de uploads de campanhas..."
mkdir -p /var/www/hotspot/backend/uploads/campanhas

echo "  Rodando migrations incrementais (001..N)..."
MIG_LOG="/var/log/hotspot-migrations-$(date +%Y%m%d-%H%M%S).log"
( umask 077; : > "$MIG_LOG" )
chmod 600 "$MIG_LOG" 2>/dev/null || true
MIG_FALHAS=""
for migration in $(ls migrations/[0-9][0-9][0-9]_*.js 2>/dev/null | sort); do
  nome=$(basename "$migration")
  echo "    -> $nome"
  echo "=== $nome ===" >> "$MIG_LOG"
  node "$migration" >> "$MIG_LOG" 2>&1
  mig_rc=$?
  if [ "$mig_rc" -ne 0 ]; then
    MIG_FALHAS="${MIG_FALHAS} ${nome}"
    echo "       saiu com erro (codigo ${mig_rc}), detalhes no log"
  fi
done
if [ -n "$MIG_FALHAS" ]; then
  echo "  AVISO: migrations que sairam com erro:${MIG_FALHAS}"
  echo "         (001 e 007 falham/duplicam por motivo conhecido; confira os demais). Log completo: ${MIG_LOG}"
else
  echo "  Migrations concluidas sem erro (log: ${MIG_LOG})"
fi

# Senha do super admin: aleatoria (o seed traz admin123, publico). Falhou = mantem o seed e avisa.
if [ "$BANCO_EXISTENTE" = "1" ]; then
  # Reinstalacao: o banco e os admins ja existem; a senha atual NAO e' trocada.
  ADMIN_PASS="${ADMIN_PASS_ANTIGA:-(inalterada: a senha do admin existente foi mantida)}"
  echo "  Senha do admin MANTIDA (banco existente; nenhuma senha foi alterada)"
else
echo "  Definindo senha aleatoria do admin..."
ADMIN_HASH=$(ADMIN_PASS="$ADMIN_PASS" node -e 'process.stdout.write(require("bcryptjs").hashSync(process.env.ADMIN_PASS, 10))' 2>/dev/null)
if [ -n "$ADMIN_HASH" ] && echo "UPDATE admins SET password='${ADMIN_HASH}' WHERE email='admin@empresa.com'" | mysql --defaults-extra-file="$MYSQL_APP_CNF" hotspot 2>/dev/null; then
  echo "  Senha do admin definida (consta em /root/hotspot-credenciais.txt)"
else
  ADMIN_PASS="admin123"
  echo "  AVISO: nao foi possivel definir a senha do admin; a senha padrao (admin123) continua ativa. TROQUE no primeiro acesso!"
fi
fi

echo "  Iniciando com PM2..."
pm2 delete hotspot-api 2>/dev/null || true
NODE_ENV=production pm2 start server.js --name hotspot-api --update-env
pm2 save
pm2 startup 2>/dev/null || true
echo "  Backend rodando na porta ${BACKEND_PORT}"

# ============================================================
# 12. FRONTEND
# ============================================================
echo ""
echo "==> [9/16] Buildando frontend..."
cd /var/www/hotspot/frontend || error_exit "diretorio /var/www/hotspot/frontend nao existe" "Frontend"
# Mantem o package-lock.json (build reprodutivel / sem puxar versao nova nao auditada)
rm -rf node_modules dist
if [ -f package-lock.json ]; then npm ci 2>&1 | tail -1; else npm install 2>&1 | tail -1; fi
NODE_OPTIONS=--max-old-space-size=4096 npm run build 2>&1 | tail -3
if [ -d "dist" ]; then
  echo "  Frontend buildado com sucesso"
else
  echo "  ERRO: Build do frontend falhou!"
fi

# ============================================================
# 13. DOCKER - EVOLUTION API
# ============================================================
echo ""
echo "==> [10/16] Configurando Evolution API..."
if [ "$DOCKER_OK" = true ]; then
  mkdir -p /var/www/evolution-api
  cat > /var/www/evolution-api/docker-compose.yaml <<EOF
services:
  evolution-api:
    image: evoapicloud/evolution-api:v2.3.7
    container_name: evolution-api
    restart: always
    ports:
      - "127.0.0.1:8080:8080"
    extra_hosts:
      - "host.docker.internal:host-gateway"
    environment:
      - SERVER_URL=https://${DOMAIN_EVOLUTION}
      - DOCKER_ENV=true
      - DATABASE_PROVIDER=postgresql
      - DATABASE_CONNECTION_URI=postgresql://evolution:${POSTGRES_PASS}@postgres:5432/evolution_db?schema=public
      - CACHE_REDIS_ENABLED=false
      - AUTHENTICATION_API_KEY=${EVO_API_KEY}
    depends_on:
      - postgres
  postgres:
    image: postgres:15-alpine
    container_name: evolution-postgres
    restart: always
    environment:
      - POSTGRES_USER=evolution
      - POSTGRES_PASSWORD=${POSTGRES_PASS}
      - POSTGRES_DB=evolution_db
    volumes:
      - evolution-db-data:/var/lib/postgresql/data
volumes:
  evolution-db-data:
EOF

  cd /var/www/evolution-api
  echo "  Baixando imagens Docker (pode demorar)..."
  PULL_OK=false
  for tentativa in 1 2 3 4 5; do
    echo "  Tentativa $tentativa/5 de download da imagem..."
    if docker compose pull 2>&1 | tail -2; then
      PULL_OK=true
      break
    fi
    echo "  Falhou. Aguardando 10s antes de tentar novamente..."
    sleep 10
  done
  if [ "$PULL_OK" = true ]; then
    docker compose up -d 2>&1
    if [ $? -eq 0 ]; then
      echo "  Evolution API iniciada"
    else
      echo "  ERRO ao iniciar Evolution API (containers falharam)"
    fi
  else
    echo "  ERRO: nao foi possivel baixar a imagem apos 5 tentativas."
    echo "  Verifique a conexao com a internet e rode manualmente:"
    echo "    cd /var/www/evolution-api && docker compose pull && docker compose up -d"
  fi
else
  echo "  PULADO - Docker nao disponivel"
fi

# ============================================================
# 14. DOCKER - WIREGUARD
# ============================================================
echo ""
echo "==> [11/16] Configurando WireGuard..."
WG_COMPOSE="/var/www/hotspot/infra/wireguard/docker-compose.yml"

if [ "$DOCKER_OK" = true ] && [ -d "/var/www/hotspot/infra/wireguard" ]; then

  # Reinstalacao: reaproveita o hash do painel do compose anterior (senha do painel nao muda)
  WG_PASS_HASH=""
  WG_HASH_ANTERIOR=""
  WG_COMPOSE_ANTERIOR="/var/www/hotspot/infra/wireguard/docker-compose.yml.anterior"
  if [ -f "$WG_COMPOSE_ANTERIOR" ]; then
    WG_HASH_ANTERIOR=$(grep -m1 'PASSWORD_HASH=' "$WG_COMPOSE_ANTERIOR" | sed 's/.*PASSWORD_HASH=//' | tr -d ' "\r')
  fi
  if [ -n "$WG_HASH_ANTERIOR" ] && ! echo "$WG_HASH_ANTERIOR" | grep -q placeholder; then
    # ja vem escapado ($$) do compose anterior
    WG_PASS_HASH_ESC="$WG_HASH_ANTERIOR"
    WG_PASS_HASH="reaproveitado"
    echo "  Hash da senha do painel WireGuard reaproveitado"
  else
  # Gerar hash bcrypt para WireGuard
  echo "  Gerando hash da senha..."
  apt install -y python3-bcrypt 2>/dev/null | tail -1
  WG_PASS_HASH=$(WG_PASS="$WG_PASS" python3 -c "import os,bcrypt; print(bcrypt.hashpw(os.environ['WG_PASS'].encode(), bcrypt.gensalt(12)).decode())" 2>/dev/null || echo "")
  fi

  if [ -z "$WG_PASS_HASH" ]; then
    echo "  AVISO: Nao conseguiu gerar hash bcrypt."
    echo "  Apos instalar, gere manualmente:"
    echo "    python3 -c \"import bcrypt; print(bcrypt.hashpw(b'SUA_SENHA', bcrypt.gensalt(12)).decode())\""
    WG_PASS_HASH='$2b$12$placeholder'
  else
    echo "  Hash gerado com sucesso"
  fi

  # Escapar $ -> $$ para docker-compose (o hash reaproveitado ja vem escapado)
  if [ "$WG_PASS_HASH" != "reaproveitado" ]; then
    WG_PASS_HASH_ESC=$(echo "$WG_PASS_HASH" | sed 's/\$/\$\$/g')
  fi

  # Limpar configs do servidor anterior SO em instalacao nova: na reinstalacao os peers e as
  # chaves do servidor (.wg-easy) foram restaurados e apaga-los desconectaria todos os roteadores.
  # Havendo fonte de restauracao (${BACKUP_ANTIGO}/infra/wireguard/.wg-easy) NUNCA apaga: mesmo que a
  # copia tenha falhado, as chaves continuam na fonte e uma nova VPN deixaria os roteadores sem acesso.
  if [ "$WG_RESTAURADO" != "1" ] && { [ -z "$BACKUP_ANTIGO" ] || [ ! -d "${BACKUP_ANTIGO}/infra/wireguard/.wg-easy" ]; }; then
    rm -rf /var/www/hotspot/infra/wireguard/.wg-easy
  fi

  # Escrever docker-compose com placeholder (sem heredoc para evitar problemas de $)
  if [ "$INSTALL_MODE" = "1" ]; then
    cat > "$WG_COMPOSE" <<'WGEOF'
services:
  wg-easy:
    network_mode: "host"
    environment:
      - WG_HOST=__WG_HOST__
      - PASSWORD_HASH=__WG_HASH__
      - PORT=__WG_PANEL_PORT__
      - WEBUI_HOST=127.0.0.1
      - WG_PORT=__WG_VPN_PORT__
    image: ghcr.io/wg-easy/wg-easy:14
    container_name: wg-easy
    restart: unless-stopped
    volumes:
      - ./.wg-easy:/etc/wireguard
    cap_add:
      - NET_ADMIN
      - SYS_MODULE
WGEOF
  else
    cat > "$WG_COMPOSE" <<'WGEOF'
services:
  wg-easy:
    environment:
      - WG_HOST=__WG_HOST__
      - PASSWORD_HASH=__WG_HASH__
      - PORT=__WG_PANEL_PORT__
      - WG_PORT=__WG_VPN_PORT__
    image: ghcr.io/wg-easy/wg-easy:14
    container_name: wg-easy
    restart: unless-stopped
    ports:
      - "__WG_VPN_PORT__:__WG_VPN_PORT__/udp"
      - "127.0.0.1:__WG_PANEL_PORT__:__WG_PANEL_PORT__/tcp"
    volumes:
      - ./.wg-easy:/etc/wireguard
    cap_add:
      - NET_ADMIN
      - SYS_MODULE
    sysctls:
      - net.ipv4.ip_forward=1
      - net.ipv4.conf.all.src_valid_mark=1
WGEOF
  fi

  # Substituir placeholders com valores reais (sed nao tem problema com $$ pois le do arquivo)
  sed -i "s|__WG_HOST__|${PUBLIC_IP}|g" "$WG_COMPOSE"
  sed -i "s|__WG_HASH__|${WG_PASS_HASH_ESC}|g" "$WG_COMPOSE"
  sed -i "s|__WG_PANEL_PORT__|${WG_PANEL_PORT}|g" "$WG_COMPOSE"
  sed -i "s|__WG_VPN_PORT__|${WG_VPN_PORT}|g" "$WG_COMPOSE"

  echo "  Hash no arquivo: $(grep PASSWORD_HASH "$WG_COMPOSE" | sed 's/.*PASSWORD_HASH=//')"

  cd /var/www/hotspot/infra/wireguard || error_exit "diretorio infra/wireguard nao existe" "WireGuard"
  echo "  Baixando imagem WireGuard..."
  docker compose pull 2>&1 | tail -1
  docker compose up -d 2>&1
  if [ $? -eq 0 ]; then
    echo "  WireGuard iniciado"
    sleep 3
    # Testar login
    # senha pela entrada padrao (-d @-): nunca no argv (aparece em ps)
    WG_TEST=$(printf '{"password":"%s"}' "$WG_PASS" | curl -s -X POST "http://localhost:${WG_PANEL_PORT}/api/session" -H "Content-Type: application/json" -d @- 2>/dev/null || echo "")
    if echo "$WG_TEST" | grep -q '"success":true'; then
      echo "  Login WireGuard OK"
    else
      echo "  AVISO: Login WireGuard falhou. Verifique hash manualmente."
    fi
  else
    echo "  ERRO ao iniciar WireGuard"
  fi
else
  if [ "$DOCKER_OK" != true ]; then
    echo "  PULADO - Docker nao disponivel"
  else
    echo "  PULADO - Pasta infra/wireguard nao encontrada"
  fi
fi

# ============================================================
# 15. NGINX
# ============================================================
echo ""
echo "==> [12/16] Configurando Nginx..."

# Cabecalhos de seguranca (snippet incluido nos blocos server e nas locations estaticas, porque
# add_header numa location descarta os herdados). Mesmos valores do helmet do backend (sem duplicar conflito).
mkdir -p /etc/nginx/snippets
cat > /etc/nginx/snippets/hotspot-security.conf <<'SECEOF'
server_tokens off;
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Permissions-Policy "camera=(), microphone=(), geolocation=()" always;
SECEOF

if [ "$INSTALL_MODE" = "1" ]; then
  cat > /etc/nginx/sites-available/hotspot <<EOF
server {
    listen 80 default_server;
    server_name ${DOMAIN_HOTSPOT};

    root /var/www/hotspot/frontend/dist;
    index index.html;
    client_max_body_size 10M;
    include /etc/nginx/snippets/hotspot-security.conf;

    # Assets hasheados do Vite: cache longo e imutavel
    location /assets/ {
        expires 1y;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, immutable, max-age=31536000";
        try_files \$uri =404;
    }

    # index.html nunca cacheado (essencial pro sistema de updates)
    location = /index.html {
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "no-store, no-cache, must-revalidate, max-age=0";
        add_header Pragma "no-cache";
        expires off;
    }

    location / {
        try_files \$uri /index.html;
    }

    location /api/ {
        proxy_pass http://localhost:${BACKEND_PORT}/api/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_cache_bypass \$http_upgrade;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 180s;
        proxy_connect_timeout 30s;
        proxy_send_timeout 180s;
    }

    location /hotspot/ {
        proxy_pass http://localhost:${BACKEND_PORT}/hotspot/;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
    }

    # Uploads de campanhas (pre-portal): servidos pelo backend
    location /uploads/campanhas/ {
        alias /var/www/hotspot/backend/uploads/campanhas/;
        expires 1d;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, max-age=86400";
        try_files \$uri =404;
    }

    location /uploads/ {
        alias /var/www/hotspot/frontend/dist/uploads/;
        expires 30d;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, immutable";
    }
}
EOF

  cat > /etc/nginx/sites-available/evolution-api <<EOF
server {
    listen 80;
    server_name ${DOMAIN_EVOLUTION};

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_cache_bypass \$http_upgrade;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF

else
  cat > /etc/nginx/sites-available/hotspot <<EOF
server {
    listen ${NGINX_LISTEN_PORT};
    server_name ${DOMAIN_HOTSPOT} _;

    root /var/www/hotspot/frontend/dist;
    index index.html;
    client_max_body_size 10M;
    include /etc/nginx/snippets/hotspot-security.conf;

    set_real_ip_from 10.0.0.0/8;
    set_real_ip_from 172.16.0.0/12;
    set_real_ip_from 192.168.0.0/16;
    real_ip_header X-Forwarded-For;
    real_ip_recursive on;

    # Assets hasheados do Vite: cache longo e imutavel
    location /assets/ {
        expires 1y;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, immutable, max-age=31536000";
        try_files \$uri =404;
    }

    # index.html nunca cacheado (essencial pro sistema de updates)
    location = /index.html {
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "no-store, no-cache, must-revalidate, max-age=0";
        add_header Pragma "no-cache";
        expires off;
    }

    location / {
        try_files \$uri /index.html;
    }

    location /api/ {
        proxy_pass http://localhost:${BACKEND_PORT}/api/;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_cache_bypass \$http_upgrade;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 180s;
        proxy_connect_timeout 30s;
        proxy_send_timeout 180s;
    }

    location /hotspot/ {
        proxy_pass http://localhost:${BACKEND_PORT}/hotspot/;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
    }

    # Uploads de campanhas (pre-portal): servidos pelo backend
    location /uploads/campanhas/ {
        alias /var/www/hotspot/backend/uploads/campanhas/;
        expires 1d;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, max-age=86400";
        try_files \$uri =404;
    }

    location /uploads/ {
        alias /var/www/hotspot/frontend/dist/uploads/;
        expires 30d;
        include /etc/nginx/snippets/hotspot-security.conf;
        add_header Cache-Control "public, immutable";
    }
}
EOF

  cat > /etc/nginx/sites-available/evolution-api <<EOF
server {
    listen ${NGINX_EVO_PORT};
    server_name ${DOMAIN_EVOLUTION} _;

    set_real_ip_from 10.0.0.0/8;
    set_real_ip_from 172.16.0.0/12;
    set_real_ip_from 192.168.0.0/16;
    real_ip_header X-Forwarded-For;
    real_ip_recursive on;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host \$host;
        proxy_cache_bypass \$http_upgrade;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
    }
}
EOF
fi

ln -sf /etc/nginx/sites-available/hotspot /etc/nginx/sites-enabled/hotspot
ln -sf /etc/nginx/sites-available/evolution-api /etc/nginx/sites-enabled/evolution-api
rm -f /etc/nginx/sites-enabled/default

nginx -t 2>&1
if [ $? -eq 0 ]; then
  systemctl restart nginx
  echo "  Nginx configurado e reiniciado"
else
  echo "  ERRO na configuracao do Nginx!"
fi

# ============================================================
# 16. SSL (CERTBOT)
# ============================================================
echo ""
echo "==> [13/16] SSL..."
if [ "$INSTALL_MODE" = "1" ]; then
  if [[ "$INSTALL_SSL" == "s" || "$INSTALL_SSL" == "S" || "$INSTALL_SSL" == "y" || "$INSTALL_SSL" == "Y" ]]; then
    echo "  Gerando certificados SSL via Certbot..."
    certbot --nginx -d "${DOMAIN_HOTSPOT}" -d "${DOMAIN_EVOLUTION}" --non-interactive --agree-tos -m "${SSL_EMAIL}" 2>&1
    if [ $? -eq 0 ]; then
      echo "  SSL configurado"
    else
      echo "  AVISO: Certbot falhou. Verifique se os dominios apontam para ${PUBLIC_IP}"
    fi
  else
    echo "  Pulado (usuario escolheu nao)"
  fi
else
  echo "  Pulado (modo Traefik - SSL gerenciado externamente)"
fi

# ============================================================
# 17. FREERADIUS - REINICIAR
# ============================================================
echo ""
echo "==> [14/16] Reiniciando FreeRADIUS..."
systemctl enable freeradius 2>/dev/null
systemctl restart freeradius 2>&1
if [ $? -eq 0 ]; then
  echo "  FreeRADIUS rodando"
else
  echo "  ERRO ao iniciar FreeRADIUS!"
  echo "  Debug: freeradius -X"
fi

# ============================================================
# 18. FIREWALL
# ============================================================
echo ""
echo "==> [15/16] Firewall..."
if [ "$INSTALL_MODE" = "1" ]; then
  if command -v ufw &>/dev/null; then
    # CRITICO: liberar SSH antes de qualquer outra coisa pra nao derrubar a sessao
    echo "  Liberando porta SSH ${SSH_PORT}/tcp (sessao atual)..."
    ufw allow ${SSH_PORT}/tcp 2>/dev/null
    # Tambem libera 22 caso usuario tenha errado a deteccao (cinto + suspensorio)
    if [ "${SSH_PORT}" != "22" ]; then
      ufw allow 22/tcp 2>/dev/null
    fi
    ufw allow 80/tcp     2>/dev/null
    ufw allow 443/tcp    2>/dev/null
    # RADIUS (1812/1813) e CoA (3799): so da VPN (10.8.0.0/24) por padrao. Gateways com IP publico:
    #   ufw allow from <IP_DO_GATEWAY> to any port 1812,1813,3799 proto udp
    # (ou reinstale com RADIUS_ALLOW_FROM=any para abrir para todos — nao recomendado).
    RADIUS_ALLOW_FROM="${RADIUS_ALLOW_FROM:-10.8.0.0/24}"
    if [ "$RADIUS_ALLOW_FROM" = "any" ]; then
      ufw allow 1812/udp   2>/dev/null
      ufw allow 1813/udp   2>/dev/null
      ufw allow 3799/udp   2>/dev/null
    else
      ufw allow from ${RADIUS_ALLOW_FROM} to any port 1812,1813,3799 proto udp 2>/dev/null
      echo "  RADIUS/CoA liberados apenas para ${RADIUS_ALLOW_FROM}"
    fi
    ufw allow ${WG_VPN_PORT}/udp 2>/dev/null
    ufw --force enable   2>/dev/null
    echo "  UFW configurado (SSH em ${SSH_PORT}/tcp liberado)"
  fi
else
  echo "  Modo Traefik: sem UFW"
  echo "  Port-forward necessario: UDP ${WG_VPN_PORT} (WireGuard)"
fi

# ============================================================
# 19. SALVAR CREDENCIAIS
# ============================================================
echo ""
echo "==> [16/16] Salvando credenciais..."
CRED_FILE="/root/hotspot-credenciais.txt"
# o arquivo antigo (se existir) vira copia 0600 antes de ser reescrito; o novo nasce 0600
if [ -f "$CRED_FILE" ]; then
  chmod 600 "$CRED_FILE"
  cp -p "$CRED_FILE" "${CRED_FILE}.bak-$(date +%Y%m%d-%H%M%S)" 2>/dev/null && chmod 600 "${CRED_FILE}".bak-* 2>/dev/null
fi
umask 077
MODE_LABEL=$([ "$INSTALL_MODE" = "1" ] && echo "VPS IP publico" || echo "Atras de Traefik")
cat > "$CRED_FILE" <<EOF
============================================================
  CREDENCIAIS DO SISTEMA HOTSPOT
  Modo:     ${MODE_LABEL}
  Gerado:   $(date '+%Y-%m-%d %H:%M:%S')
  Servidor: ${PUBLIC_IP}
============================================================

DOMINIOS:
  Painel Hotspot:    https://${DOMAIN_HOTSPOT}
  Evolution API:     https://${DOMAIN_EVOLUTION}

BANCO DE DADOS (MySQL):
  Host:     127.0.0.1
  Database: hotspot
  Usuario:  hotspotuser
  Senha:    ${MYSQL_PASS}
  Root MySQL (so uso administrativo, diferente da senha acima):
    Usuario: root
    Senha:   ${MYSQL_ROOT_PASS}

BACKEND:
  Porta:      ${BACKEND_PORT}
  JWT Secret: ${JWT_SECRET}

EVOLUTION API:
  URL:      http://localhost:8080
  API Key:  ${EVO_API_KEY}
  Instance: hotspot

WIREGUARD VPN:
  IP Publico:    ${PUBLIC_IP}
  Porta VPN:     ${WG_VPN_PORT}
  Porta Painel:  ${WG_PANEL_PORT}
  Senha Painel:  ${WG_PASS}

POSTGRESQL (Evolution):
  Usuario: evolution
  Senha:   ${POSTGRES_PASS}
  Database: evolution_db

LOGIN ADMIN:
  URL:   https://${DOMAIN_HOTSPOT}
  Email: admin@empresa.com
  Senha: ${ADMIN_PASS}

============================================================
  MANTENHA ESTE ARQUIVO SEGURO!
  Localizacao: ${CRED_FILE}
============================================================
EOF
chmod 600 "$CRED_FILE"
umask 022
echo "  Salvo em ${CRED_FILE}"

# ============================================================
# VERIFICACAO FINAL
# ============================================================
echo ""
echo "=========================================================="
echo "  VERIFICACAO DOS SERVICOS                                "
echo "=========================================================="

# Verificar cada servico
check_service() {
  local name="$1"
  local check="$2"
  if eval "$check" &>/dev/null; then
    echo "  [OK] $name"
  else
    echo "  [FALHOU] $name"
  fi
}

check_service "MySQL" "systemctl is-active mysql"
check_service "Nginx" "systemctl is-active nginx"
check_service "FreeRADIUS" "systemctl is-active freeradius"
check_service "PM2 (backend)" "pm2 pid hotspot-api"

if [ "$DOCKER_OK" = true ]; then
  sleep 3
  check_service "Docker" "systemctl is-active docker"
  check_service "WireGuard (wg-easy)" "docker ps --format '{{.Names}}' | grep -q wg-easy"
  check_service "Evolution API" "docker ps --format '{{.Names}}' | grep -q evolution-api"
  check_service "PostgreSQL (Evolution)" "docker ps --format '{{.Names}}' | grep -q evolution-postgres"
fi

echo ""
echo "=========================================================="
echo "    INSTALACAO CONCLUIDA!                                 "
echo "=========================================================="
echo ""
echo "  Modo:           ${MODE_LABEL}"
echo "  Painel:         https://${DOMAIN_HOTSPOT}"
echo "  Login:          admin@empresa.com / ${ADMIN_PASS}"
echo "  Evolution API:  https://${DOMAIN_EVOLUTION}"
echo ""
if [ "$INSTALL_MODE" = "1" ]; then
  echo "  WireGuard VPN:  ${PUBLIC_IP}:${WG_VPN_PORT}"
  echo "  WireGuard Web:  http://localhost:${WG_PANEL_PORT} (so no servidor; de fora use tunel SSH: ssh -L ${WG_PANEL_PORT}:127.0.0.1:${WG_PANEL_PORT} usuario@${PUBLIC_IP})"
else
  echo "  WireGuard VPN:  ${PUBLIC_IP}:${WG_VPN_PORT} (port-forward)"
  echo "  WireGuard Web:  http://localhost:${WG_PANEL_PORT}"
  echo "  Nginx Hotspot:  porta ${NGINX_LISTEN_PORT}"
  echo "  Nginx Evolution:porta ${NGINX_EVO_PORT}"
fi
echo ""
echo "  Credenciais:    ${CRED_FILE}"
echo ""
echo "  Comandos uteis:"
echo "    pm2 status                    # Ver backend"
echo "    pm2 logs hotspot-api          # Logs do backend"
echo "    docker ps                     # Ver containers"
echo "    systemctl status freeradius   # Ver RADIUS"
echo "    freeradius -X                 # Debug RADIUS"
echo ""
echo "=========================================================="
