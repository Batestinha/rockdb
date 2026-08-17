#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="${SCRIPT_DIR}/compose.yaml"

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is missing: $1"
}

require_command docker
require_command curl
require_command node
require_command openssl
require_command socat
require_command sqlite3

docker compose version >/dev/null 2>&1 || die 'Docker Compose v2 is required'

if [[ -n "${MERGIN_ACCEPTANCE_REPORT_PATH:-}" ]]; then
  [[ "${MERGIN_ACCEPTANCE_REPORT_PATH}" == /* ]] || \
    die 'MERGIN_ACCEPTANCE_REPORT_PATH must be absolute'
  [[ ! -e "${MERGIN_ACCEPTANCE_REPORT_PATH}" ]] || \
    die 'MERGIN_ACCEPTANCE_REPORT_PATH already exists; refusing to overwrite it'
fi

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/topomare-mergin-acceptance.XXXXXXXX")"
TEST_SUFFIX="${TEST_ROOT##*.}"
COMPOSE_PROJECT_NAME="topomare-mergin-acceptance-${TEST_SUFFIX,,}"
ENV_FILE="${TEST_ROOT}/acceptance.env"
WORK_DIR="${TEST_ROOT}/work"
REPORT_FILE="${TEST_ROOT}/report.json"
COMPOSE_STARTED=0
SOCAT_PID=''

sanitize_diagnostics() {
  node "${SCRIPT_DIR}/scripts/redact-diagnostics.mjs"
}

capture_failure_diagnostics() {
  local diagnostics_file="${TEST_ROOT}/failure-diagnostics.log"
  local container_id

  {
    printf '%s\n' '--- disposable Mergin Compose services ---'
    docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
      ps --all --format json || true

    printf '%s\n' '--- disposable Mergin container states ---'
    while IFS= read -r container_id; do
      [[ "${container_id}" =~ ^[0-9a-f]{64}$ ]] || continue
      docker inspect --format '{{.Id}} {{.Name}} {{json .State}}' \
        "${container_id}" || true
    done < <(
      docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
        ps --all --quiet 2>/dev/null || true
    )

    printf '%s\n' '--- disposable Mergin Compose logs (last 500 lines per service) ---'
    docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
      logs --no-color --timestamps --tail 500 || true
  } 2>&1 | sanitize_diagnostics >"${diagnostics_file}"
  chmod 0600 "${diagnostics_file}"
  printf '%s\n' 'Mergin acceptance failed; sanitized pre-cleanup diagnostics follow.' >&2
  cat "${diagnostics_file}" >&2
}

cleanup() {
  local status=$?
  trap - EXIT
  if (( status != 0 && COMPOSE_STARTED == 1 )); then
    capture_failure_diagnostics || \
      printf '%s\n' 'warning: could not capture sanitized failure diagnostics' >&2
  fi
  if [[ "${SOCAT_PID}" =~ ^[0-9]+$ ]]; then
    kill "${SOCAT_PID}" >/dev/null 2>&1 || true
    wait "${SOCAT_PID}" >/dev/null 2>&1 || true
  fi
  if (( COMPOSE_STARTED == 1 )); then
    docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
      down --volumes --remove-orphans --timeout 10 >/dev/null 2>&1 || status=1
  fi
  if [[ -n "${MERGIN_ACCEPTANCE_REPORT_PATH:-}" && -f "${REPORT_FILE}" ]]; then
    install -m 0600 "${REPORT_FILE}" "${MERGIN_ACCEPTANCE_REPORT_PATH}" || status=1
    printf 'retained acceptance report: %s\n' "${MERGIN_ACCEPTANCE_REPORT_PATH}"
  fi
  case "${TEST_ROOT}" in
    "${TMPDIR:-/tmp}"/topomare-mergin-acceptance.*)
      rm -rf -- "${TEST_ROOT}"
      ;;
    *)
      printf 'refusing to remove unexpected acceptance path: %s\n' "${TEST_ROOT}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}
trap cleanup EXIT

mkdir -p "${WORK_DIR}"

HOST_PORT="$(node --input-type=module -e '
  import net from "node:net";
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (typeof address === "object" && address !== null) process.stdout.write(String(address.port));
    server.close();
  });
')"
[[ "${HOST_PORT}" =~ ^[0-9]+$ ]] || die 'failed to allocate a loopback test port'
HOST_BASE_URL="http://127.0.0.1:${HOST_PORT}"

random_hex() {
  openssl rand -hex 32
}

cat >"${ENV_FILE}" <<EOF
COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME}
MERGIN_BACKEND_IMAGE=lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40
MERGIN_POSTGRES_IMAGE=postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08
MERGIN_REDIS_IMAGE=redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909
MERGIN_ACCEPTANCE_INTERNAL_BASE_URL=http://server:5000
MERGIN_ACCEPTANCE_NAMESPACE=topomare
MERGIN_ACCEPTANCE_SERVICE_ID=018f26f4-9a0e-7bd1-baa1-fba62e991001
MERGIN_ACCEPTANCE_DB_NAME=mergin
MERGIN_ACCEPTANCE_DB_USER=mergin_acceptance
MERGIN_ACCEPTANCE_DB_PASSWORD=$(random_hex)
MERGIN_ACCEPTANCE_SECRET_KEY=$(random_hex)
MERGIN_ACCEPTANCE_BEARER_SALT=$(random_hex)
MERGIN_ACCEPTANCE_EMAIL_SALT=$(random_hex)
MERGIN_ACCEPTANCE_PASSWORD_SALT=$(random_hex)
MERGIN_ACCEPTANCE_SCOUT_A_LOGIN=scout-a
MERGIN_ACCEPTANCE_SCOUT_A_PASSWORD=$(random_hex)
MERGIN_ACCEPTANCE_SCOUT_B_LOGIN=scout-b
MERGIN_ACCEPTANCE_SCOUT_B_PASSWORD=$(random_hex)
EOF
chmod 0600 "${ENV_FILE}"

set -a
# shellcheck disable=SC1090
source "${ENV_FILE}"
set +a

for image in "${MERGIN_BACKEND_IMAGE}" "${MERGIN_POSTGRES_IMAGE}" "${MERGIN_REDIS_IMAGE}"; do
  docker image inspect "${image}" >/dev/null 2>&1 || \
    die "exact pinned image is not present locally: ${image}"
done

node "${SCRIPT_DIR}/tests/pinned-container-policy-test.mjs" "${ENV_FILE}"
node "${SCRIPT_DIR}/tests/diagnostic-redaction-test.mjs"
docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" config --quiet

COMPOSE_STARTED=1
docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
  up --detach --wait --wait-timeout 180

SERVER_CONTAINER_ID="$(docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" ps --quiet server)"
[[ "${SERVER_CONTAINER_ID}" =~ ^[0-9a-f]{64}$ ]] || \
  die 'could not resolve the disposable Mergin server container'
SERVER_INTERNAL_IP="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${SERVER_CONTAINER_ID}")"
[[ "${SERVER_INTERNAL_IP}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || \
  die 'could not resolve the disposable Mergin internal IPv4 address'

socat \
  "TCP4-LISTEN:${HOST_PORT},bind=127.0.0.1,reuseaddr,fork" \
  "TCP4:${SERVER_INTERNAL_IP}:5000" &
SOCAT_PID=$!

HOST_READY=0
for ((attempt = 1; attempt <= 30; attempt++)); do
  if curl --noproxy '*' --fail --silent --output /dev/null --max-time 2 \
    "${HOST_BASE_URL}/config"; then
    HOST_READY=1
    break
  fi
  sleep 1
done
if (( HOST_READY == 0 )); then
  die 'Mergin became healthy in-container but not through the temporary loopback forwarder'
fi

MERGIN_ACCEPTANCE_URL="${HOST_BASE_URL}" \
MERGIN_ACCEPTANCE_WORK_DIR="${WORK_DIR}" \
MERGIN_ACCEPTANCE_REPORT_PATH="${REPORT_FILE}" \
node "${SCRIPT_DIR}/scripts/exercise.mjs"

docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" \
  exec --no-TTY server flask server check

printf '%s\n' \
  'Mergin CE isolated acceptance exercise passed.' \
  'This proves the native immutable-version/GeoPackage boundary; extractor and reconciliation tests remain separate.'
