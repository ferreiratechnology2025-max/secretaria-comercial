#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
DATA_ROOT="/var/lib/secretaria-comercial"
CONFIG_ROOT="/etc/secretaria-comercial"
BACKUP_ROOT="/var/backups/secretaria-comercial"
SERVICE_NAME="secretaria-comercial.service"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo $0 arquivo.sqlite3" >&2
  exit 1
fi
source_backup="${1:-}"
if [[ -z "${source_backup}" || ! -f "${source_backup}" ]]; then
  echo "Informe um backup SQLite existente." >&2
  exit 1
fi
if [[ ! -x "${APP_ROOT}/secretaria-backend" ]]; then
  echo "Secretária Comercial não está instalada em ${APP_ROOT}." >&2
  exit 1
fi

if [[ -f "${CONFIG_ROOT}/secretaria.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "${CONFIG_ROOT}/secretaria.env"
  set +a
fi
export SECRETARIA_DATA_DIR="${SECRETARIA_DATA_DIR:-${DATA_ROOT}}"
"${APP_ROOT}/secretaria-backend" --verify-database "${source_backup}"

install -d -m 0700 "${BACKUP_ROOT}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
pre_restore="${BACKUP_ROOT}/pre-restore-${stamp}.sqlite3"
"${APP_ROOT}/secretaria-backend" --backup "${pre_restore}"

SYSTEMD=0
if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then SYSTEMD=1; fi
if [[ "${SYSTEMD}" -eq 1 ]]; then systemctl stop "${SERVICE_NAME}"; fi

install -m 0600 "${source_backup}" "${DATA_ROOT}/secretaria.sqlite3.new"
chown "secretaria-comercial:secretaria-comercial" "${DATA_ROOT}/secretaria.sqlite3.new"
mv -f "${DATA_ROOT}/secretaria.sqlite3.new" "${DATA_ROOT}/secretaria.sqlite3"
rm -f "${DATA_ROOT}/secretaria.sqlite3-wal" "${DATA_ROOT}/secretaria.sqlite3-shm"

if [[ "${SYSTEMD}" -eq 1 ]]; then
  systemctl start "${SERVICE_NAME}"
  if ! systemctl is-active --quiet "${SERVICE_NAME}"; then
    echo "A restauração não iniciou o serviço; recuperando o backup automático ${pre_restore}." >&2
    systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true
    install -m 0600 "${pre_restore}" "${DATA_ROOT}/secretaria.sqlite3"
    chown "secretaria-comercial:secretaria-comercial" "${DATA_ROOT}/secretaria.sqlite3"
    systemctl start "${SERVICE_NAME}" || true
    exit 1
  fi
fi

chown root:root "${pre_restore}"
chmod 0600 "${pre_restore}"
echo "Restauração concluída. Backup anterior preservado em ${pre_restore}."

