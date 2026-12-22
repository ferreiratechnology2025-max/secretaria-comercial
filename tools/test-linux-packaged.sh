#!/usr/bin/env bash
set -Eeuo pipefail

BIN="${1:?binary path is required}"
TMP_DIR="$(mktemp -d -t secretaria-sc006-linux-XXXXXX)"
PORT="${SECRETARIA_TEST_PORT:-28887}"
cleanup() {
  if [[ -n "${PID:-}" ]]; then kill "${PID}" >/dev/null 2>&1 || true; wait "${PID}" >/dev/null 2>&1 || true; fi
  rm -rf -- "${TMP_DIR}"
}
trap cleanup EXIT

file "${BIN}"
SECRETARIA_DATA_DIR="${TMP_DIR}/data" \
SECRETARIA_PANEL_HOST=127.0.0.1 \
SECRETARIA_PANEL_PORT="${PORT}" \
SECRETARIA_ENABLE_WHATSAPP=false \
SECRETARIA_ENABLE_TELEGRAM=false \
"${BIN}" >"${TMP_DIR}/service.log" 2>&1 &
PID=$!

for _ in $(seq 1 75); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/auth/status" >"${TMP_DIR}/status.json"; then
    cat "${TMP_DIR}/status.json"
    "${BIN}" --backup "${TMP_DIR}/backup.sqlite3"
    "${BIN}" --verify-database "${TMP_DIR}/backup.sqlite3"
    echo "LINUX_PACKAGED_RUNTIME_OK"
    exit 0
  fi
  sleep 0.2
done
cat "${TMP_DIR}/service.log" >&2
exit 1

