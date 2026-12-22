#!/usr/bin/env bash
set -Eeuo pipefail

APP_NAME="secretaria-comercial"
APP_USER="secretaria-comercial"
APP_GROUP="secretaria-comercial"
APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
DATA_ROOT="/var/lib/secretaria-comercial"
CONFIG_ROOT="/etc/secretaria-comercial"
SERVICE_NAME="secretaria-comercial.service"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo $0" >&2
  exit 1
fi
if [[ ! -f "${SCRIPT_DIR}/secretaria-backend" ]]; then
  echo "secretaria-backend não encontrado ao lado do instalador." >&2
  exit 1
fi

SYSTEMD=0
if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then
  SYSTEMD=1
fi

if ! getent group "${APP_GROUP}" >/dev/null; then
  groupadd --system "${APP_GROUP}"
fi
if ! id -u "${APP_USER}" >/dev/null 2>&1; then
  useradd --system --home-dir "${DATA_ROOT}" --shell /usr/sbin/nologin --gid "${APP_GROUP}" "${APP_USER}"
fi

if [[ "${SYSTEMD}" -eq 1 ]]; then
  systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true
fi

install -d -m 0755 "${APP_ROOT}" "${APP_ROOT}/tools" "${APP_ROOT}/maintenance"
install -d -o "${APP_USER}" -g "${APP_GROUP}" -m 0750 "${DATA_ROOT}" "${DATA_ROOT}/secrets" "${DATA_ROOT}/models"
install -d -m 0750 "${CONFIG_ROOT}"

install -m 0755 "${SCRIPT_DIR}/secretaria-backend" "${APP_ROOT}/secretaria-backend.new"
mv -f "${APP_ROOT}/secretaria-backend.new" "${APP_ROOT}/secretaria-backend"
if [[ -f "${SCRIPT_DIR}/tools/faster_whisper_worker.py" ]]; then
  install -m 0644 "${SCRIPT_DIR}/tools/faster_whisper_worker.py" "${APP_ROOT}/tools/faster_whisper_worker.py"
fi
for maintenance_script in backup.sh restore.sh update.sh update-release.sh; do
  if [[ -f "${SCRIPT_DIR}/${maintenance_script}" ]]; then
    install -m 0755 "${SCRIPT_DIR}/${maintenance_script}" "${APP_ROOT}/maintenance/${maintenance_script}"
  fi
done

if [[ ! -f "${CONFIG_ROOT}/secretaria.env" ]]; then
  install -m 0640 -o root -g "${APP_GROUP}" "${SCRIPT_DIR}/secretaria.env.example" "${CONFIG_ROOT}/secretaria.env"
fi
install -m 0644 "${SCRIPT_DIR}/secretaria-comercial.service" "/etc/systemd/system/${SERVICE_NAME}"
if [[ -f "${SCRIPT_DIR}/secretaria-comercial-update.service" ]]; then
  install -m 0644 "${SCRIPT_DIR}/secretaria-comercial-update.service" "/etc/systemd/system/secretaria-comercial-update.service"
fi
if [[ -f "${SCRIPT_DIR}/secretaria-comercial-update.timer" ]]; then
  install -m 0644 "${SCRIPT_DIR}/secretaria-comercial-update.timer" "/etc/systemd/system/secretaria-comercial-update.timer"
fi
chown -R root:root "${APP_ROOT}"
chown "${APP_USER}:${APP_GROUP}" "${DATA_ROOT}" "${DATA_ROOT}/secrets" "${DATA_ROOT}/models"
chmod 0755 "${APP_ROOT}/secretaria-backend"

if [[ "${SYSTEMD}" -eq 1 ]]; then
  systemctl daemon-reload
  systemctl enable --now "${SERVICE_NAME}"
  if [[ -f /etc/systemd/system/secretaria-comercial-update.timer ]]; then
    systemctl enable --now secretaria-comercial-update.timer
  fi
  if ! systemctl is-active --quiet "${SERVICE_NAME}"; then
    echo "O serviço foi instalado, mas não iniciou. Consulte: journalctl -u ${SERVICE_NAME}" >&2
    exit 1
  fi
fi

echo "Instalação concluída."
echo "Dados persistentes: ${DATA_ROOT}"
echo "Configuração: ${CONFIG_ROOT}/secretaria.env"
echo "Painel local: http://127.0.0.1:8787"
echo "Para acesso remoto, use um proxy HTTPS autenticado; veja Caddyfile.example."

