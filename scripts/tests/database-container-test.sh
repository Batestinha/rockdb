#!/usr/bin/env bash
set -Eeuo pipefail

repository_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
test_id="${BASHPID}-$(date +%s)"
image="rockdb-database-contract:${test_id}"
container="rockdb-database-contract-${test_id}"
volume="rockdb-database-contract-${test_id}"
foreign_volume="rockdb-database-foreign-${test_id}"
network="rockdb-database-contract-${test_id}"
private_root=$(mktemp -d)
postgis_image=${ROCKDB_TEST_POSTGIS_IMAGE:-docker.io/library/postgres@sha256:f1c3376c26f2609ab9f29f71f824103fe2fcd8ee0346485cb6122a4f93df6f94}

cleanup() {
  docker rm -f -- "${container}" >/dev/null 2>&1 || true
  docker volume rm -- "${volume}" "${foreign_volume}" >/dev/null 2>&1 || true
  docker network rm -- "${network}" >/dev/null 2>&1 || true
  docker image rm -- "${image}" >/dev/null 2>&1 || true
  find "${private_root}" -depth -delete 2>/dev/null || true
}
trap cleanup EXIT

declare -A passwords=(
  [bootstrap]=RockDBBootstrapPassword_0123456789abcdef
  [migrator]=RockDBMigratorPassword_0123456789abcdef
  [api]=RockDBApiPassword_0123456789abcdefghijk
  [publisher]=RockDBPublisherPassword_0123456789abcd
  [reconciliation]=RockDBReconcilePassword_0123456789abcd
)
for name in "${!passwords[@]}"; do
  printf '%s' "${passwords[${name}]}" >"${private_root}/${name}"
  chmod 0444 "${private_root}/${name}"
done

docker build --file "${repository_root}/ops/images/Dockerfile.database" \
  --build-arg "ROCKDB_POSTGIS_IMAGE=${postgis_image}" --tag "${image}" "${repository_root}"
docker volume create "${volume}" >/dev/null
docker volume create "${foreign_volume}" >/dev/null
# Provision only these newly created disposable volumes; the database itself
# starts as the same 999:999 identity used by the production host contract.
docker run --rm --user 0:0 --network none --read-only --cap-drop ALL \
  --memory 128m --memory-swap 128m --cpus 0.5 --pids-limit 32 \
  --cap-add CHOWN --cap-add FOWNER --security-opt no-new-privileges --entrypoint /bin/sh \
  --mount "type=volume,src=${volume},dst=/database,volume-nocopy" \
  --mount "type=volume,src=${foreign_volume},dst=/foreign,volume-nocopy" \
  "${image}" -euc 'chmod 0700 /database /foreign; chown 999:999 /database /foreign'
# A regular disposable bridge is used only so the host-side migration tools can
# reach a random loopback port. The production Compose database network remains
# internal and PostgreSQL has no published port there.
docker network create "${network}" >/dev/null

docker run -d --name "${container}" --network "${network}" \
  --memory 384m --memory-swap 512m --cpus 0.5 --pids-limit 96 --shm-size 64m \
  --user 999:999 --read-only --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /var/run/postgresql:rw,nosuid,nodev,size=16m,uid=999,gid=999 \
  --tmpfs /tmp:rw,nosuid,nodev,size=32m,uid=999,gid=999 \
  --publish 127.0.0.1::5432 \
  --mount "type=volume,src=${volume},dst=/var/lib/postgresql/data,volume-nocopy" \
  --volume "${private_root}/bootstrap:/run/secrets/bootstrap:ro,Z" \
  --volume "${private_root}/migrator:/run/secrets/migrator:ro,Z" \
  --volume "${private_root}/api:/run/secrets/api:ro,Z" \
  --volume "${private_root}/publisher:/run/secrets/publisher:ro,Z" \
  --volume "${private_root}/reconciliation:/run/secrets/reconciliation:ro,Z" \
  --env POSTGRES_DB=rockdb --env POSTGRES_USER=rockdb_bootstrap \
  --env POSTGRES_PASSWORD_FILE=/run/secrets/bootstrap \
  --env ROCKDB_MIGRATOR_PASSWORD_FILE=/run/secrets/migrator \
  --env ROCKDB_API_PASSWORD_FILE=/run/secrets/api \
  --env ROCKDB_PUBLISHER_PASSWORD_FILE=/run/secrets/publisher \
  --env ROCKDB_RECONCILIATION_PASSWORD_FILE=/run/secrets/reconciliation \
  "${image}" >/dev/null

