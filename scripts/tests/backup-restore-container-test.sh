#!/usr/bin/env bash
set -Eeuo pipefail
trap 'printf "backup/restore rehearsal failed at line %s\n" "${LINENO}" >&2' ERR

repository_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
test_id="${BASHPID}-$(date +%s)"
image="rockdb-backup-restore-contract:${test_id}"
source_container="rockdb-backup-source-${test_id}"
target_container="rockdb-backup-target-${test_id}"
network="rockdb-backup-contract-${test_id}"
source_database_volume="rockdb-backup-source-database-${test_id}"
target_database_volume="rockdb-backup-target-database-${test_id}"
source_media_volume="rockdb-backup-source-media-${test_id}"
target_media_volume="rockdb-backup-target-media-${test_id}"
database_backup_volume="rockdb-backup-database-archive-${test_id}"
media_backup_volume="rockdb-backup-media-archive-${test_id}"
epoch=00000000-0000-4000-8000-000000000001
private_root=$(mktemp -d)
postgis_image=${ROCKDB_TEST_POSTGIS_IMAGE:-docker.io/library/postgres@sha256:f1c3376c26f2609ab9f29f71f824103fe2fcd8ee0346485cb6122a4f93df6f94}

cleanup() {
  docker rm -f -- "${source_container}" "${target_container}" >/dev/null 2>&1 || true
  docker volume rm -- "${source_database_volume}" "${target_database_volume}" \
    "${source_media_volume}" "${target_media_volume}" "${database_backup_volume}" \
    "${media_backup_volume}" >/dev/null 2>&1 || true
  docker network rm -- "${network}" >/dev/null 2>&1 || true
  docker image rm -- "${image}" >/dev/null 2>&1 || true
  find "${private_root}" -depth -delete 2>/dev/null || true
}
trap cleanup EXIT

declare -A passwords=(
  [bootstrap]=RockDBBackupBootstrap_0123456789abcdef
  [migrator]=RockDBBackupMigrator_0123456789abcdefg
  [api]=RockDBBackupApi_0123456789abcdefghijkl
  [publisher]=RockDBBackupPublisher_0123456789abcdef
  [reconciliation]=RockDBBackupReconcile_0123456789abcdef
)
for name in "${!passwords[@]}"; do
  printf '%s' "${passwords[${name}]}" >"${private_root}/${name}"
  chmod 0444 "${private_root}/${name}"
done

docker build --file "${repository_root}/ops/images/Dockerfile.database" \
  --build-arg "ROCKDB_POSTGIS_IMAGE=${postgis_image}" --tag "${image}" "${repository_root}"
for volume in "${source_database_volume}" "${target_database_volume}" \
  "${source_media_volume}" "${target_media_volume}" "${database_backup_volume}" \
  "${media_backup_volume}"; do
  docker volume create "${volume}" >/dev/null
done
network_create=(docker network create)
if [[ -n ${ROCKDB_TEST_NETWORK_SUBNET-} ]]; then
  network_create+=(--subnet "${ROCKDB_TEST_NETWORK_SUBNET}")
fi
"${network_create[@]}" "${network}" >/dev/null

docker run --rm --user 0:0 --network none --read-only --cap-drop ALL \
  --memory 128m --memory-swap 128m --cpus 0.5 --pids-limit 32 \
  --cap-add CHOWN --cap-add FOWNER --security-opt no-new-privileges --entrypoint /bin/sh \
  --mount "type=volume,src=${source_database_volume},dst=/source-database,volume-nocopy" \
  --mount "type=volume,src=${target_database_volume},dst=/target-database,volume-nocopy" \
  --mount "type=volume,src=${source_media_volume},dst=/source-media,volume-nocopy" \
  --mount "type=volume,src=${target_media_volume},dst=/target-media,volume-nocopy" \
  --mount "type=volume,src=${database_backup_volume},dst=/database-backups,volume-nocopy" \
  --mount "type=volume,src=${media_backup_volume},dst=/media-backups,volume-nocopy" \
  "${image}" -euc 'chmod 0700 /source-database /target-database; chown 999:999 /source-database /target-database /database-backups; chown 62011:62011 /source-media /target-media /media-backups'

