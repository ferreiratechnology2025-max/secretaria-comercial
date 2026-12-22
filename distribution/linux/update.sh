#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
SERVICE_NAME="secretaria-comercial.service"
PACKAGE_DIR="$(cd -- "${1:-.}" && pwd)"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root: sudo $0 /caminho/do/pacote" >&2
  exit 1
fi
if [[ ! -f "${PACKAGE_DIR}/secretaria-backend" || ! -f "${PACKAGE_DIR}/install.sh" ]]; then
  echo "O diretório do pacote deve conter secretaria-backend e install.sh." >&2
  exit 1
fi
if [[ ! -x "${APP_ROOT}/secretaria-backend" ]]; then
  echo "Instalação existente não encontrada; use install.sh." >&2
  exit 1
fi

"${APP_ROOT}/maintenance/backup.sh"
old_binary="$(mktemp /tmp/secretaria-backend-before-update.XXXXXX)"
trap 'rm -f -- "${old_binary}"' EXIT
cp -- "${APP_ROOT}/secretaria-backend" "${old_binary}"

if ! bash "${PACKAGE_DIR}/install.sh"; then
  echo "Atualização falhou; restaurando o executável anterior." >&2
  if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true; fi
  install -m 0755 "${old_binary}" "${APP_ROOT}/secretaria-backend"
  if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1; then systemctl start "${SERVICE_NAME}" >/dev/null 2>&1 || true; fi
  exit 1
fi

if [[ -d /run/systemd/system ]] && command -v systemctl >/dev/null 2>&1 && ! systemctl is-active --quiet "${SERVICE_NAME}"; then
  echo "Atualização instalada, mas o serviço não está ativo; restaurando o executável anterior." >&2
  systemctl stop "${SERVICE_NAME}" >/dev/null 2>&1 || true
  install -m 0755 "${old_binary}" "${APP_ROOT}/secretaria-backend"
  systemctl start "${SERVICE_NAME}" >/dev/null 2>&1 || true
  exit 1
fi
echo "Atualização concluída; dados persistentes foram preservados."

