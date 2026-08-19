#!/usr/bin/env bash
set +x
set -Eeuo pipefail
umask 077
unset \
  BASH_ENV CDPATH ENV \
  GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_WORK_TREE \
  NODE_OPTIONS NODE_PATH \
  NPM_CONFIG_GLOBALCONFIG NPM_CONFIG_NODE_OPTIONS NPM_CONFIG_PREFIX \
  NPM_CONFIG_SCRIPT_SHELL NPM_CONFIG_USERCONFIG \
  TSX_TSCONFIG_PATH \
  npm_config_globalconfig npm_config_node_options npm_config_prefix \
  npm_config_script_shell npm_config_userconfig
export NPM_CONFIG_NODE_OPTIONS=''
export NPM_CONFIG_SCRIPT_SHELL=/bin/sh
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

die() {
  printf 'Mergin provisioning gate failed: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is missing: $1"
}

stage_one_test_root=''
stage_one_snapshot=''

cleanup_stage_one() {
  local status=$?
  trap - EXIT
  if [[ -d "${stage_one_snapshot}" && ! -L "${stage_one_snapshot}" ]]; then
    chmod --recursive u+w "${stage_one_snapshot}" || status=1
  fi
  case "${stage_one_test_root}" in
    /tmp/topomare-mergin-provisioning-gate.*)
      find "${stage_one_test_root}" -depth -delete || status=1
      ;;
    '') ;;
    *)
      printf 'refusing to remove unexpected gate path: %s\n' "${stage_one_test_root}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}

