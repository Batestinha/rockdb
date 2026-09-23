#!/usr/bin/env bash
set -Eeuo pipefail

[[ $(id -u) == 999 && $(id -g) == 999 ]] || {
  printf 'RockDB database requires UID and GID 999\n' >&2
  exit 78
}

data_root=${PGDATA:?missing PGDATA}
marker=${data_root}/.rockdb-initialized

if [[ -e ${data_root}/PG_VERSION ]]; then
  [[ -f ${marker} && ! -L ${marker} ]] || {
    printf 'refusing a foreign or unverified RockDB PGDATA (marker absent)\n' >&2
    exit 70
  }
  [[ $(<"${marker}") == ROCKDB_POSTGRES_INITIALIZED_V1 ]] || {
    printf 'refusing a RockDB PGDATA with an invalid initialization marker\n' >&2
    exit 70
  }
else
  [[ ! -e ${marker} ]] || {
    printf 'refusing an uninitialized PGDATA containing a stale marker\n' >&2
    exit 70
  }
fi

exec /usr/local/bin/docker-entrypoint.sh "$@"
