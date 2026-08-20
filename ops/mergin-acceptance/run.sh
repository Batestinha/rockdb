#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is missing: $1"
}

stage_one_root=''
stage_one_snapshot=''

cleanup_stage_one() {
  local status=$?
  trap - EXIT
  if [[ -d "${stage_one_snapshot}" && ! -L "${stage_one_snapshot}" ]]; then
    chmod --recursive u+w "${stage_one_snapshot}" || status=1
  fi
  case "${stage_one_root}" in
    /tmp/topomare-mergin-acceptance-source.*)
      find "${stage_one_root}" -depth -delete || status=1
      ;;
    '') ;;
    *)
      printf 'refusing to remove unexpected source snapshot path: %s\n' \
        "${stage_one_root}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}

run_stage_one() {
  local checkout_script_dir checkout_root commit_sha commit_tree
  local package_lock_sha256 stage_two_script

  for command in awk chmod find git mktemp realpath sha256sum stat tar; do
    require_command "${command}"
  done

  checkout_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
  checkout_root="$(cd -- "${checkout_script_dir}/../.." && pwd -P)"
  [[ "$(realpath --canonicalize-existing -- "${BASH_SOURCE[0]}")" == \
    "${checkout_script_dir}/run.sh" ]] ||
    die 'the live acceptance wrapper path is not canonical'
  [[ "$(git -C "${checkout_root}" rev-parse --show-toplevel)" == "${checkout_root}" ]] ||
    die 'the live acceptance wrapper is not inside the exact checkout root'

  commit_sha="$(git -C "${checkout_root}" rev-parse --verify HEAD)"
  commit_tree="$(git -C "${checkout_root}" rev-parse --verify "${commit_sha}^{tree}")"
  [[ "${commit_sha}" =~ ^[a-f0-9]{40}$ && "${commit_tree}" =~ ^[a-f0-9]{40}$ ]] ||
    die 'could not resolve the exact source identity'
  [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]] ||
    die 'the Mergin acceptance requires an exact clean checkout'

  stage_one_root="$(mktemp -d /tmp/topomare-mergin-acceptance-source.XXXXXXXX)"
  stage_one_snapshot="${stage_one_root}/source"
  trap cleanup_stage_one EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  [[ -O "${stage_one_root}" && ! -L "${stage_one_root}" ]] &&
    [[ "$(stat -c '%a' "${stage_one_root}")" == '700' ]] ||
    die 'the private acceptance source root has an invalid identity'
  mkdir -m 0700 -- "${stage_one_snapshot}" "${stage_one_root}/home" \
    "${stage_one_root}/tmp"

  git -C "${checkout_root}" archive --format=tar "${commit_sha}" |
    tar --extract --same-permissions --file=- --directory="${stage_one_snapshot}"
  stage_two_script="${stage_one_snapshot}/ops/mergin-acceptance/run.sh"
  [[ -f "${stage_two_script}" && ! -L "${stage_two_script}" && -x "${stage_two_script}" ]] ||
    die 'the archived acceptance wrapper is unavailable'
  [[ -f "${stage_one_snapshot}/package-lock.json" &&
    ! -L "${stage_one_snapshot}/package-lock.json" ]] ||
    die 'the archived package lock is unavailable'
  package_lock_sha256="$(sha256sum "${stage_one_snapshot}/package-lock.json" | awk '{print $1}')"
  [[ "${package_lock_sha256}" =~ ^[a-f0-9]{64}$ ]] ||
    die 'could not bind the acceptance to the archived package lock'
  chmod --recursive a-w "${stage_one_snapshot}"
  [[ -z "$(find "${stage_one_snapshot}" ! -type l -perm /222 -print -quit)" ]] ||
    die 'the archived acceptance source remained writable'
  [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD)" == "${commit_sha}" ]] ||
    die 'the source checkout changed while preparing the acceptance snapshot'

  env -i \
    HOME="${stage_one_root}/home" \
    LC_ALL=C \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    TMPDIR="${stage_one_root}/tmp" \
    MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL="${MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL:-0}" \
    MERGIN_ACCEPTANCE_REPORT_PATH="${MERGIN_ACCEPTANCE_REPORT_PATH:-}" \
    TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE='archived-v1' \
    TOPOMARE_MERGIN_ACCEPTANCE_STAGE_ROOT="${stage_one_root}" \
    TOPOMARE_MERGIN_ACCEPTANCE_STAGE_CHECKOUT_ROOT="${checkout_root}" \
    TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_SHA="${commit_sha}" \
    TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_TREE="${commit_tree}" \
    TOPOMARE_MERGIN_ACCEPTANCE_STAGE_PACKAGE_LOCK_SHA256="${package_lock_sha256}" \
    "${stage_two_script}"
}