start_database() {
  local container=$1 volume=$2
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
}

wait_for_database() {
  local container=$1
  for _ in $(seq 1 90); do
    if docker logs "${container}" 2>&1 | grep -F 'PostgreSQL init process complete; ready for start up.' >/dev/null &&
      docker exec "${container}" pg_isready -h 127.0.0.1 -U rockdb_bootstrap -d rockdb >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  docker logs "${container}" >&2
  return 1
}

start_database "${source_container}" "${source_database_volume}"
wait_for_database "${source_container}"
source_port=$(docker port "${source_container}" 5432/tcp)
source_port=${source_port##*:}
ROCKDB_MIGRATOR_DATABASE_URL="postgresql://rockdb_migrator:${passwords[migrator]}@127.0.0.1:${source_port}/rockdb" \
  npm --prefix "${repository_root}" run db:migrate

docker exec -i -e PGPASSWORD="${passwords[bootstrap]}" "${source_container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb <<'SQL'
SET ROLE rockdb_migrator;
CREATE TABLE rockdb.restore_rehearsal_probe (
  probe_id integer PRIMARY KEY,
  expected_value text NOT NULL
);
CREATE TABLE catalog.restore_rehearsal_catalog_probe (
  probe_id integer PRIMARY KEY,
  expected_value text NOT NULL
);
CREATE TABLE audit.restore_rehearsal_audit_probe (
  probe_id integer PRIMARY KEY,
  expected_value text NOT NULL
);
INSERT INTO rockdb.restore_rehearsal_probe VALUES (1, 'coordinated-epoch');
INSERT INTO catalog.restore_rehearsal_catalog_probe VALUES (1, 'canonical-catalog');
INSERT INTO audit.restore_rehearsal_audit_probe VALUES (1, 'immutable-audit');
SQL
docker exec -e PGPASSWORD="${passwords[bootstrap]}" "${source_container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb \
  --tuples-only --no-align --command \
  "SELECT expected_value FROM rockdb.restore_rehearsal_probe WHERE probe_id = 1" | \
  grep -Fx coordinated-epoch >/dev/null
docker run --rm --user 62011:62011 --entrypoint /bin/sh \
  --mount "type=volume,src=${source_media_volume},dst=/media,volume-nocopy" \
  "${image}" -euc 'mkdir -p /media/objects; printf coordinated-media > /media/objects/probe.bin'

backup_database=(docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --network "${network}" --user 999:999 --entrypoint /usr/local/bin/rockdb-backup-restore \
  --env "ROCKDB_BACKUP_EPOCH_ID=${epoch}" --env "ROCKDB_DATABASE_HOST=${source_container}" \
  --volume "${private_root}/bootstrap:/run/secrets/rockdb-bootstrap-password:ro,Z" \
  --mount "type=volume,src=${database_backup_volume},dst=/var/lib/rockdb/database-backups,volume-nocopy" \
  "${image}" backup-database)
"${backup_database[@]}"
docker run --rm --user 999:999 --entrypoint /bin/sh \
  --mount "type=volume,src=${database_backup_volume},dst=/backups,readonly,volume-nocopy" \
  "${image}" -euc \
  "pg_restore --list /backups/database-${epoch}.dump | grep -F restore_rehearsal_probe >/dev/null &&
   pg_restore --list /backups/database-${epoch}.dump | grep -F restore_rehearsal_catalog_probe >/dev/null &&
   pg_restore --list /backups/database-${epoch}.dump | grep -F restore_rehearsal_audit_probe >/dev/null"
if "${backup_database[@]}" >"${private_root}/overwrite.out" 2>"${private_root}/overwrite.err"; then
  printf 'database backup overwrote an existing epoch\n' >&2
  exit 1
fi
grep -F 'refusing to overwrite' "${private_root}/overwrite.err" >/dev/null

docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --network none --user 62011:62011 --entrypoint /usr/local/bin/rockdb-backup-restore \
  --env "ROCKDB_BACKUP_EPOCH_ID=${epoch}" \
  --mount "type=volume,src=${source_media_volume},dst=/var/lib/rockdb/catalog-media,readonly,volume-nocopy" \
  --mount "type=volume,src=${media_backup_volume},dst=/var/lib/rockdb/media-backups,volume-nocopy" \
  "${image}" backup-media

docker rm -f "${source_container}" >/dev/null
start_database "${target_container}" "${target_database_volume}"
wait_for_database "${target_container}"

restore_database=(docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --network "${network}" --user 999:999 --entrypoint /usr/local/bin/rockdb-backup-restore \
  --env "ROCKDB_BACKUP_EPOCH_ID=${epoch}" --env "ROCKDB_DATABASE_HOST=${target_container}" \
  --volume "${private_root}/bootstrap:/run/secrets/rockdb-bootstrap-password:ro,Z" \
  --mount "type=volume,src=${database_backup_volume},dst=/var/lib/rockdb/database-backups,readonly,volume-nocopy" \
  "${image}" restore-database)
if ! "${restore_database[@]}" >"${private_root}/restore.out" \
  2>"${private_root}/restore.err"; then
  cat "${private_root}/restore.err" >&2
  exit 1
fi
if "${restore_database[@]}" >"${private_root}/second-restore.out" \
  2>"${private_root}/second-restore.err"; then
  printf 'database restore accepted a non-empty target\n' >&2
  exit 1
fi
grep -F 'already contains the RockDB migration ledger' "${private_root}/second-restore.err" >/dev/null

restore_media=(docker run --rm --read-only --cap-drop ALL --security-opt no-new-privileges \
  --network none --user 62011:62011 --entrypoint /usr/local/bin/rockdb-backup-restore \
  --env "ROCKDB_BACKUP_EPOCH_ID=${epoch}" \
  --mount "type=volume,src=${target_media_volume},dst=/var/lib/rockdb/catalog-media,volume-nocopy" \
  --mount "type=volume,src=${media_backup_volume},dst=/var/lib/rockdb/media-backups,readonly,volume-nocopy" \
  "${image}" restore-media)
"${restore_media[@]}"
if "${restore_media[@]}" >"${private_root}/second-media-restore.out" \
  2>"${private_root}/second-media-restore.err"; then
  printf 'media restore accepted a non-empty target\n' >&2
  exit 1
fi
grep -F 'media restore target must be an empty directory' \
  "${private_root}/second-media-restore.err" >/dev/null

target_port=$(docker port "${target_container}" 5432/tcp)
target_port=${target_port##*:}
ROCKDB_MIGRATOR_DATABASE_URL="postgresql://rockdb_migrator:${passwords[migrator]}@127.0.0.1:${target_port}/rockdb" \
  npm --prefix "${repository_root}" run db:verify
docker exec -e PGPASSWORD="${passwords[bootstrap]}" "${target_container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb \
  --tuples-only --no-align --command \
  "SELECT expected_value FROM rockdb.restore_rehearsal_probe WHERE probe_id = 1" | \
  grep -Fx coordinated-epoch >/dev/null
docker exec -e PGPASSWORD="${passwords[bootstrap]}" "${target_container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb \
  --tuples-only --no-align --command \
  "SELECT expected_value FROM catalog.restore_rehearsal_catalog_probe WHERE probe_id = 1" | \
  grep -Fx canonical-catalog >/dev/null
docker exec -e PGPASSWORD="${passwords[bootstrap]}" "${target_container}" \
  psql --set=ON_ERROR_STOP=1 --username rockdb_bootstrap --dbname rockdb \
  --tuples-only --no-align --command \
  "SELECT expected_value FROM audit.restore_rehearsal_audit_probe WHERE probe_id = 1" | \
  grep -Fx immutable-audit >/dev/null
docker run --rm --user 62011:62011 --entrypoint /bin/sh \
  --mount "type=volume,src=${target_media_volume},dst=/media,readonly,volume-nocopy" \
  "${image}" -euc 'test "$(cat /media/objects/probe.bin)" = coordinated-media'

printf 'RockDB coordinated backup/restore rehearsal passed\n'
