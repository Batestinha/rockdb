#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-drawpile-worker-argv.XXXXXX)"
cleanup() { find "${test_dir}" -depth -delete; }
trap cleanup EXIT

admin_marker='owner-process-secret-xxxxxxxxxxxxxxxxxxxxxxxx'
worker_marker='worker-process-secret-yyyyyyyyyyyyyyyyyyyyyyy'
printf 'postgresql://topomare_owner:%s@database:5432/topomare\n' "${admin_marker}" \
  >"${test_dir}/admin-url"
printf '%s\n' "${worker_marker}" >"${test_dir}/worker-password"
chmod 0600 "${test_dir}/admin-url" "${test_dir}/worker-password"
ln -s "${test_dir}/admin-url" "${test_dir}/admin-url-link"
if node "${runtime_dir}/scripts/prepare-psql-session.mjs" service \
  "${test_dir}/admin-url-link" "${test_dir}/forbidden-service" >/dev/null 2>&1; then
  echo 'database session helper followed a symlinked operator credential' >&2
  exit 1
fi
mkdir "${test_dir}/bin"
ln -s "${runtime_dir}/scripts/tests/fake-psql.sh" "${test_dir}/bin/psql"

for action in provision revoke; do
  capture="${test_dir}/${action}.argv"
  TOPOMARE_DRAWPILE_ARGV_CAPTURE="${capture}" \
    TOPOMARE_DRAWPILE_WORKER_ADMIN_DATABASE_URL_FILE="${test_dir}/admin-url" \
    TOPOMARE_DRAWPILE_WORKER_DATABASE_PASSWORD_FILE="${test_dir}/worker-password" \
    PATH="${test_dir}/bin:${PATH}" \
    "${runtime_dir}/scripts/${action}-database-access.sh" >/dev/null
  if grep -Fq "${admin_marker}" "${capture}" "${capture}.environment" "${capture}.generated-files" ||
     grep -Fq "${worker_marker}" "${capture}" "${capture}.environment" "${capture}.generated-files"; then
    printf 'database %s exposed a credential through argv, environment, or generated file\n' "${action}" >&2
    exit 1
  fi
  grep -Fxq -- '--no-psqlrc' "${capture}" || {
    printf 'database %s did not use the isolated psql invocation\n' "${action}" >&2
    exit 1
  }
  grep -Fq '/proc/self/fd/' "${capture}.environment" || {
    printf 'database %s did not pass the owner credential through an anonymous descriptor\n' "${action}" >&2
    exit 1
  }
done

printf 'Drawpile database wrapper argv policy passed\n'
