#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
DATA_ROOT="/var/lib/secretaria-comercial"
CONFIG_ROOT="/etc/secretaria-comercial"
SERVICE_NAME="secretaria-comercial.service"
PURGE=0
if [[ "${1:-}" == "--purge" ]]; then PURGE=1; fi
if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo $0 [--purge]" >&2
  exit 1
fi

if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then
  systemctl disable --now "${SERVICE_NAME}" >/dev/null 2>&1 || true
  rm -f "/etc/systemd/system/${SERVICE_NAME}"
  systemctl daemon-reload || true
else
  rm -f "/etc/systemd/system/${SERVICE_NAME}"
fi

rm -rf -- "${APP_ROOT}"
if [[ "${PURGE}" -eq 1 ]]; then
  rm -rf -- "${DATA_ROOT}" "${CONFIG_ROOT}"
  userdel "secretaria-comercial" >/dev/null 2>&1 || true
  groupdel "secretaria-comercial" >/dev/null 2>&1 || true
  echo "Aplicação, configuração e dados removidos (--purge)."
else
  echo "Aplicação removida; dados preservados em ${DATA_ROOT}."
  echo "Para remover também dados e configuração, execute novamente com --purge."
fi

