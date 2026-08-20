#!/bin/sh
set -eu

fail() {
  printf '%s\n' "rockdb container startup failed: $*" >&2
  exit 1
}

read_private_secret() {
  secret_path=$1
  [ -n "$secret_path" ] || fail "secret path is empty"
  [ -f "$secret_path" ] || fail "secret is not a regular file: $secret_path"
  [ ! -L "$secret_path" ] || fail "secret must not be a symbolic link: $secret_path"
  secret_size=$(wc -c < "$secret_path" | tr -d ' ')
  [ "$secret_size" -ge 1 ] && [ "$secret_size" -le 4096 ] ||
    fail "secret size is outside the 1..4096 byte boundary: $secret_path"
  secret_mode=$(stat -c '%a' "$secret_path")
  [ $((secret_mode % 100)) -eq 0 ] ||
    fail "secret must not be group/world accessible: $secret_path"
  secret_value=$(cat "$secret_path")
  [ -n "$secret_value" ] || fail "secret is empty: $secret_path"
  newline='
'
  carriage_return=$(printf '\r')
  case "$secret_value" in
    *"$newline"*|*"$carriage_return"*)
      fail "secret contains an embedded line break: $secret_path"
      ;;
  esac
  printf '%s' "$secret_value"
}

if [ -n "${ROCKDB_DATABASE_URL_FILE:-}" ]; then
  ROCKDB_DATABASE_URL=$(read_private_secret "$ROCKDB_DATABASE_URL_FILE")
  export ROCKDB_DATABASE_URL
fi

if [ -n "${ROCKDB_PUBLISHER_DATABASE_URL_FILE:-}" ]; then
  ROCKDB_PUBLISHER_DATABASE_URL=$(read_private_secret "$ROCKDB_PUBLISHER_DATABASE_URL_FILE")
  export ROCKDB_PUBLISHER_DATABASE_URL
fi

if [ -n "${ROCKDB_MIGRATOR_DATABASE_URL_FILE:-}" ]; then
  ROCKDB_MIGRATOR_DATABASE_URL=$(read_private_secret "$ROCKDB_MIGRATOR_DATABASE_URL_FILE")
  export ROCKDB_MIGRATOR_DATABASE_URL
fi

if [ -n "${ROCKDB_RECONCILIATION_DATABASE_URL_FILE:-}" ]; then
  ROCKDB_RECONCILIATION_DATABASE_URL=$(
    read_private_secret "$ROCKDB_RECONCILIATION_DATABASE_URL_FILE"
  )
  export ROCKDB_RECONCILIATION_DATABASE_URL
fi

exec "$@"