internal_stage="${TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE:-}"
if [[ -z "${internal_stage}" ]]; then
  run_stage_one
  exit 0
fi
[[ "${internal_stage}" == 'archived-v1' ]] || die 'invalid acceptance stage'

stage_root="${TOPOMARE_MERGIN_ACCEPTANCE_STAGE_ROOT:-}"
checkout_root="${TOPOMARE_MERGIN_ACCEPTANCE_STAGE_CHECKOUT_ROOT:-}"
commit_sha="${TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_SHA:-}"
commit_tree="${TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_TREE:-}"
package_lock_sha256="${TOPOMARE_MERGIN_ACCEPTANCE_STAGE_PACKAGE_LOCK_SHA256:-}"
unset \
  TOPOMARE_MERGIN_ACCEPTANCE_INTERNAL_STAGE \
  TOPOMARE_MERGIN_ACCEPTANCE_STAGE_ROOT \
  TOPOMARE_MERGIN_ACCEPTANCE_STAGE_CHECKOUT_ROOT \
  TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_SHA \
  TOPOMARE_MERGIN_ACCEPTANCE_STAGE_COMMIT_TREE \
  TOPOMARE_MERGIN_ACCEPTANCE_STAGE_PACKAGE_LOCK_SHA256

[[ "${stage_root}" =~ ^/tmp/topomare-mergin-acceptance-source\.[A-Za-z0-9]{8}$ ]] ||
  die 'the archived acceptance received an invalid private root'
[[ -d "${stage_root}" && ! -L "${stage_root}" && -O "${stage_root}" ]] &&
  [[ "$(stat -c '%a' "${stage_root}")" == '700' ]] ||
  die 'the archived acceptance private root has an invalid identity'
