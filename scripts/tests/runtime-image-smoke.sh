#!/usr/bin/env bash
set -Eeuo pipefail
test_repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
test_role=${1:?runtime role required}
test_image=${2:?immutable rebuilt image required}
case "$test_role" in api|media|operator|web) ;; *) exit 64 ;; esac
[[ $test_image =~ ^([^[:space:]]+@)?sha256:[a-f0-9]{64}$ ]] || exit 64
exec 9>"${ROCKDB_TEST_LOCK_FILE:?shared test lock required}"
flock -w 900 9
test_name=rockdb-runtime-smoke-$test_role-$$
test_id=$(docker image inspect --format '{{.Id}}' "$test_image")
[[ $test_id =~ ^sha256:[a-f0-9]{64}$ ]] || exit 64
case "$test_role" in api) test_user=62006 ;; media) test_user=62011 ;; operator) test_user=62012 ;; web) test_user=101 ;; esac
[[ $(docker image inspect --format '{{.Config.User}}' "$test_id") == "$test_user:$test_user" ]]
trap 'docker rm -f "$test_name" >/dev/null 2>&1 || true' EXIT INT TERM
test_args=(run --rm --name "$test_name" --pull never --network none --read-only
  --memory 256m --memory-swap 256m --cpus 1 --pids-limit 64
  --cap-drop ALL --security-opt no-new-privileges
  --tmpfs "/tmp:rw,nosuid,nodev,size=32m,uid=$test_user,gid=$test_user")
if [[ $test_role == web ]]; then
  timeout --signal=TERM --kill-after=10 90 docker "${test_args[@]}" "$test_id" /bin/sh -euc '
    test "$(id -u):$(id -g)" = 101:101
    test -f /usr/local/share/rockdb-runtime-packages.tsv
    nginx -v 2>&1 | grep -Fx "nginx version: nginx/1.30.4"
    nginx -t
    nginx -g "daemon off;" & nginx_pid=$!
    trap "kill $nginx_pid; wait $nginx_pid || true" EXIT INT TERM
    for attempt in 1 2 3 4 5; do
      if curl --fail --silent http://127.0.0.1:8080/health/live > /tmp/health.json; then break; fi
      sleep 1
    done
    test "$(cat /tmp/health.json)" = "{\"status\":\"ok\"}"
    curl --fail --silent --dump-header /tmp/index.headers http://127.0.0.1:8080/ > /tmp/index.html
    grep -qi "<!doctype html>" /tmp/index.html
    grep -qi "^X-Content-Type-Options: nosniff" /tmp/index.headers
    grep -qi "^X-Frame-Options: DENY" /tmp/index.headers
    grep -qi "^Content-Security-Policy:.*img-src.*data: blob:" /tmp/index.headers
    printf "%s\n" "RockDB web runtime smoke passed."
  '
else
  timeout --signal=TERM --kill-after=10 90 docker "${test_args[@]}" \
    --env "ROCKDB_SMOKE_ROLE=$test_role" \
    --mount "type=bind,source=$test_repo/scripts/tests/runtime-image-smoke.mjs,target=/smoke.mjs,readonly" \
    --mount "type=bind,source=$test_repo/db/migrations,target=/smoke-migrations,readonly" \
    "$test_id" /bin/sh -euc 'test -x /usr/bin/flock; node /smoke.mjs'
fi
