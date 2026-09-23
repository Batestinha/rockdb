#!/usr/bin/env bash
set -Eeuo pipefail
task_repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
task_root=${ROCKDB_RESTORE_TEST_ARTIFACT_ROOT:?Set an absolute writable artifact directory for this disposable fixture}
[[ $task_root = /* ]] || { echo 'Artifact directory must be absolute' >&2; exit 2; }
mkdir -p "$task_root"
task_image=${ROCKDB_TEST_DATABASE_IMAGE:?Set the exact rebuilt owner database image digest or immutable local image ID}
[[ $task_image =~ ^([^[:space:]]+@)?sha256:[a-f0-9]{64}$ ]] || { echo 'Owner database image must be immutable' >&2; exit 2; }
task_engine=(docker)
task_pg=rockdb-source-restore-pg-$$
task_node=rockdb-source-restore-node-$$
task_network=rockdb-source-restore-$$
task_epoch=16000000-0000-4000-8000-000000000001
task_artifacts=$task_root/archive
exec 9>"${ROCKDB_TEST_LOCK_FILE:-$task_root/test-lane.lock}"
flock -w 900 9
cleanup() {
  "${task_engine[@]}" logs "$task_pg" >"$task_root/rockdb-pg16-last-server.log" 2>&1 || true
  "${task_engine[@]}" rm -f "$task_node" "$task_pg" >/dev/null 2>&1 || true
  "${task_engine[@]}" network rm "$task_network" >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM
mkdir -p "$task_artifacts"
chmod 0777 "$task_artifacts"
printf '%s' 'RockDBPG16Bootstrap_0123456789abcdefghijkl' >"$task_artifacts/bootstrap"
chmod 0444 "$task_artifacts/bootstrap"
"${task_engine[@]}" network create --internal "$task_network" >/dev/null
start_pg() {
  "${task_engine[@]}" run -d --name "$task_pg" --network "$task_network" \
    --cpus=0.5 --memory=384m --memory-swap=512m --pids-limit=96 --shm-size=64m \
    --user=999:999 --cap-drop=ALL --security-opt=no-new-privileges --read-only \
    --tmpfs=/tmp:rw,nosuid,nodev,size=32m,uid=999,gid=999 \
    --tmpfs=/var/run/postgresql:rw,nosuid,nodev,size=8m,uid=999,gid=999 \
    --tmpfs=/var/lib/postgresql/data:rw,nosuid,nodev,size=300m,uid=999,gid=999 \
    --env=POSTGRES_DB=rockdb --env=POSTGRES_USER=rockdb_bootstrap \
    --env=POSTGRES_HOST_AUTH_METHOD=trust --env=POSTGRES_PASSWORD=RockDBPG16Bootstrap_0123456789abcdefghijkl \
    --env=ROCKDB_MIGRATOR_PASSWORD=RockDBPG16Migrator_0123456789abcdefghijkl \
    --env=ROCKDB_API_PASSWORD=RockDBPG16API_0123456789abcdefghijklmnopq \
    --env=ROCKDB_PUBLISHER_PASSWORD=RockDBPG16Publisher_0123456789abcdefghij \
    --env=ROCKDB_RECONCILIATION_PASSWORD=RockDBPG16Reconciliation_0123456789abcdef \
    --volume "$task_artifacts:/archive:rw,z" \
    "$task_image" postgres -c shared_buffers=32MB -c max_connections=25 -c work_mem=4MB >/dev/null
  for attempt in $(seq 1 60); do
    if "${task_engine[@]}" exec "$task_pg" pg_isready -h 127.0.0.1 -U rockdb_bootstrap -d rockdb >/dev/null 2>&1; then return; fi
    sleep 1
  done
  "${task_engine[@]}" logs "$task_pg" >&2
  return 1
}
node_run() {
  timeout --signal=TERM --kill-after=15 600 "${task_engine[@]}" run --rm --name "$task_node" \
    --network "$task_network" --cpus=1 --memory=900m --memory-swap=1200m --pids-limit=160 \
    --cap-drop=ALL --security-opt=no-new-privileges --read-only --init --user=1000:1000 \
    --tmpfs=/tmp:rw,nosuid,nodev,size=256m --env=CI=true --env=NODE_OPTIONS=--max-old-space-size=650 \
    --env="ROCKDB_TEST_DATABASE_URL=postgresql://rockdb_bootstrap@$task_pg:5432/rockdb" \
    --env="ROCKDB_RESTORE_TEST_ADMIN_URL=postgresql://rockdb_bootstrap@$task_pg:5432/rockdb" \
    --env="ROCKDB_MIGRATOR_DATABASE_URL=postgresql://rockdb_migrator@$task_pg:5432/rockdb" \
    --env=ROCKDB_RESTORE_TEST_ARTIFACT_PREFIX=/test-artifacts/rockdb-pg16 \
    --env="ROCKDB_RESTORE_TEST_SOURCE_COMMIT=$(git -C "$task_repo" rev-parse HEAD)" \
    --env="ROCKDB_RESTORE_TEST_IMAGE=$task_image" \
    --volume "$task_repo:/workspace:ro,z" --volume "$task_root:/test-artifacts:rw,z" --workdir=/workspace \
    node@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3 "$@"
}
backup_action() {
  "${task_engine[@]}" exec --env "ROCKDB_BACKUP_EPOCH_ID=$task_epoch" --env=ROCKDB_DATABASE_HOST=127.0.0.1 \
    --env=ROCKDB_DATABASE_BACKUP_ROOT=/archive --env=ROCKDB_BOOTSTRAP_PASSWORD_FILE=/archive/bootstrap \
    "$task_pg" rockdb-backup-restore "$1"
}
start_pg
node_run node --import tsx scripts/tests/source-evidence-restore.mjs pre008
node_run node --import tsx scripts/tests/source-evidence-restore.mjs upgrade
node_run node node_modules/vitest/vitest.mjs run --no-file-parallelism --maxWorkers=1 --dir services/api/test \
  services/api/test/source-publication.integration.test.ts services/api/test/readiness.integration.test.ts
node_run node --import tsx scripts/tests/source-evidence-restore.mjs before-backup
backup_action backup-database
if backup_action backup-database >"$task_root/rockdb-pg16-duplicate-backup.log" 2>&1; then
  echo 'Unexpected successful duplicate backup' >&2; exit 1
fi
"${task_engine[@]}" exec "$task_pg" sha256sum "/archive/database-$task_epoch.dump" >"$task_root/rockdb-pg16-dump.sha256"
"${task_engine[@]}" exec "$task_pg" pg_restore --list "/archive/database-$task_epoch.dump" >"$task_root/rockdb-pg16-dump.contents"
"${task_engine[@]}" logs "$task_pg" >"$task_root/rockdb-pg16-source-server.log" 2>&1
"${task_engine[@]}" rm -f "$task_pg" >/dev/null
start_pg
backup_action restore-database
if backup_action restore-database >"$task_root/rockdb-pg16-nonempty-restore.log" 2>&1; then
  echo 'Unexpected successful non-empty restore' >&2; exit 1
fi
node_run node --import tsx scripts/tests/source-evidence-restore.mjs after-restore
"${task_engine[@]}" inspect "$task_pg" --format '{{json .State}} {{json .HostConfig.Memory}} {{json .HostConfig.PortBindings}}' >"$task_root/rockdb-pg16-container-state.txt"
echo 'PostgreSQL16 migration, upgrade, source publication and actual restore qualification passed.'
