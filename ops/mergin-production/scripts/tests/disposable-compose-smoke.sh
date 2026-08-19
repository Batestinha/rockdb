#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/topomare-mergin-production-smoke.XXXXXXXX)"
suffix="${test_root##*.}"
project_name="topomare-mergin-smoke-${suffix,,}"
platform_network="${project_name}-platform"
env_file="${test_root}/runtime.env"
secret_dir="${test_root}/secrets"
project_data="${test_root}/projects"
postgres_data="${test_root}/postgres"
redis_data="${test_root}/redis"
compose_started=0
network_created=0

cleanup() {
  local status=$?
  trap - EXIT
  if (( compose_started == 1 )); then
    docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
      --profile operator down --remove-orphans --timeout 10 >/dev/null 2>&1 || status=1
  fi
  if (( network_created == 1 )); then
    docker network rm "${platform_network}" >/dev/null 2>&1 || status=1
  fi
  case "${test_root}" in
    /tmp/topomare-mergin-production-smoke.*)
      sudo rm -rf -- "${test_root}" || status=1
      ;;
    *)
      printf 'refusing to remove unexpected smoke path: %s\n' "${test_root}" >&2
      status=1
      ;;
  esac
  exit "${status}"
}
trap cleanup EXIT

for command in curl docker node openssl sudo; do
  command -v "${command}" >/dev/null 2>&1 || {
    printf 'error: missing command: %s\n' "${command}" >&2
    exit 1
  }
done
docker compose version >/dev/null
sudo -n true >/dev/null

mkdir -m 0700 -- "${secret_dir}"
sudo install -d -o 901 -g 999 -m 0700 "${project_data}"
sudo install -d -o 999 -g 999 -m 0700 "${postgres_data}" "${redis_data}"

random_hex() { openssl rand -hex 32; }
database_password="$(random_hex)"
redis_password="$(random_hex)"
attachment_database_password="$(random_hex)"
printf '%s\n' "${database_password}" >"${secret_dir}/database-password.postgres"
cp -- "${secret_dir}/database-password.postgres" "${secret_dir}/database-password.backend"
printf '%s\n' "${redis_password}" >"${secret_dir}/redis-password.backend"
cp -- "${secret_dir}/redis-password.backend" "${secret_dir}/redis-password.redis"
printf 'user default on >%s ~* +@all\n' "${redis_password}" >"${secret_dir}/redis-users.acl"
for name in flask-secret bearer-salt email-salt password-salt; do
  random_hex >"${secret_dir}/${name}"
done
printf '%s\n' \
  'postgresql://topomare_mergin_worker:test-only-password@database:5432/topomare' \
  >"${secret_dir}/topomare-mergin-worker-database-url"
printf '%s\n' \
  "{\"login\":\"smoke-reader\",\"password\":\"$(random_hex)\"}" \
  >"${secret_dir}/reader-credential.json"
printf 'postgresql://topomare_mergin_attachment_worker:%s@database:5432/topomare\n' \
  "${attachment_database_password}" \
  >"${secret_dir}/attachment-worker-database-url"
printf '%s\n' \
  "{\"login\":\"smoke-attachment-reader\",\"password\":\"$(random_hex)\"}" \
  >"${secret_dir}/attachment-reader-credential.json"
random_hex >"${secret_dir}/mergin-import-gateway-token"
random_hex >"${secret_dir}/mergin-protected-promotion-gateway-token"
chmod 0600 "${secret_dir}"/*
sudo chown 999:999 \
  "${secret_dir}/database-password.postgres" \
  "${secret_dir}/redis-password.redis" \
  "${secret_dir}/redis-users.acl"
sudo chown 901:901 \
  "${secret_dir}/database-password.backend" \
  "${secret_dir}/flask-secret" \
  "${secret_dir}/bearer-salt" \
  "${secret_dir}/email-salt" \
  "${secret_dir}/password-salt" \
  "${secret_dir}/redis-password.backend"
sudo chown 10001:10001 \
  "${secret_dir}/topomare-mergin-worker-database-url" \
  "${secret_dir}/reader-credential.json"
sudo chown 10002:10002 \
  "${secret_dir}/attachment-worker-database-url" \
  "${secret_dir}/attachment-reader-credential.json" \
  "${secret_dir}/mergin-import-gateway-token" \
  "${secret_dir}/mergin-protected-promotion-gateway-token"

host_port="$(node --input-type=module -e '
  import net from "node:net";
  const server = net.createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (typeof address === "object" && address) process.stdout.write(String(address.port));
    server.close();
  });
')"

sed \
  -e "s/^COMPOSE_PROJECT_NAME=.*/COMPOSE_PROJECT_NAME=${project_name}/" \
  -e 's/@sha256:0\{64\}/@sha256:1111111111111111111111111111111111111111111111111111111111111111/' \
  -e 's|https://mergin.example.invalid|https://mergin.topomare.test|' \
  -e "s/^MERGIN_HTTP_LOOPBACK_PORT=.*/MERGIN_HTTP_LOOPBACK_PORT=${host_port}/" \
  -e "s|/var/lib/topomare/mergin/projects|${project_data}|" \
  -e "s|/var/lib/topomare/mergin/postgres|${postgres_data}|" \
  -e "s|/var/lib/topomare/mergin/redis|${redis_data}|" \
  -e "s|/etc/topomare/mergin/secrets|${secret_dir}|g" \
  -e "s/^TOPOMARE_PLATFORM_NETWORK=.*/TOPOMARE_PLATFORM_NETWORK=${platform_network}/" \
  "${runtime_dir}/.env.example" >"${env_file}"
chmod 0600 "${env_file}"

sudo env TOPOMARE_MERGIN_ENV_FILE="${env_file}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null
docker network create "${platform_network}" >/dev/null
network_created=1
compose_started=1

docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  run --rm --no-deps data-init
docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  up --detach --wait --wait-timeout 180 database redis
docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  --profile operator run --rm --no-deps init-db
docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  up --detach --wait --wait-timeout 180 server celery-worker celery-beat

config="$(curl --noproxy '*' --fail --silent --max-time 5 "http://127.0.0.1:${host_port}/config")"
node --input-type=module - "${config}" <<'NODE'
const config = JSON.parse(process.argv[2]);
if (config.server_type !== "ce" || config.version !== "2025.6.2" ||
    config.build_hash !== "8e650d6ba51695ba3071b0a7ed34e864e1773aa8" ||
    config.user_self_registration !== false) {
  throw new Error("production Compose smoke observed incompatible Mergin configuration");
}
NODE
docker compose --env-file "${env_file}" --file "${runtime_dir}/compose.yaml" \
  exec --no-TTY server /bin/sh /opt/topomare/backend-entrypoint.sh server-check

printf '%s\n' 'Mergin production Compose disposable smoke passed.'