run_stage_one() {
  local checkout_script_dir checkout_root commit_sha commit_tree
  local dependency_link dependency_target npm_global_config npm_user_config
  local package_lock_sha256 stage_two_script

  for command in awk chmod dirname env find git mktemp npm realpath sha256sum stat tar; do
    require_command "${command}"
  done

  checkout_script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
  checkout_root="$(cd -- "${checkout_script_dir}/../../.." && pwd -P)"
  [[ "$(realpath --canonicalize-existing -- "${BASH_SOURCE[0]}")" == "${checkout_script_dir}/run.sh" ]] ||
    die 'the live gate wrapper path is not canonical'
  [[ "$(git -C "${checkout_root}" rev-parse --show-toplevel)" == "${checkout_root}" ]] ||
    die 'the live gate wrapper is not inside the exact checkout root'

  commit_sha="$(git -C "${checkout_root}" rev-parse --verify HEAD)"
  [[ "${commit_sha}" =~ ^[a-f0-9]{40}$ ]] || die 'could not resolve the exact commit SHA'
  commit_tree="$(git -C "${checkout_root}" rev-parse --verify "${commit_sha}^{tree}")"
  [[ "${commit_tree}" =~ ^[a-f0-9]{40}$ ]] || die 'could not resolve the exact commit tree'
  [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD)" == "${commit_sha}" ]] ||
    die 'the provisioning gate requires an exact clean checkout'

  stage_one_test_root="$(mktemp -d /tmp/topomare-mergin-provisioning-gate.XXXXXXXX)"
  stage_one_snapshot="${stage_one_test_root}/source"
  trap cleanup_stage_one EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  [[ -O "${stage_one_test_root}" && ! -L "${stage_one_test_root}" ]] &&
    [[ "$(stat -c '%a' "${stage_one_test_root}")" == '700' ]] ||
    die 'the private gate root has an invalid identity'
  mkdir -m 0700 -- \
    "${stage_one_snapshot}" \
    "${stage_one_test_root}/home" \
    "${stage_one_test_root}/tmp" \
    "${stage_one_test_root}/npm-cache" \
    "${stage_one_test_root}/npm-prefix"
  npm_user_config="${stage_one_test_root}/npm-user.conf"
  npm_global_config="${stage_one_test_root}/npm-global.conf"
  : >"${npm_user_config}"
  : >"${npm_global_config}"
  chmod 0400 "${npm_user_config}" "${npm_global_config}"
  export NPM_CONFIG_USERCONFIG="${npm_user_config}"
  export NPM_CONFIG_GLOBALCONFIG="${npm_global_config}"

  git -C "${checkout_root}" archive --format=tar "${commit_sha}" |
    tar --extract --same-permissions --file=- --directory="${stage_one_snapshot}"
  stage_two_script="${stage_one_snapshot}/ops/mergin-production/provisioning-gate/run.sh"
  [[ -f "${stage_two_script}" && ! -L "${stage_two_script}" && -x "${stage_two_script}" ]] ||
    die 'the archived stage-two gate wrapper is unavailable'
  [[ -f "${stage_one_snapshot}/package-lock.json" &&
    ! -L "${stage_one_snapshot}/package-lock.json" ]] ||
    die 'the archived package lock is unavailable'
  package_lock_sha256="$(sha256sum "${stage_one_snapshot}/package-lock.json" | awk '{print $1}')"
  [[ "${package_lock_sha256}" =~ ^[a-f0-9]{64}$ ]] ||
    die 'could not bind the dependency graph to the archived package lock'

  npm --prefix "${stage_one_snapshot}" ci \
    --offline --ignore-scripts --no-audit --no-fund
  (
    cd -- "${stage_one_snapshot}"
    ./node_modules/.bin/tsc -p packages/contracts/tsconfig.json --pretty false
  )
  [[ -f "${stage_one_snapshot}/packages/contracts/dist/index.js" &&
    ! -L "${stage_one_snapshot}/packages/contracts/dist/index.js" ]] ||
    die 'the archived contracts build did not materialize its locked runtime'
  npm --prefix "${stage_one_snapshot}" ls \
    --all --offline --ignore-scripts --json >/dev/null
  [[ "$(sha256sum "${stage_one_snapshot}/package-lock.json" | awk '{print $1}')" == "${package_lock_sha256}" ]] ||
    die 'offline dependency materialization changed the archived package lock'
  while IFS= read -r -d '' dependency_link; do
    dependency_target="$(realpath --canonicalize-existing -- "${dependency_link}")"
    case "${dependency_target}" in
      "${stage_one_snapshot}" | "${stage_one_snapshot}"/*) ;;
      *) die 'the offline dependency graph contains a link outside the archived snapshot' ;;
    esac
  done < <(find "${stage_one_snapshot}" -type l -print0)
  chmod --recursive a-w "${stage_one_snapshot}"
  [[ -z "$(find "${stage_one_snapshot}" ! -type l -perm /222 -print -quit)" ]] ||
    die 'the archived source and dependency graph remained writable'
  [[ -x "${stage_one_snapshot}/node_modules/.bin/tsx" ]] ||
    die 'offline dependency materialization did not install the locked TSX runtime'
  [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD)" == "${commit_sha}" ]] ||
    die 'the source checkout changed while preparing the immutable gate snapshot'

  exec env -i \
    HOME="${stage_one_test_root}/home" \
    LC_ALL=C \
    PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    TMPDIR="${stage_one_test_root}/tmp" \
    NPM_CONFIG_CACHE="${stage_one_test_root}/npm-cache" \
    NPM_CONFIG_NODE_OPTIONS='' \
    NPM_CONFIG_PREFIX="${stage_one_test_root}/npm-prefix" \
    NPM_CONFIG_SCRIPT_SHELL=/bin/sh \
    MERGIN_PROVISIONING_GATE_REPORT_PATH="${MERGIN_PROVISIONING_GATE_REPORT_PATH:-}" \
    TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE="${TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE:-}" \
    TOPOMARE_MERGIN_GATE_INTERNAL_STAGE='archived-v1' \
    TOPOMARE_MERGIN_GATE_STAGE_TEST_ROOT="${stage_one_test_root}" \
    TOPOMARE_MERGIN_GATE_STAGE_CHECKOUT_ROOT="${checkout_root}" \
    TOPOMARE_MERGIN_GATE_STAGE_COMMIT_SHA="${commit_sha}" \
    TOPOMARE_MERGIN_GATE_STAGE_COMMIT_TREE="${commit_tree}" \
    TOPOMARE_MERGIN_GATE_STAGE_NPM_GLOBALCONFIG="${npm_global_config}" \
    TOPOMARE_MERGIN_GATE_STAGE_NPM_USERCONFIG="${npm_user_config}" \
    TOPOMARE_MERGIN_GATE_STAGE_PACKAGE_LOCK_SHA256="${package_lock_sha256}" \
    "${stage_two_script}"
  die 'could not execute the archived stage-two gate wrapper'
}

internal_stage="${TOPOMARE_MERGIN_GATE_INTERNAL_STAGE:-}"
if [[ -z "${internal_stage}" ]]; then
  run_stage_one
fi
[[ "${internal_stage}" == 'archived-v1' ]] || die 'invalid provisioning gate stage'

test_root="${TOPOMARE_MERGIN_GATE_STAGE_TEST_ROOT:-}"
checkout_root="${TOPOMARE_MERGIN_GATE_STAGE_CHECKOUT_ROOT:-}"
commit_sha="${TOPOMARE_MERGIN_GATE_STAGE_COMMIT_SHA:-}"
commit_tree="${TOPOMARE_MERGIN_GATE_STAGE_COMMIT_TREE:-}"
npm_global_config="${TOPOMARE_MERGIN_GATE_STAGE_NPM_GLOBALCONFIG:-}"
npm_user_config="${TOPOMARE_MERGIN_GATE_STAGE_NPM_USERCONFIG:-}"
package_lock_sha256="${TOPOMARE_MERGIN_GATE_STAGE_PACKAGE_LOCK_SHA256:-}"
unset \
  TOPOMARE_MERGIN_GATE_INTERNAL_STAGE \
  TOPOMARE_MERGIN_GATE_STAGE_TEST_ROOT \
  TOPOMARE_MERGIN_GATE_STAGE_CHECKOUT_ROOT \
  TOPOMARE_MERGIN_GATE_STAGE_COMMIT_SHA \
  TOPOMARE_MERGIN_GATE_STAGE_COMMIT_TREE \
  TOPOMARE_MERGIN_GATE_STAGE_NPM_GLOBALCONFIG \
  TOPOMARE_MERGIN_GATE_STAGE_NPM_USERCONFIG \
  TOPOMARE_MERGIN_GATE_STAGE_PACKAGE_LOCK_SHA256

[[ "${test_root}" =~ ^/tmp/topomare-mergin-provisioning-gate\.[A-Za-z0-9]{8}$ ]] ||
  die 'the archived gate received an invalid private root'
[[ -d "${test_root}" && ! -L "${test_root}" && -O "${test_root}" ]] &&
  [[ "$(stat -c '%a' "${test_root}")" == '700' ]] ||
  die 'the archived gate private root has an invalid identity'
[[ "${npm_user_config}" == "${test_root}/npm-user.conf" ]] &&
  [[ "${npm_global_config}" == "${test_root}/npm-global.conf" ]] &&
  [[ "${npm_user_config}" != "${npm_global_config}" ]] ||
  die 'the archived gate received invalid npm config paths'
for npm_config_file in "${npm_user_config}" "${npm_global_config}"; do
  [[ -f "${npm_config_file}" && ! -L "${npm_config_file}" && -O "${npm_config_file}" ]] &&
    [[ "$(stat -c '%a' "${npm_config_file}")" == '400' ]] &&
    [[ ! -s "${npm_config_file}" ]] ||
    die 'the archived gate npm config identity is invalid'
done
export NPM_CONFIG_USERCONFIG="${npm_user_config}"
export NPM_CONFIG_GLOBALCONFIG="${npm_global_config}"
source_snapshot="${test_root}/source"
repo_root="${source_snapshot}"
script_dir="${repo_root}/ops/mergin-production/provisioning-gate"
[[ -d "${source_snapshot}" && ! -L "${source_snapshot}" && -O "${source_snapshot}" ]] ||
  die 'the archived gate source snapshot has an invalid identity'
[[ "$(realpath --canonicalize-existing -- "${BASH_SOURCE[0]}")" == "${script_dir}/run.sh" ]] ||
  die 'the archived gate cannot be invoked outside its exact private snapshot'
[[ "${checkout_root}" == /* && "${checkout_root}/" != "${test_root}/"* ]] ||
  die 'the archived gate received an invalid live checkout identity'
[[ "${commit_sha}" =~ ^[a-f0-9]{40}$ && "${commit_tree}" =~ ^[a-f0-9]{40}$ ]] ||
  die 'the archived gate received an invalid commit identity'

readonly backend_image='lutraconsulting/merginmaps-backend:2025.7.3@sha256:1d2982f32e14665814b254cc45caa467ef11b81f66368d0335279878c5263e40'
readonly mergin_postgres_image='postgres:14.18@sha256:90da0743e4ed7939b08e2945e0451401b4d7abd792530c7d3cc2da82ed534f08'
readonly redis_image='redis:6.2.17@sha256:3a2bd6da7a0ad2a1786539c1d340ff9bd8ba6c3214f41d585e29a905e0281909'
readonly resource_label='mergin-provisioning'

compose_file="${script_dir}/compose.yaml"
driver_file="${script_dir}/driver.mjs"
policy_test="${script_dir}/tests/policy-test.mjs"
publish_report="${script_dir}/publish-report.mjs"
tsx="${repo_root}/node_modules/.bin/tsx"
socat_pid=''
teardown_done=0
docker_scope_started=0

cleanup() {
  local status=$?
  trap - EXIT
  if (( docker_scope_started == 1 && teardown_done == 0 )) &&
    declare -F teardown_resources >/dev/null; then
    teardown_resources || status=1
  fi
  if [[ -d "${source_snapshot}" && ! -L "${source_snapshot}" ]]; then
    chmod --recursive u+w "${source_snapshot}" || status=1
  fi
  case "${test_root}" in
    /tmp/topomare-mergin-provisioning-gate.*)
      find "${test_root}" -depth -delete || status=1
      ;;
    *)
      printf 'refusing to remove unexpected gate path: %s\n' "${test_root}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

[[ "${package_lock_sha256}" =~ ^[a-f0-9]{64}$ ]] &&
  [[ -f "${repo_root}/package-lock.json" && ! -L "${repo_root}/package-lock.json" ]] &&
  [[ "$(sha256sum "${repo_root}/package-lock.json" | awk '{print $1}')" == "${package_lock_sha256}" ]] ||
  die 'the archived gate received an invalid package-lock identity'
[[ -z "$(find "${source_snapshot}" ! -type l -perm /222 -print -quit)" ]] ||
  die 'the archived gate source or dependency graph is writable'
while IFS= read -r -d '' dependency_link; do
  dependency_target="$(realpath --canonicalize-existing -- "${dependency_link}")"
  case "${dependency_target}" in
    "${source_snapshot}" | "${source_snapshot}"/*) ;;
    *) die 'the archived gate dependency graph contains an external link' ;;
  esac
done < <(find "${source_snapshot}" -type l -print0)
cd -- "${repo_root}"

for command in awk basename cmp cp curl dirname docker find git node npm openssl realpath sha256sum socat sudo stat; do
  require_command "${command}"
done
docker compose version >/dev/null 2>&1 || die 'Docker Compose v2 is required'
sudo -n true >/dev/null 2>&1 || die 'passwordless sudo is required for disposable service-owned secrets'

node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
[[ "${node_major}" =~ ^[0-9]+$ ]] && (( node_major >= 22 )) || die 'Node.js 22 or newer is required'
[[ -x "${tsx}" ]] || die 'snapshot-local tsx is unavailable after the locked offline install'

topomare_postgis_image="${TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE:-}"
[[ "${topomare_postgis_image}" =~ ^postgis/postgis:[A-Za-z0-9][A-Za-z0-9._-]*@sha256:[a-f0-9]{64}$ ]] ||
  die 'TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE must be an exact postgis/postgis:<tag>@sha256:<64 lowercase hex> reference'
[[ "${topomare_postgis_image}" != *@sha256:0000000000000000000000000000000000000000000000000000000000000000 ]] ||
  die 'TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE must not use the zero digest'

report_path="${MERGIN_PROVISIONING_GATE_REPORT_PATH:-}"
if [[ -n "${report_path}" ]]; then
  [[ "${report_path}" == /* ]] || die 'MERGIN_PROVISIONING_GATE_REPORT_PATH must be absolute'
  [[ ! -e "${report_path}" && ! -L "${report_path}" ]] ||
    die 'MERGIN_PROVISIONING_GATE_REPORT_PATH already exists; refusing to overwrite it'
  report_parent="$(dirname -- "${report_path}")"
  [[ -d "${report_parent}" && ! -L "${report_parent}" ]] ||
    die 'the report parent must be an existing non-symlink directory'
  report_parent="$(realpath --canonicalize-existing -- "${report_parent}")"
  case "${report_parent}/" in
    "${checkout_root}/"*) die 'the retained report must be outside the source checkout' ;;
  esac
  report_path="${report_parent}/$(basename -- "${report_path}")"
fi

suffix="${test_root##*.}"
suffix="${suffix,,}"
run_id="$(node --input-type=module -e 'import { randomUUID } from "node:crypto"; process.stdout.write(randomUUID())')"
compose_project_name="topomare-mergin-gate-${suffix}"
workspace_name="gate-${suffix}"
project_name="field-${suffix}"
provider_namespace="mergin-gate-${suffix}"
local_project_id="mergin-gate-${suffix}"
operator_login="gate-operator-${suffix}"
operator_email="${operator_login}@example.com"
service_id="$(node --input-type=module -e 'import { randomUUID } from "node:crypto"; process.stdout.write(randomUUID())')"
operator_user_id="$(node --input-type=module -e 'import { randomUUID } from "node:crypto"; process.stdout.write(randomUUID())')"
writer_user_id="$(node --input-type=module -e 'import { randomUUID } from "node:crypto"; process.stdout.write(randomUUID())')"
reader_user_id="$(node --input-type=module -e 'import { randomUUID } from "node:crypto"; process.stdout.write(randomUUID())')"
secret_dir="${test_root}/secrets"
manifest_dir="${test_root}/manifests"
evidence_dir="${test_root}/evidence"
env_file="${test_root}/gate.env"
report_file="${test_root}/report.json"

mkdir -m 0700 -- "${secret_dir}" "${manifest_dir}" "${evidence_dir}"

stop_forwarder() {
  if [[ "${socat_pid}" =~ ^[1-9][0-9]*$ ]]; then
    kill "${socat_pid}" >/dev/null 2>&1 || true
    wait "${socat_pid}" >/dev/null 2>&1 || true
  fi
  socat_pid=''
}

verify_container_labels() {
  local id="$1" labels
  labels="$(docker container inspect --format '{{index .Config.Labels "topomare.gate"}}|{{index .Config.Labels "topomare.gate.run"}}' "${id}")"
  [[ "${labels}" == "${resource_label}|${run_id}" ]]
}

verify_volume_labels() {
  local id="$1" labels
  labels="$(docker volume inspect --format '{{index .Labels "topomare.gate"}}|{{index .Labels "topomare.gate.run"}}' "${id}")"
  [[ "${labels}" == "${resource_label}|${run_id}" ]]
}

verify_network_labels() {
  local id="$1" labels
  labels="$(docker network inspect --format '{{index .Labels "topomare.gate"}}|{{index .Labels "topomare.gate.run"}}' "${id}")"
  [[ "${labels}" == "${resource_label}|${run_id}" ]]
}

teardown_resources() {
  local -a ids=()
  local id listing
  stop_forwarder

  listing="$(docker container ls --all --quiet \
    --filter "label=topomare.gate=${resource_label}" \
    --filter "label=topomare.gate.run=${run_id}")" || return 1
  if [[ -n "${listing}" ]]; then
    mapfile -t ids <<<"${listing}"
  fi
  for id in "${ids[@]}"; do
    [[ "${id}" =~ ^[a-f0-9]{12,64}$ ]] || return 1
    verify_container_labels "${id}" || return 1
    docker container rm --force "${id}" >/dev/null || return 1
  done

  ids=()
  listing="$(docker volume ls --quiet \
    --filter "label=topomare.gate=${resource_label}" \
    --filter "label=topomare.gate.run=${run_id}")" || return 1
  if [[ -n "${listing}" ]]; then
    mapfile -t ids <<<"${listing}"
  fi
  for id in "${ids[@]}"; do
    [[ -n "${id}" ]] || return 1
    verify_volume_labels "${id}" || return 1
    docker volume rm "${id}" >/dev/null || return 1
  done

  ids=()
  listing="$(docker network ls --quiet \
    --filter "label=topomare.gate=${resource_label}" \
    --filter "label=topomare.gate.run=${run_id}")" || return 1
  if [[ -n "${listing}" ]]; then
    mapfile -t ids <<<"${listing}"
  fi
  for id in "${ids[@]}"; do
    [[ "${id}" =~ ^[a-f0-9]{12,64}$ ]] || return 1
    verify_network_labels "${id}" || return 1
    docker network rm "${id}" >/dev/null || return 1
  done
  teardown_done=1
}

assert_checkout_unchanged() {
  [[ "$(git -C "${checkout_root}" rev-parse --show-toplevel)" == "${checkout_root}" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD)" == "${commit_sha}" ]] &&
    [[ "$(git -C "${checkout_root}" rev-parse --verify HEAD^{tree})" == "${commit_tree}" ]] &&
    [[ -z "$(git -C "${checkout_root}" status --porcelain --untracked-files=all)" ]]
}

random_hex() {
  openssl rand -hex 32
}

random_ce_password() {
  # Pinned CE validates password character classes in addition to entropy.
  printf 'Aa1!%s\n' "$(random_hex)"
}

ce_database_password="$(random_hex)"
redis_password="$(random_hex)"
flask_secret="$(random_hex)"
bearer_salt="$(random_hex)"
email_salt="$(random_hex)"
password_salt="$(random_hex)"
operator_password="$(random_ce_password)"
writer_password="$(random_ce_password)"
reader_password="$(random_ce_password)"
ce_audit_password="$(random_hex)"
topomare_owner_password="$(random_hex)"
topomare_runtime_password="$(random_hex)"
topomare_catalog_password="$(random_hex)"
topomare_worker_password="$(random_hex)"

printf '%s\n' "${ce_database_password}" >"${secret_dir}/ce-database-password.postgres"
cp -- "${secret_dir}/ce-database-password.postgres" "${secret_dir}/ce-database-password.backend"
printf '%s\n' "${redis_password}" >"${secret_dir}/redis-password.redis"
cp -- "${secret_dir}/redis-password.redis" "${secret_dir}/redis-password.backend"
printf 'user default on >%s ~* +@all\n' "${redis_password}" >"${secret_dir}/redis-users.acl"
printf '%s\n' "${flask_secret}" >"${secret_dir}/flask-secret"
printf '%s\n' "${bearer_salt}" >"${secret_dir}/bearer-salt"
printf '%s\n' "${email_salt}" >"${secret_dir}/email-salt"
printf '%s\n' "${password_salt}" >"${secret_dir}/password-salt"
printf '%s\n' "${operator_password}" >"${secret_dir}/operator-password.bootstrap"
printf '%s\n' "${topomare_owner_password}" >"${secret_dir}/topomare-owner-password.postgres"
printf '%s\n' "${topomare_runtime_password}" >"${secret_dir}/topomare-runtime-password"
printf '%s\n' "${topomare_catalog_password}" >"${secret_dir}/topomare-catalog-password"
printf '%s\n' "${topomare_worker_password}" >"${secret_dir}/topomare-worker-password"
chmod 0600 "${secret_dir}"/*

sudo chown 999:999 \
  "${secret_dir}/ce-database-password.postgres" \
  "${secret_dir}/redis-password.redis" \
  "${secret_dir}/redis-users.acl" \
  "${secret_dir}/topomare-owner-password.postgres"
sudo chown 901:901 \
  "${secret_dir}/ce-database-password.backend" \
  "${secret_dir}/redis-password.backend" \
  "${secret_dir}/flask-secret" \
  "${secret_dir}/bearer-salt" \
  "${secret_dir}/email-salt" \
  "${secret_dir}/password-salt" \
  "${secret_dir}/operator-password.bootstrap"

cat >"${env_file}" <<EOF
COMPOSE_PROJECT_NAME=${compose_project_name}
MERGIN_GATE_RUN_ID=${run_id}
MERGIN_GATE_BACKEND_IMAGE=${backend_image}
MERGIN_GATE_POSTGRES_IMAGE=${mergin_postgres_image}
MERGIN_GATE_REDIS_IMAGE=${redis_image}
TOPOMARE_MERGIN_GATE_POSTGIS_IMAGE=${topomare_postgis_image}
MERGIN_GATE_SERVICE_ID=${service_id}
MERGIN_GATE_WORKSPACE_NAME=${workspace_name}
MERGIN_GATE_OPERATOR_LOGIN=${operator_login}
MERGIN_GATE_OPERATOR_EMAIL=${operator_email}
MERGIN_GATE_DATABASE_PASSWORD_POSTGRES_FILE=${secret_dir}/ce-database-password.postgres
MERGIN_GATE_DATABASE_PASSWORD_BACKEND_FILE=${secret_dir}/ce-database-password.backend
MERGIN_GATE_REDIS_PASSWORD_REDIS_FILE=${secret_dir}/redis-password.redis
MERGIN_GATE_REDIS_PASSWORD_BACKEND_FILE=${secret_dir}/redis-password.backend
MERGIN_GATE_REDIS_ACL_FILE=${secret_dir}/redis-users.acl
MERGIN_GATE_FLASK_SECRET_FILE=${secret_dir}/flask-secret
MERGIN_GATE_BEARER_SALT_FILE=${secret_dir}/bearer-salt
MERGIN_GATE_EMAIL_SALT_FILE=${secret_dir}/email-salt
MERGIN_GATE_PASSWORD_SALT_FILE=${secret_dir}/password-salt
MERGIN_GATE_OPERATOR_PASSWORD_BOOTSTRAP_FILE=${secret_dir}/operator-password.bootstrap
TOPOMARE_MERGIN_GATE_OWNER_PASSWORD_POSTGRES_FILE=${secret_dir}/topomare-owner-password.postgres
EOF
chmod 0600 "${env_file}"

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

gate_compose() {
  docker compose --env-file "${env_file}" --file "${compose_file}" "$@"
}

for image in \
  "${backend_image}" "${mergin_postgres_image}" "${redis_image}" \
  "${topomare_postgis_image}"; do
  docker image inspect "${image}" >/dev/null 2>&1 || die "exact pinned image is not present locally: ${image}"
done

node --test "${policy_test}"
gate_compose config --quiet

docker_scope_started=1
gate_compose run --rm --no-deps data-init
gate_compose up --detach --wait --wait-timeout 180 database redis topomare-database
gate_compose run --rm --no-deps init-db
gate_compose run --rm --no-deps bootstrap-operator
gate_compose up --detach --wait --wait-timeout 180 --no-deps server celery-worker celery-beat

ce_database_id="$(gate_compose ps --quiet database)"
server_id="$(gate_compose ps --quiet server)"
topomare_database_id="$(gate_compose ps --quiet topomare-database)"
for id in "${ce_database_id}" "${server_id}" "${topomare_database_id}"; do
  [[ "${id}" =~ ^[a-f0-9]{64}$ ]] || die 'could not resolve an exact disposable container ID'
  verify_container_labels "${id}" || die 'a disposable container lacks the exact run labels'
done

ce_database_ip="$(docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${ce_database_id}")"
server_ip="$(docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${server_id}")"
topomare_database_ip="$(docker container inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "${topomare_database_id}")"
for address in "${ce_database_ip}" "${server_ip}" "${topomare_database_ip}"; do
  [[ "${address}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || die 'a disposable service has no exact internal IPv4 address'
done

{
  printf "\\set audit_password '%s'\n" "${ce_audit_password}"
  cat <<'SQL'
\set ON_ERROR_STOP on
BEGIN;
REVOKE ALL ON DATABASE mergin FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
CREATE ROLE topomare_mergin_auditor
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS
  PASSWORD :'audit_password';
ALTER ROLE topomare_mergin_auditor SET default_transaction_read_only = on;
GRANT CONNECT ON DATABASE mergin TO topomare_mergin_auditor;
GRANT USAGE ON SCHEMA public TO topomare_mergin_auditor;
GRANT SELECT (
  id, username, email, active, is_admin, inactive_since, registration_date
) ON TABLE public."user" TO topomare_mergin_auditor;
GRANT SELECT (
  id, name, workspace_id, creator_id, created, updated, latest_version, public,
  removed_at, removed_by, locked_until, storage_params
) ON TABLE public.project TO topomare_mergin_auditor;
GRANT SELECT (project_id, user_id, role)
  ON TABLE public.project_member TO topomare_mergin_auditor;
COMMIT;
SQL
} | docker container exec --interactive "${ce_database_id}" \
  psql --no-psqlrc --username mergin --dbname mergin --set=ON_ERROR_STOP=1 >/dev/null

fresh_topomare="$({
  printf '%s\n' \
    "SELECT (to_regnamespace('platform') IS NULL" \
    "  AND to_regnamespace('iam') IS NULL" \
    "  AND to_regnamespace('catalog') IS NULL" \
    "  AND to_regnamespace('rockdev') IS NULL" \
    "  AND to_regnamespace('audit') IS NULL)::text;"
} | docker container exec --interactive "${topomare_database_id}" \
  psql --no-psqlrc --username topomare_owner --dbname topomare \
    --tuples-only --no-align --set=ON_ERROR_STOP=1)"
[[ "${fresh_topomare}" == 'true' ]] || die 'Topomare database was not fresh before migration'

{
  printf '%s\n' \
    '\set ON_ERROR_STOP on' \
    'CREATE TEMP TABLE pg_temp.topomare_service_role_password_input (role_name name PRIMARY KEY, password text NOT NULL);' \
    '\copy pg_temp.topomare_service_role_password_input (role_name, password) FROM STDIN'
  printf 'topomare_runtime\t%s\n' "${topomare_runtime_password}"
  printf 'topomare_catalog_publisher\t%s\n' "${topomare_catalog_password}"
  printf 'topomare_mergin_worker\t%s\n' "${topomare_worker_password}"
  printf '%s\n' '\.'
  cat "${repo_root}/ops/platform-runtime/provision-service-database-roles.sql"
} | docker container exec --interactive "${topomare_database_id}" \
  psql --no-psqlrc --username topomare_owner --dbname topomare --set=ON_ERROR_STOP=1 >/dev/null

topomare_owner_url="postgresql://topomare_owner:${topomare_owner_password}@${topomare_database_ip}:5432/topomare"
TOPOMARE_DATABASE_URL="${topomare_owner_url}" npm run --silent db:migrate
TOPOMARE_DATABASE_URL="${topomare_owner_url}" npm run --silent db:verify

docker container exec --interactive "${topomare_database_id}" \
  psql --no-psqlrc --username topomare_owner --dbname topomare --set=ON_ERROR_STOP=1 \
  <"${repo_root}/ops/platform-runtime/provision-runtime-access.sql" >/dev/null

{
  printf "\\set operator_id '%s'\n" "${operator_user_id}"
  printf "\\set writer_id '%s'\n" "${writer_user_id}"
  printf "\\set reader_id '%s'\n" "${reader_user_id}"
  cat <<'SQL'
\set ON_ERROR_STOP on
BEGIN;
UPDATE iam.applications SET enabled = true WHERE key = 'rockdev';
INSERT INTO iam.principals (id, kind) VALUES
  (:'operator_id', 'USER'),
  (:'writer_id', 'USER'),
  (:'reader_id', 'USER');
INSERT INTO iam.users (id, status, display_name) VALUES
  (:'operator_id', 'ACTIVE', 'Disposable Mergin gate operator'),
  (:'writer_id', 'ACTIVE', 'Disposable Mergin gate writer'),
  (:'reader_id', 'ACTIVE', 'Disposable Mergin gate reader');
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT :'operator_id', role_row.id, 'mergin-provisioning-gate', :'operator_id'
FROM iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'admin';
INSERT INTO iam.role_grants (principal_id, role_id, source, created_by)
SELECT account.id, role_row.id, 'mergin-provisioning-gate', :'operator_id'
FROM (VALUES (:'writer_id'::uuid), (:'reader_id'::uuid)) AS account(id)
CROSS JOIN iam.roles AS role_row
WHERE role_row.application_key = 'rockdev' AND role_row.key = 'viewer';
COMMIT;
SQL
} | docker container exec --interactive "${topomare_database_id}" \
  psql --no-psqlrc --username topomare_owner --dbname topomare --set=ON_ERROR_STOP=1 >/dev/null

host_port="$(node --input-type=module -e '
  import net from "node:net";
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (typeof address === "object" && address !== null) process.stdout.write(String(address.port));
    server.close();
  });
')"
[[ "${host_port}" =~ ^[1-9][0-9]*$ ]] && (( host_port <= 65535 )) || die 'failed to allocate a loopback port'
gate_origin="http://127.0.0.1:${host_port}"
socat "TCP4-LISTEN:${host_port},bind=127.0.0.1,reuseaddr,fork" "TCP4:${server_ip}:5000" &
socat_pid=$!
ready=0
for ((attempt = 1; attempt <= 60; attempt++)); do
  if curl --noproxy '*' --fail --silent --output /dev/null --max-time 2 "${gate_origin}/config"; then
    ready=1
    break
  fi
  sleep 1
done
(( ready == 1 )) || die 'CE did not become reachable through the temporary loopback forwarder'

database_credential_file="${secret_dir}/topomare-owner-database.json"
worker_database_credential_file="${secret_dir}/topomare-worker-database.json"
ce_audit_database_credential_file="${secret_dir}/ce-audit-database.json"
operator_credential_file="${secret_dir}/operator.json"
writer_credential_file="${secret_dir}/writer.json"
reader_credential_file="${secret_dir}/reader.json"

printf '{"databaseUrl":"%s"}\n' "${topomare_owner_url}" >"${database_credential_file}"
printf '{"databaseUrl":"postgresql://topomare_mergin_worker:%s@%s:5432/topomare"}\n' \
  "${topomare_worker_password}" "${topomare_database_ip}" >"${worker_database_credential_file}"
printf '{"databaseUrl":"postgresql://topomare_mergin_auditor:%s@%s:5432/mergin","expectedDatabase":"mergin","expectedUser":"topomare_mergin_auditor","expectedServerAddress":"%s","expectedServerPort":5432}\n' \
  "${ce_audit_password}" "${ce_database_ip}" "${ce_database_ip}" >"${ce_audit_database_credential_file}"
printf '{"login":"%s","password":"%s"}\n' \
  "${operator_login}" "${operator_password}" >"${operator_credential_file}"
printf '{"password":"%s"}\n' "${writer_password}" >"${writer_credential_file}"
printf '{"password":"%s"}\n' "${reader_password}" >"${reader_credential_file}"
chmod 0600 \
  "${database_credential_file}" "${worker_database_credential_file}" \
  "${ce_audit_database_credential_file}" "${operator_credential_file}" \
  "${writer_credential_file}" "${reader_credential_file}"

export MERGIN_GATE_ORIGIN="${gate_origin}"
export MERGIN_GATE_PROVIDER_NAMESPACE="${provider_namespace}"
export MERGIN_GATE_WORKSPACE_NAME="${workspace_name}"
export MERGIN_GATE_PROJECT_NAME="${project_name}"
export MERGIN_GATE_LOCAL_PROJECT_ID="${local_project_id}"
export MERGIN_GATE_OPERATOR_TOPOMARE_USER_ID="${operator_user_id}"
export MERGIN_GATE_WRITER_TOPOMARE_USER_ID="${writer_user_id}"
export MERGIN_GATE_READER_TOPOMARE_USER_ID="${reader_user_id}"
export MERGIN_GATE_DATABASE_CREDENTIAL_FILE="${database_credential_file}"
export MERGIN_GATE_WORKER_DATABASE_CREDENTIAL_FILE="${worker_database_credential_file}"
export MERGIN_GATE_CE_AUDIT_DATABASE_CREDENTIAL_FILE="${ce_audit_database_credential_file}"
export MERGIN_GATE_OPERATOR_CREDENTIAL_FILE="${operator_credential_file}"
export MERGIN_GATE_WRITER_CREDENTIAL_FILE="${writer_credential_file}"
export MERGIN_GATE_READER_CREDENTIAL_FILE="${reader_credential_file}"

write_manifest() {
  local output_path="$1" reader_state="$2" membership_state="$3" project_state="$4"
  MANIFEST_OUTPUT_PATH="${output_path}" \
  MANIFEST_READER_STATE="${reader_state}" \
  MANIFEST_MEMBERSHIP_STATE="${membership_state}" \
  MANIFEST_PROJECT_STATE="${project_state}" \
  MANIFEST_ORIGIN="${gate_origin}" \
  MANIFEST_PROVIDER_NAMESPACE="${provider_namespace}" \
  MANIFEST_WORKSPACE_NAME="${workspace_name}" \
  MANIFEST_PROJECT_NAME="${project_name}" \
  MANIFEST_LOCAL_PROJECT_ID="${local_project_id}" \
  MANIFEST_OPERATOR_USER_ID="${operator_user_id}" \
  MANIFEST_WRITER_USER_ID="${writer_user_id}" \
  MANIFEST_READER_USER_ID="${reader_user_id}" \
  MANIFEST_DATABASE_CREDENTIAL_FILE="${database_credential_file}" \
  MANIFEST_CE_AUDIT_CREDENTIAL_FILE="${ce_audit_database_credential_file}" \
  MANIFEST_OPERATOR_CREDENTIAL_FILE="${operator_credential_file}" \
  MANIFEST_WRITER_CREDENTIAL_FILE="${writer_credential_file}" \
  MANIFEST_READER_CREDENTIAL_FILE="${reader_credential_file}" \
  node --input-type=module <<'NODE'
import { writeFileSync } from "node:fs";

const environment = process.env;
const readerDisabled = environment.MANIFEST_READER_STATE === "disabled";
const readerRevoked = environment.MANIFEST_MEMBERSHIP_STATE === "revoked";
const projectDisabled = environment.MANIFEST_PROJECT_STATE === "disabled";
const manifest = {
  schemaVersion: 1,
  providerNamespace: environment.MANIFEST_PROVIDER_NAMESPACE,
  merginOrigin: environment.MANIFEST_ORIGIN,
  databaseCredentialFile: environment.MANIFEST_DATABASE_CREDENTIAL_FILE,
  ceAuditDatabaseCredentialFile: environment.MANIFEST_CE_AUDIT_CREDENTIAL_FILE,
  operatorCredentialFile: environment.MANIFEST_OPERATOR_CREDENTIAL_FILE,
  operatorTopomareUserId: environment.MANIFEST_OPERATOR_USER_ID,
  workspaceName: environment.MANIFEST_WORKSPACE_NAME,
  accounts: [
    {
      topomareUserId: environment.MANIFEST_WRITER_USER_ID,
      credentialFile: environment.MANIFEST_WRITER_CREDENTIAL_FILE,
      credentialSecretRef: `secret://disposable-mergin-gate/${environment.MANIFEST_PROVIDER_NAMESPACE}/writer`,
      state: "active",
      disableReason: null,
    },
    {
      topomareUserId: environment.MANIFEST_READER_USER_ID,
      credentialFile: environment.MANIFEST_READER_CREDENTIAL_FILE,
      credentialSecretRef: `secret://disposable-mergin-gate/${environment.MANIFEST_PROVIDER_NAMESPACE}/reader`,
      state: readerDisabled ? "disabled" : "active",
      disableReason: readerDisabled ? "disposable gate reader account disabled" : null,
    },
  ],
  projects: [{
    localProjectId: environment.MANIFEST_LOCAL_PROJECT_ID,
    projectName: environment.MANIFEST_PROJECT_NAME,
    fieldSchemaVersion: "rockdev-field-v1",
    state: projectDisabled ? "disabled" : "active",
    disableReason: projectDisabled ? "disposable gate project intake disabled" : null,
    memberships: [
      {
        topomareUserId: environment.MANIFEST_WRITER_USER_ID,
        role: "writer",
        state: "active",
        revokeReason: null,
      },
      {
        topomareUserId: environment.MANIFEST_READER_USER_ID,
        role: "reader",
        state: readerRevoked ? "revoked" : "active",
        revokeReason: readerRevoked ? "disposable gate reader membership revoked" : null,
      },
    ],
  }],
};
writeFileSync(environment.MANIFEST_OUTPUT_PATH, `${JSON.stringify(manifest, null, 2)}\n`, {
  encoding: "utf8",
  flag: "wx",
  mode: 0o600,
});
NODE
}

active_manifest="${manifest_dir}/active.json"
revoked_manifest="${manifest_dir}/revoked.json"
disabled_account_manifest="${manifest_dir}/disabled-account.json"
disabled_project_manifest="${manifest_dir}/disabled-project.json"
write_manifest "${active_manifest}" active active active
write_manifest "${revoked_manifest}" active revoked active
write_manifest "${disabled_account_manifest}" disabled revoked active
write_manifest "${disabled_project_manifest}" disabled revoked disabled

validate_json_mode() {
  local path="$1" expected_mode="$2" expected_actions="$3"
  node --input-type=module - "${path}" "${expected_mode}" "${expected_actions}" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const [path, expectedMode, expectedActions] = process.argv.slice(2);
const value = JSON.parse(readFileSync(path, "utf8"));
assert.equal(value.schemaVersion, 1);
assert.equal(value.mode, expectedMode);
if (expectedActions === "empty") assert.deepEqual(value.actions, []);
if (expectedActions === "initial") {
  const accountIds = [
    process.env.MERGIN_GATE_WRITER_TOPOMARE_USER_ID,
    process.env.MERGIN_GATE_READER_TOPOMARE_USER_ID,
  ];
  const projectId = process.env.MERGIN_GATE_LOCAL_PROJECT_ID;
  const expected = [
    ...accountIds.flatMap((accountId) => [
      `upstream.account.create:${accountId}`,
      `database.account.project:${accountId}`,
      `upstream.membership.grant:${projectId}:${accountId}`,
      `database.membership.grant:${projectId}:${accountId}`,
    ]),
    `upstream.project.create:${projectId}`,
    `database.project.register:${projectId}`,
    `database.project.activate:${projectId}`,
  ].sort();
  assert.deepEqual(value.actions, expected);
}
NODE
}

run_driver() {
  local mode="$1" label="$2" partial
  partial="${evidence_dir}/${label}.json.partial"
  "${tsx}" "${driver_file}" "${mode}" >"${partial}"
  validate_json_mode "${partial}" "${mode}" any
  mv -- "${partial}" "${evidence_dir}/${label}.json"
  chmod 0600 "${evidence_dir}/${label}.json"
}

run_provision() {
  local manifest="$1" mode="$2" label="$3" expected_actions="${4:-any}"
  local partial="${evidence_dir}/${label}.json.partial"
  npm run --silent mergin:provision -- --manifest "${manifest}" "--${mode}" >"${partial}"
  validate_json_mode "${partial}" "${mode}" "${expected_actions}"
  mv -- "${partial}" "${evidence_dir}/${label}.json"
  chmod 0600 "${evidence_dir}/${label}.json"
}

capture_initial_counts() {
  local output_path="$1" partial
  partial="${output_path}.partial"
  docker container exec "${topomare_database_id}" \
    psql --no-psqlrc --username topomare_owner --dbname topomare \
      --tuples-only --no-align --set=ON_ERROR_STOP=1 \
      --set="provider_namespace=${provider_namespace}" \
      --set="local_project_id=${local_project_id}" \
      --command="SELECT json_build_object(
        'accounts', (SELECT count(*) FROM rockdev.mergin_account_projections WHERE provider_namespace = :'provider_namespace'),
        'projects', (SELECT count(*) FROM rockdev.mergin_projects WHERE provider_namespace = :'provider_namespace'),
        'memberships', (SELECT count(*) FROM rockdev.mergin_project_memberships WHERE project_id = :'local_project_id'),
        'audits', (SELECT count(*) FROM audit.events WHERE action = ANY(ARRAY[
          'rockdev.mergin.account.disabled',
          'rockdev.mergin.account.provisioned',
          'rockdev.mergin.membership.granted',
          'rockdev.mergin.membership.revoked',
          'rockdev.mergin.project.activated',
          'rockdev.mergin.project.disabled',
          'rockdev.mergin.project.registered'
        ]::text[]))
      );" >"${partial}"
  node --input-type=module - "${partial}" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const value = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.deepEqual(value, { accounts: 2, projects: 1, memberships: 2, audits: 6 });
NODE
  mv -- "${partial}" "${output_path}"
  chmod 0600 "${output_path}"
}

run_driver preflight 00-preflight
run_provision "${active_manifest}" dry-run 10-active-dry-run initial
run_provision "${active_manifest}" apply 11-active-apply initial
run_provision "${active_manifest}" check 12-active-check empty
capture_initial_counts "${evidence_dir}/13-idempotency-before.json"
run_provision "${active_manifest}" apply 14-idempotent-apply empty
capture_initial_counts "${evidence_dir}/15-idempotency-after.json"
cmp --silent "${evidence_dir}/13-idempotency-before.json" "${evidence_dir}/15-idempotency-after.json" ||
  die 'idempotent apply changed account, project, membership, or audit counts'

run_driver baseline-poll 20-baseline-poll
run_driver access 30-access

run_provision "${revoked_manifest}" dry-run 40-revoked-dry-run
run_provision "${revoked_manifest}" apply 41-revoked-apply
run_provision "${revoked_manifest}" check 42-revoked-check empty
run_driver revoked 43-revoked-access

run_provision "${disabled_account_manifest}" dry-run 50-disabled-account-dry-run
run_provision "${disabled_account_manifest}" apply 51-disabled-account-apply
run_provision "${disabled_account_manifest}" check 52-disabled-account-check empty
run_driver disabled-account 53-disabled-account-access

run_provision "${disabled_project_manifest}" dry-run 60-disabled-project-dry-run
run_provision "${disabled_project_manifest}" apply 61-disabled-project-apply
run_provision "${disabled_project_manifest}" check 62-disabled-project-check empty
run_driver disabled-project 63-disabled-project-poll
run_provision "${disabled_project_manifest}" check 70-final-check empty
run_driver final 80-final

teardown_resources

node --input-type=module - \
  "${evidence_dir}" "${commit_sha}" "${commit_tree}" "${package_lock_sha256}" "${run_id}" \
  "${backend_image}" "${mergin_postgres_image}" "${redis_image}" \
  "${topomare_postgis_image}" "${provider_namespace}" "${workspace_name}" \
  "${local_project_id}" >"${report_file}.partial" <<'NODE'
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

const [
  evidenceDirectory, commit, tree, packageLockSha256, runId, backend, merginPostgres,
  redis, topomarePostgis, providerNamespace, workspaceName, localProjectId,
] = process.argv.slice(2);
const evidence = {};
for (const name of readdirSync(evidenceDirectory).filter((entry) => entry.endsWith(".json")).sort()) {
  evidence[basename(name, ".json")] = JSON.parse(readFileSync(join(evidenceDirectory, name), "utf8"));
}
process.stdout.write(`${JSON.stringify({
  schemaVersion: 1,
  commit,
  source: {
    tree,
    packageLockSha256,
    immutablePrivateSnapshot: true,
    dependencyGraphVerified: true,
    checkoutReverifiedClean: true,
  },
  runId,
  images: { backend, merginPostgres, redis, topomarePostgis },
  scope: { providerNamespace, workspaceName, localProjectId },
  isolation: { internalDockerNetwork: true, publishedHostPorts: 0, temporaryLoopbackForwarder: true },
  cleanup: { labeledContainersRemoved: true, labeledVolumesRemoved: true, labeledNetworkRemoved: true },
  evidence,
}, null, 2)}\n`);
NODE
assert_checkout_unchanged || die 'the source checkout changed before final gate attestation'
mv -- "${report_file}.partial" "${report_file}"
chmod 0600 "${report_file}"
report_sha256="$(sha256sum "${report_file}" | awk '{print $1}')"

if [[ -n "${report_path}" ]]; then
  node "${publish_report}" "${report_file}" "${report_path}"
  printf 'retained provisioning gate report: %s\n' "${report_path}"
fi

printf '%s\n' \
  'Mergin cross-authority provisioning gate passed.' \
  "report sha256: ${report_sha256}"
