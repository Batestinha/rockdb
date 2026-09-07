#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
trap 'printf "rockdb backup/restore action failed at line %s\n" "${LINENO}" >&2' ERR

action=${1-}
epoch=${ROCKDB_BACKUP_EPOCH_ID-}
if [[ ! ${epoch} =~ ^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]]; then
  printf 'ROCKDB_BACKUP_EPOCH_ID must be a lowercase UUIDv4\n' >&2
  exit 78
fi

read_bootstrap_password() {
  local secret=${ROCKDB_BOOTSTRAP_PASSWORD_FILE:-/run/secrets/rockdb-bootstrap-password}
  [[ ${secret} == /* && -f ${secret} && ! -L ${secret} ]] || {
    printf 'bootstrap password must be an absolute regular non-symlink secret file\n' >&2
    exit 78
  }
  [[ -s ${secret} && $(stat -c %s "${secret}") -le 4096 ]] || {
    printf 'bootstrap password secret size is invalid\n' >&2
    exit 78
  }
  PGPASSWORD=$(<"${secret}")
  export PGPASSWORD
}

assert_new_paths() {
  local path
  for path in "$@"; do
    [[ ! -e ${path} ]] || {
      printf 'refusing to overwrite %s\n' "${path}" >&2
      exit 73
    }
  done
}

verify_manifest() {
  local manifest=$1 expected_kind=$2 expected_digest=$3
  grep -Fx 'schemaVersion=rockdb-backup-v1' "${manifest}" >/dev/null
  grep -Fx "epochId=${epoch}" "${manifest}" >/dev/null
  grep -Fx "kind=${expected_kind}" "${manifest}" >/dev/null
  grep -Fx "sha256=${expected_digest}" "${manifest}" >/dev/null
}

case ${action} in
  backup-database)
    root=${ROCKDB_DATABASE_BACKUP_ROOT:-/var/lib/rockdb/database-backups}
    archive=${root}/database-${epoch}.dump
    checksum=${archive}.sha256
    manifest=${root}/database-${epoch}.manifest
    [[ -d ${root} ]] || { printf 'database backup root is missing\n' >&2; exit 72; }
    assert_new_paths "${archive}" "${checksum}" "${manifest}"
    temporary=${root}/.database-${epoch}.$$
    trap 'rm -f -- "${temporary}" "${temporary}.sha256" "${temporary}.manifest"' EXIT
    read_bootstrap_password
    pg_dump --host "${ROCKDB_DATABASE_HOST:-database}" --username rockdb_bootstrap \
      --dbname rockdb --schema rockdb --schema audit --schema catalog \
      --format=custom --no-owner --file "${temporary}"
    pg_restore --list "${temporary}" >/dev/null
    digest=$(sha256sum "${temporary}" | cut -d ' ' -f 1)
    printf '%s  %s\n' "${digest}" "${archive##*/}" >"${temporary}.sha256"
    printf 'schemaVersion=rockdb-backup-v1\nepochId=%s\nkind=database\nsha256=%s\n' \
      "${epoch}" "${digest}" >"${temporary}.manifest"
    chmod 0400 "${temporary}" "${temporary}.sha256" "${temporary}.manifest"
    mv -- "${temporary}" "${archive}"
    mv -- "${temporary}.sha256" "${checksum}"
    mv -- "${temporary}.manifest" "${manifest}"
    trap - EXIT
    ;;

  backup-media)
    source_root=${ROCKDB_CATALOG_MEDIA_ROOT:-/var/lib/rockdb/catalog-media}
    root=${ROCKDB_MEDIA_BACKUP_ROOT:-/var/lib/rockdb/media-backups}
    archive=${root}/media-${epoch}.tar
    checksum=${archive}.sha256
    manifest=${root}/media-${epoch}.manifest
    [[ -d ${source_root} && -d ${root} ]] || {
      printf 'media source or backup root is missing\n' >&2
      exit 72
    }
    assert_new_paths "${archive}" "${checksum}" "${manifest}"
    temporary=${root}/.media-${epoch}.$$
    trap 'rm -f -- "${temporary}" "${temporary}.sha256" "${temporary}.manifest"' EXIT
    tar --create --file "${temporary}" --directory "${source_root}" .
    tar --list --file "${temporary}" >/dev/null
    digest=$(sha256sum "${temporary}" | cut -d ' ' -f 1)
    printf '%s  %s\n' "${digest}" "${archive##*/}" >"${temporary}.sha256"
    printf 'schemaVersion=rockdb-backup-v1\nepochId=%s\nkind=media\nsha256=%s\n' \
      "${epoch}" "${digest}" >"${temporary}.manifest"
    chmod 0400 "${temporary}" "${temporary}.sha256" "${temporary}.manifest"
    mv -- "${temporary}" "${archive}"
    mv -- "${temporary}.sha256" "${checksum}"
    mv -- "${temporary}.manifest" "${manifest}"
    trap - EXIT
    ;;

  restore-database)
    root=${ROCKDB_DATABASE_BACKUP_ROOT:-/var/lib/rockdb/database-backups}
    archive=${root}/database-${epoch}.dump
    checksum=${archive}.sha256
    manifest=${root}/database-${epoch}.manifest
    [[ -f ${archive} && -f ${checksum} && -f ${manifest} ]] || {
      printf 'database backup epoch is incomplete\n' >&2
      exit 72
    }
    expected=$(cut -d ' ' -f 1 "${checksum}")
    [[ ${expected} =~ ^[0-9a-f]{64}$ &&
      $(sha256sum "${archive}" | cut -d ' ' -f 1) == "${expected}" ]] || {
      printf 'database backup checksum is invalid\n' >&2
      exit 65
    }
    verify_manifest "${manifest}" database "${expected}"
    pg_restore --list "${archive}" >/dev/null
    read_bootstrap_password
    database_host=${ROCKDB_DATABASE_HOST:-database}
    [[ $(psql --host "${database_host}" --username rockdb_bootstrap --dbname rockdb \
      --tuples-only --no-align \
      --command "SELECT to_regclass('rockdb.schema_migrations') IS NULL") == t ]] || {
      printf 'restore target already contains the RockDB migration ledger\n' >&2
      exit 73
    }
    pg_restore --host "${database_host}" --username rockdb_bootstrap --dbname rockdb \
      --no-owner --role rockdb_migrator --exit-on-error \
      --single-transaction "${archive}"
    [[ $(psql --host "${database_host}" --username rockdb_bootstrap --dbname rockdb \
      --tuples-only --no-align \
      --command "SELECT to_regclass('rockdb.schema_migrations') IS NOT NULL") == t ]]
    ;;

  restore-media)
    target=${ROCKDB_CATALOG_MEDIA_ROOT:-/var/lib/rockdb/catalog-media}
    root=${ROCKDB_MEDIA_BACKUP_ROOT:-/var/lib/rockdb/media-backups}
    archive=${root}/media-${epoch}.tar
    checksum=${archive}.sha256
    manifest=${root}/media-${epoch}.manifest
    [[ -f ${archive} && -f ${checksum} && -f ${manifest} ]] || {
      printf 'media backup epoch is incomplete\n' >&2
      exit 72
    }
    expected=$(cut -d ' ' -f 1 "${checksum}")
    [[ ${expected} =~ ^[0-9a-f]{64}$ &&
      $(sha256sum "${archive}" | cut -d ' ' -f 1) == "${expected}" ]] || {
      printf 'media backup checksum is invalid\n' >&2
      exit 65
    }
    verify_manifest "${manifest}" media "${expected}"
    tar --list --file "${archive}" >/dev/null
    [[ -d ${target} && -z $(find "${target}" -mindepth 1 -print -quit) ]] || {
      printf 'media restore target must be an empty directory\n' >&2
      exit 73
    }
    tar --extract --file "${archive}" --directory "${target}" --no-same-owner
    ;;

  *)
    printf 'usage: rockdb-backup-restore {backup-database|backup-media|restore-database|restore-media}\n' >&2
    exit 64
    ;;
esac