[[ "${checkout_root}" == /* && "${checkout_root}/" != "${stage_root}/"* ]] ||
  die 'the archived acceptance received an invalid checkout identity'
[[ "${commit_sha}" =~ ^[a-f0-9]{40}$ && "${commit_tree}" =~ ^[a-f0-9]{40}$ ]] &&
  [[ "${package_lock_sha256}" =~ ^[a-f0-9]{64}$ ]] ||
  die 'the archived acceptance received an invalid source identity'

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SOURCE_SNAPSHOT="${stage_root}/source"
[[ "$(realpath --canonicalize-existing -- "${BASH_SOURCE[0]}")" == \
  "${SOURCE_SNAPSHOT}/ops/mergin-acceptance/run.sh" ]] ||
  die 'the archived acceptance cannot be invoked outside its exact private snapshot'
[[ -z "$(find "${SOURCE_SNAPSHOT}" ! -type l -perm /222 -print -quit)" ]] ||
  die 'the archived acceptance source is writable'
[[ "$(sha256sum "${SOURCE_SNAPSHOT}/package-lock.json" | awk '{print $1}')" == \
  "${package_lock_sha256}" ]] ||
  die 'the archived acceptance package-lock identity changed'

COMPOSE_FILE="${SCRIPT_DIR}/compose.yaml"
REPORT_PUBLISHER="${SOURCE_SNAPSHOT}/ops/mergin-production/provisioning-gate/publish-report.mjs"

assert_checkout_unchanged() {
  [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD)" == "${commit_sha}" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify "${commit_sha}^{tree}")" == \
      "${commit_tree}" ]]
}

require_command docker
require_command curl
require_command awk
require_command git
require_command node
require_command openssl
require_command python3
require_command realpath
require_command sha256sum
require_command socat
require_command sqlite3
require_command stat
require_command tar

docker compose version >/dev/null 2>&1 || die 'Docker Compose v2 is required'

if [[ -n "${MERGIN_ACCEPTANCE_REPORT_PATH:-}" ]]; then
  [[ "${MERGIN_ACCEPTANCE_REPORT_PATH}" == /* ]] || \
    die 'MERGIN_ACCEPTANCE_REPORT_PATH must be absolute'
  [[ ! -e "${MERGIN_ACCEPTANCE_REPORT_PATH}" && \
    ! -L "${MERGIN_ACCEPTANCE_REPORT_PATH}" ]] || \
    die 'MERGIN_ACCEPTANCE_REPORT_PATH already exists; refusing to overwrite it'
  report_parent="$(dirname -- "${MERGIN_ACCEPTANCE_REPORT_PATH}")"
  [[ -d "${report_parent}" && ! -L "${report_parent}" ]] ||
    die 'the acceptance report parent must be an existing non-symlink directory'
  report_parent="$(realpath --canonicalize-existing -- "${report_parent}")"
  case "${report_parent}/" in
    "${checkout_root}/"*) die 'the retained acceptance report must be outside the source checkout' ;;
  esac
  MERGIN_ACCEPTANCE_REPORT_PATH="${report_parent}/$(basename -- "${MERGIN_ACCEPTANCE_REPORT_PATH}")"
fi

RESTORE_REHEARSAL="${MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL:-0}"
case "${RESTORE_REHEARSAL}" in
  0|1) ;;
  *) die 'MERGIN_ACCEPTANCE_BACKUP_RESTORE_REHEARSAL must be exactly 0 or 1' ;;
esac

TEST_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/topomare-mergin-acceptance.XXXXXXXX")"
TEST_SUFFIX="${TEST_ROOT##*.}"
COMPOSE_PROJECT_NAME="topomare-mergin-acceptance-${TEST_SUFFIX,,}"
ENV_FILE="${TEST_ROOT}/acceptance.env"
WORK_DIR="${TEST_ROOT}/work"
REPORT_FILE="${TEST_ROOT}/report.json"
RESTORE_WORK_DIR="${TEST_ROOT}/restore-work"
BACKUP_DIR="${TEST_ROOT}/backup"
ARCHIVE_STAGING_DIR="${TEST_ROOT}/archive-staging"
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
  if (( status == 0 )) &&
    [[ -n "${MERGIN_ACCEPTANCE_REPORT_PATH:-}" && -f "${REPORT_FILE}" ]]; then
    node "${REPORT_PUBLISHER}" "${REPORT_FILE}" \
      "${MERGIN_ACCEPTANCE_REPORT_PATH}" || status=1
    if (( status == 0 )); then
      printf 'retained acceptance report: %s\n' "${MERGIN_ACCEPTANCE_REPORT_PATH}"
    fi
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

acceptance_compose() {
  docker compose --env-file "${ENV_FILE}" --file "${COMPOSE_FILE}" "$@"
}

stop_loopback_forwarder() {
  if [[ "${SOCAT_PID}" =~ ^[0-9]+$ ]]; then
    kill "${SOCAT_PID}" >/dev/null 2>&1 || true
    wait "${SOCAT_PID}" >/dev/null 2>&1 || true
  fi
  SOCAT_PID=''
}

start_loopback_forwarder() {
  local server_container_id server_internal_ip host_ready
  stop_loopback_forwarder
  server_container_id="$(acceptance_compose ps --quiet server)"
  [[ "${server_container_id}" =~ ^[0-9a-f]{64}$ ]] || \
    die 'could not resolve the disposable Mergin server container'
  server_internal_ip="$(
    docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' \
      "${server_container_id}"
  )"
  [[ "${server_internal_ip}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || \
    die 'could not resolve the disposable Mergin internal IPv4 address'

  socat \
    "TCP4-LISTEN:${HOST_PORT},bind=127.0.0.1,reuseaddr,fork" \
    "TCP4:${server_internal_ip}:5000" &
  SOCAT_PID=$!

  host_ready=0
  for ((attempt = 1; attempt <= 30; attempt++)); do
    if curl --noproxy '*' --fail --silent --output /dev/null --max-time 2 \
      "${HOST_BASE_URL}/config"; then
      host_ready=1
      break
    fi
    sleep 1
  done
  (( host_ready == 1 )) || \
    die 'Mergin became healthy in-container but not through the temporary loopback forwarder'
}

validate_storage_archive() {
  local archive_path="$1"
  python3 - "${archive_path}" <<'PY'
import pathlib
import sys
import tarfile

archive = pathlib.Path(sys.argv[1])
with tarfile.open(archive, mode="r:gz") as handle:
    members = handle.getmembers()
    if not members:
        raise SystemExit(f"empty archive: {archive}")
    for member in members:
        path = pathlib.PurePosixPath(member.name)
        if path.is_absolute() or not path.parts or path.parts[0] != "data" or ".." in path.parts:
            raise SystemExit(f"unsafe archive member: {member.name}")
        if not (member.isdir() or member.isfile()):
            raise SystemExit(f"unsupported archive member type: {member.name}")
PY
}

assert_only_storage_services_running() {
  local service
  while IFS= read -r service; do
    case "${service}" in
      ''|db|redis) ;;
      *) die "Mergin writer remained active during backup: ${service}" ;;
    esac
  done < <(acceptance_compose ps --services --status running)
}

rehearse_backup_restore() {
  local redis_sentinel database_table_count restored_sentinel
  redis_sentinel="$(random_hex)"
  mkdir -m 0700 "${BACKUP_DIR}"
  mkdir -m 0733 "${ARCHIVE_STAGING_DIR}"

  acceptance_compose stop --timeout 30 server celery-worker celery-beat >/dev/null
  assert_only_storage_services_running
  [[ "$(acceptance_compose exec --no-TTY redis redis-cli --raw SET \
    topomare:acceptance:restore-sentinel "${redis_sentinel}")" == 'OK' ]] || \
    die 'could not persist the Redis restore sentinel'
  [[ "$(acceptance_compose exec --no-TTY redis redis-cli --raw SAVE)" == 'OK' ]] || \
    die 'could not force the Redis backup checkpoint'

  acceptance_compose exec --no-TTY db \
    pg_dump --username "${MERGIN_ACCEPTANCE_DB_USER}" \
      --dbname "${MERGIN_ACCEPTANCE_DB_NAME}" \
      --format custom --no-owner --no-privileges \
      >"${BACKUP_DIR}/mergin.pgcustom.partial"
  mv "${BACKUP_DIR}/mergin.pgcustom.partial" "${BACKUP_DIR}/mergin.pgcustom"

  acceptance_compose run --rm --no-deps --user 901:999 \
    --entrypoint /bin/sh --volume "${ARCHIVE_STAGING_DIR}:/output:Z" server -ec \
    'umask 022; tar --numeric-owner -C / -czf /output/mergin-data.tar.gz.partial data; chmod 0644 /output/mergin-data.tar.gz.partial; mv /output/mergin-data.tar.gz.partial /output/mergin-data.tar.gz'
  acceptance_compose stop --timeout 30 redis >/dev/null
  acceptance_compose run --rm --no-deps --user 0:0 \
    --entrypoint /bin/sh --volume "${ARCHIVE_STAGING_DIR}:/output:Z" redis -ec \
    'umask 022; tar --numeric-owner -C / -czf /output/redis-data.tar.gz.partial data; chmod 0644 /output/redis-data.tar.gz.partial; mv /output/redis-data.tar.gz.partial /output/redis-data.tar.gz'
  install -m 0600 "${ARCHIVE_STAGING_DIR}/mergin-data.tar.gz" \
    "${BACKUP_DIR}/mergin-data.tar.gz"
  install -m 0600 "${ARCHIVE_STAGING_DIR}/redis-data.tar.gz" \
    "${BACKUP_DIR}/redis-data.tar.gz"
  rm -f -- "${ARCHIVE_STAGING_DIR}/mergin-data.tar.gz" \
    "${ARCHIVE_STAGING_DIR}/redis-data.tar.gz"

  install -m 0600 "${REPORT_FILE}" "${BACKUP_DIR}/acceptance-report.json"
  node --input-type=module - \
    "${MERGIN_BACKEND_IMAGE}" "${MERGIN_POSTGRES_IMAGE}" "${MERGIN_REDIS_IMAGE}" \
    "${BACKUP_DIR}/acceptance-report.json" >"${BACKUP_DIR}/release-metadata.json.partial" <<'NODE'
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const [backendImage, postgresImage, redisImage, reportPath] = process.argv.slice(2);
const reportBytes = await readFile(reportPath);
const report = JSON.parse(reportBytes.toString("utf8"));
process.stdout.write(`${JSON.stringify({
  schemaVersion: 1,
  images: { backend: backendImage, postgres: postgresImage, redis: redisImage },
  project: report.project,
  acceptanceReportSha256: createHash("sha256").update(reportBytes).digest("hex"),
}, null, 2)}\n`);
NODE
  mv "${BACKUP_DIR}/release-metadata.json.partial" \
    "${BACKUP_DIR}/release-metadata.json"
  chmod 0600 "${BACKUP_DIR}"/*
  (
    cd "${BACKUP_DIR}"
    sha256sum \
      acceptance-report.json mergin.pgcustom mergin-data.tar.gz \
      redis-data.tar.gz release-metadata.json >SHA256SUMS.partial
    mv SHA256SUMS.partial SHA256SUMS
    chmod 0600 SHA256SUMS
    sha256sum --check SHA256SUMS
  )
  validate_storage_archive "${BACKUP_DIR}/mergin-data.tar.gz"
  validate_storage_archive "${BACKUP_DIR}/redis-data.tar.gz"

  acceptance_compose stop --timeout 30 db >/dev/null
  stop_loopback_forwarder
  acceptance_compose down --volumes --remove-orphans --timeout 10 >/dev/null

  chmod 0755 "${ARCHIVE_STAGING_DIR}"
  install -m 0644 "${BACKUP_DIR}/mergin-data.tar.gz" \
    "${ARCHIVE_STAGING_DIR}/mergin-data.tar.gz"
  install -m 0644 "${BACKUP_DIR}/redis-data.tar.gz" \
    "${ARCHIVE_STAGING_DIR}/redis-data.tar.gz"
  acceptance_compose create db redis data-init >/dev/null
  acceptance_compose rm --force --stop data-init >/dev/null
  acceptance_compose run --rm --no-deps --user 0:0 --workdir / \
    --cap-add CHOWN --cap-add FOWNER \
    --entrypoint /bin/sh --volume "${ARCHIVE_STAGING_DIR}:/backup:ro,Z" data-init -ec \
    'find /data -mindepth 1 -print -quit | grep -q . && exit 80 || true; tar --numeric-owner -C / -xzf /backup/mergin-data.tar.gz'
  acceptance_compose run --rm --no-deps --user 0:0 \
    --entrypoint /bin/sh --volume "${ARCHIVE_STAGING_DIR}:/backup:ro,Z" redis -ec \
    'find /data -mindepth 1 -print -quit | grep -q . && exit 80 || true; tar --numeric-owner -C / -xzf /backup/redis-data.tar.gz'
  rm -f -- "${ARCHIVE_STAGING_DIR}/mergin-data.tar.gz" \
    "${ARCHIVE_STAGING_DIR}/redis-data.tar.gz"
  chmod 0700 "${ARCHIVE_STAGING_DIR}"

  acceptance_compose up --detach --wait --wait-timeout 180 db redis
  database_table_count="$(
    acceptance_compose exec --no-TTY db psql \
      --username "${MERGIN_ACCEPTANCE_DB_USER}" \
      --dbname "${MERGIN_ACCEPTANCE_DB_NAME}" --tuples-only --no-align \
      --command "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema');"
  )"
  [[ "${database_table_count}" == '0' ]] || \
    die 'restore database was not empty before pg_restore'
  acceptance_compose exec --no-TTY db pg_restore \
    --username "${MERGIN_ACCEPTANCE_DB_USER}" \
    --dbname "${MERGIN_ACCEPTANCE_DB_NAME}" \
    --no-owner --no-privileges --exit-on-error --single-transaction \
    <"${BACKUP_DIR}/mergin.pgcustom"

  acceptance_compose up --detach --wait --wait-timeout 180 --no-deps \
    server celery-worker celery-beat
  start_loopback_forwarder
  mkdir -m 0700 "${RESTORE_WORK_DIR}"
  MERGIN_ACCEPTANCE_URL="${HOST_BASE_URL}" \
  MERGIN_ACCEPTANCE_WORK_DIR="${RESTORE_WORK_DIR}" \
  MERGIN_ACCEPTANCE_REPORT_PATH="${REPORT_FILE}" \
  MERGIN_ACCEPTANCE_RESTORE_REPORT_PATH="${BACKUP_DIR}/acceptance-report.json" \
  MERGIN_ACCEPTANCE_SOURCE_COMMIT="${commit_sha}" \
  MERGIN_ACCEPTANCE_SOURCE_TREE="${commit_tree}" \
  MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256="${package_lock_sha256}" \
  node "${SCRIPT_DIR}/scripts/exercise.mjs"

  restored_sentinel="$(
    acceptance_compose exec --no-TTY redis redis-cli --raw GET \
      topomare:acceptance:restore-sentinel
  )"
  [[ "${restored_sentinel}" == "${redis_sentinel}" ]] || \
    die 'restored Redis checkpoint did not retain its exact sentinel'
  acceptance_compose exec --no-TTY server flask server check
  node --input-type=module - "${REPORT_FILE}" \
    "$(sha256sum "${BACKUP_DIR}/SHA256SUMS" | awk '{print $1}')" <<'NODE'
import { readFile, rename, writeFile } from "node:fs/promises";

const [reportPath, backupManifestSha256] = process.argv.slice(2);
const report = JSON.parse(await readFile(reportPath, "utf8"));
report.backupRestore = {
  schemaVersion: 1,
  quiescedServices: ["server", "celery-worker", "celery-beat"],
  backupManifestSha256,
  sourceVolumesDestroyedBeforeRestore: true,
  emptyDatabaseVerified: true,
  historicalProjectEvidenceVerified: true,
  redisCheckpointVerified: true,
};
const temporary = `${reportPath}.restore-verified`;
await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, {
  encoding: "utf8",
  flag: "wx",
  mode: 0o600,
});
await rename(temporary, reportPath);
NODE
  printf '%s\n' 'Mergin quiesced backup and empty-volume restore rehearsal passed.'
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

node --test "${SCRIPT_DIR}/tests/source-evidence-policy-test.mjs"
node "${SCRIPT_DIR}/tests/diagnostic-redaction-test.mjs"

for image in "${MERGIN_BACKEND_IMAGE}" "${MERGIN_POSTGRES_IMAGE}" "${MERGIN_REDIS_IMAGE}"; do
  docker image inspect "${image}" >/dev/null 2>&1 || \
    die "exact pinned image is not present locally: ${image}"
done

node "${SCRIPT_DIR}/tests/pinned-container-policy-test.mjs" "${ENV_FILE}"
acceptance_compose config --quiet

COMPOSE_STARTED=1
acceptance_compose up --detach --wait --wait-timeout 180
start_loopback_forwarder

MERGIN_ACCEPTANCE_URL="${HOST_BASE_URL}" \
MERGIN_ACCEPTANCE_WORK_DIR="${WORK_DIR}" \
MERGIN_ACCEPTANCE_REPORT_PATH="${REPORT_FILE}" \
MERGIN_ACCEPTANCE_SOURCE_COMMIT="${commit_sha}" \
MERGIN_ACCEPTANCE_SOURCE_TREE="${commit_tree}" \
MERGIN_ACCEPTANCE_SOURCE_PACKAGE_LOCK_SHA256="${package_lock_sha256}" \
node "${SCRIPT_DIR}/scripts/exercise.mjs"

acceptance_compose exec --no-TTY server flask server check

if [[ "${RESTORE_REHEARSAL}" == '1' ]]; then
  rehearse_backup_restore
fi

assert_checkout_unchanged ||
  die 'the source checkout changed while the acceptance snapshot was running'
node --input-type=module - \
  "${REPORT_FILE}" "${commit_sha}" "${commit_tree}" "${package_lock_sha256}" <<'NODE'
import { readFile, rename, writeFile } from "node:fs/promises";

const [reportPath, commit, tree, packageLockSha256] = process.argv.slice(2);
const report = JSON.parse(await readFile(reportPath, "utf8"));
if (
  report.source?.commit !== commit ||
  report.source?.tree !== tree ||
  report.source?.packageLockSha256 !== packageLockSha256 ||
  report.source?.immutablePrivateSnapshot !== true ||
  report.source?.checkoutReverifiedClean !== false
) {
  throw new Error("Mergin acceptance source attestation is incomplete");
}
report.source.checkoutReverifiedClean = true;
const temporary = `${reportPath}.source-attested`;
await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, {
  encoding: "utf8",
  flag: "wx",
  mode: 0o600,
});
await rename(temporary, reportPath);
NODE

printf '%s\n' \
  'Mergin CE isolated acceptance exercise passed.' \
  'This proves the native immutable-version/GeoPackage boundary; extractor and reconciliation tests remain separate.'
