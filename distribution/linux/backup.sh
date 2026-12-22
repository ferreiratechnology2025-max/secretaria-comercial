#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
DATA_ROOT="/var/lib/secretaria-comercial"
CONFIG_ROOT="/etc/secretaria-comercial"
BACKUP_ROOT="/var/backups/secretaria-comercial"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo $0 [arquivo.sqlite3]" >&2
  exit 1
fi
if [[ ! -x "${APP_ROOT}/secretaria-backend" ]]; then
  echo "Secretária Comercial não está instalada em ${APP_ROOT}." >&2
  exit 1
fi

install -d -m 0700 "${BACKUP_ROOT}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
destination="${1:-${BACKUP_ROOT}/secretaria-${stamp}.sqlite3}"
install -d -m 0700 "$(dirname -- "${destination}")"

if [[ -f "${CONFIG_ROOT}/secretaria.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "${CONFIG_ROOT}/secretaria.env"
  set +a
fi
export SECRETARIA_DATA_DIR="${SECRETARIA_DATA_DIR:-${DATA_ROOT}}"

"${APP_ROOT}/secretaria-backend" --backup "${destination}"
"${APP_ROOT}/secretaria-backend" --verify-database "${destination}"
chown root:root "${destination}"
chmod 0600 "${destination}"
echo "Backup verificado: ${destination}"