for _ in $(seq 1 60); do
  if docker exec "${container}" pg_isready -h 127.0.0.1 -U rockdb_bootstrap -d rockdb >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "${container}" pg_isready -h 127.0.0.1 -U rockdb_bootstrap -d rockdb >/dev/null
[[ $(docker image inspect --format '{{.Config.User}}' "${image}") == 999:999 ]]
docker exec "${container}" /bin/sh -ec 'test "$(id -u)" = 999; test "$(id -g)" = 999; test ! -e /usr/local/bin/gosu'
if docker run --rm --user 0:0 --network none --read-only --cap-drop ALL \
  --memory 64m --memory-swap 64m --cpus 0.5 --pids-limit 16 \
  --security-opt no-new-privileges \
  "${image}" postgres --version >"${private_root}/root.out" 2>"${private_root}/root.err"; then
  printf 'root database execution was accepted\n' >&2
  exit 1
fi
grep -F 'requires UID and GID 999' "${private_root}/root.err" >/dev/null

published_port=$(docker port "${container}" 5432/tcp)
published_port=${published_port##*:}
ROCKDB_MIGRATOR_DATABASE_URL="postgresql://rockdb_migrator:${passwords[migrator]}@127.0.0.1:${published_port}/rockdb" \
  npm --prefix "${repository_root}" run db:migrate
ROCKDB_MIGRATOR_DATABASE_URL="postgresql://rockdb_migrator:${passwords[migrator]}@127.0.0.1:${published_port}/rockdb" \
  npm --prefix "${repository_root}" run db:verify

docker exec -i -e PGPASSWORD="${passwords[bootstrap]}" "${container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb <<'SQL'
SELECT 1 / CASE WHEN count(*) = 4 THEN 1 ELSE 0 END
  FROM pg_extension WHERE extname IN ('postgis', 'pgcrypto', 'pg_trgm', 'unaccent');
SELECT 1 / CASE WHEN count(*) = 3 THEN 1 ELSE 0 END
  FROM pg_roles
 WHERE rolname IN ('rockdb_api_read', 'rockdb_api_write', 'rockdb_reconciliation')
   AND NOT rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
   AND NOT rolreplication AND NOT rolbypassrls;
SELECT 1 / CASE WHEN count(*) = 4 THEN 1 ELSE 0 END
  FROM pg_roles
 WHERE rolname IN ('rockdb_migrator', 'rockdb_api', 'rockdb_publisher', 'rockdb_reconciliation_worker')
   AND rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole
   AND NOT rolreplication AND NOT rolbypassrls;
SQL

docker restart "${container}" >/dev/null
for _ in $(seq 1 30); do
  if docker exec "${container}" pg_isready -h 127.0.0.1 -U rockdb_bootstrap -d rockdb >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
docker exec "${container}" test "$(docker exec "${container}" cat /var/lib/postgresql/data/.rockdb-initialized)" = ROCKDB_POSTGRES_INITIALIZED_V1

docker run --rm --entrypoint /bin/sh --mount "type=volume,src=${foreign_volume},dst=/foreign" \
  "${image}" -euc 'printf 17 > /foreign/PG_VERSION'
if docker run --rm --mount "type=volume,src=${foreign_volume},dst=/var/lib/postgresql/data,volume-nocopy" \
  "${image}" postgres >"${private_root}/foreign.out" 2>"${private_root}/foreign.err"; then
  printf 'foreign RockDB database volume was accepted\n' >&2
  exit 1
fi
grep -F 'marker absent' "${private_root}/foreign.err" >/dev/null

printf 'RockDB self-contained database contract passed\n'
