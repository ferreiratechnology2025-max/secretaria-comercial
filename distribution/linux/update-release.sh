#!/usr/bin/env bash
set -Eeuo pipefail

APP_ROOT="/opt/ferreira-technology/secretaria-comercial"
DATA_ROOT="/var/lib/secretaria-comercial"
CONFIG_ROOT="/etc/secretaria-comercial"
SERVICE_NAME="secretaria-comercial.service"

if [[ "${EUID}" -ne 0 ]]; then
  echo "Execute como root." >&2
  exit 1
fi
if [[ ! -x "${APP_ROOT}/secretaria-backend" ]]; then
  echo "Secretária Comercial não está instalada." >&2
  exit 1
fi
if [[ -f "${CONFIG_ROOT}/secretaria.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  . "${CONFIG_ROOT}/secretaria.env"
  set +a
fi
export SECRETARIA_DATA_DIR="${SECRETARIA_DATA_DIR:-${DATA_ROOT}}"

if [[ "$("${APP_ROOT}/secretaria-backend" --update-auto-enabled)" != "true" ]]; then
  exit 0
fi

staging="$(mktemp -d /tmp/secretaria-release.XXXXXX)"
trap 'rm -rf -- "${staging}"' EXIT
output="$("${APP_ROOT}/secretaria-backend" --prepare-update "${staging}" || true)"
if ! grep -q '^status=ready$' <<<"${output}"; then
  exit 0
fi
package_path="$(sed -n 's/^package_path=//p' <<<"${output}")"
if [[ -z "${package_path}" || ! -f "${package_path}" ]]; then
  echo "O atualizador não retornou um pacote verificável." >&2
  exit 1
fi

"${APP_ROOT}/maintenance/update.sh" "${package_path}"
echo "${SERVICE_NAME}: release aplicada com backup e health check."
