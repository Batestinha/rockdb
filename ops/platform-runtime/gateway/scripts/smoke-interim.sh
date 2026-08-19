#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

command -v curl >/dev/null 2>&1 || {
  printf 'gateway interim smoke requires curl\n' >&2
  exit 1
}

TOPOMARE_GATEWAY_ORIGIN="${TOPOMARE_GATEWAY_SMOKE_ORIGIN:-http://127.0.0.1}"
TOPOMARE_INDEX_SHA256=4ac5dc670e4aa5439e7ce94f570b507854f8ec9d2e41f14f4a311ad8d0d0cab2
TOPOMARE_STYLESHEET_SHA256=0423c4e97c7f9f295d7bbd0ba65f382d8e5840ca03f4bde2861238ce5f4f2653

[[ "${TOPOMARE_GATEWAY_ORIGIN}" =~ ^http://127\.0\.0\.1(:[0-9]{1,5})?$ ]] || {
  printf 'gateway interim smoke origin must be an HTTP IPv4 loopback URL\n' >&2
  exit 1
}

topomare_status() {
  local topomare_host="$1"
  local topomare_path="$2"
  local topomare_method="${3:-GET}"
  curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
    --request "${topomare_method}" --header "Host: ${topomare_host}" \
    "${TOPOMARE_GATEWAY_ORIGIN}${topomare_path}"
}

[[ "$(topomare_status topomare.de /)" == 200 ]] || {
  printf 'apex landing root did not return 200\n' >&2
  exit 1
}
[[ "$(curl --fail --silent --show-error --header 'Host: topomare.de' \
  "${TOPOMARE_GATEWAY_ORIGIN}/" | sha256sum | cut -d ' ' -f 1)" == \
  "${TOPOMARE_INDEX_SHA256}" ]] || {
  printf 'served apex index digest drifted\n' >&2
  exit 1
}
[[ "$(curl --fail --silent --show-error --header 'Host: topomare.de' \
  "${TOPOMARE_GATEWAY_ORIGIN}/style.css" | sha256sum | cut -d ' ' -f 1)" == \
  "${TOPOMARE_STYLESHEET_SHA256}" ]] || {
  printf 'served apex stylesheet digest drifted\n' >&2
  exit 1
}

topomare_apex_headers="$(
  curl --silent --show-error --head --header 'Host: topomare.de' \
    "${TOPOMARE_GATEWAY_ORIGIN}/"
)"
grep -Fqi "Content-Security-Policy: default-src 'none'; style-src 'self';" \
  <<<"${topomare_apex_headers}" || {
  printf 'served apex response is missing the reviewed CSP\n' >&2
  exit 1
}
if grep -Fqi 'Set-Cookie:' <<<"${topomare_apex_headers}"; then
  printf 'served apex response unexpectedly sets a cookie\n' >&2
  exit 1
fi

for topomare_path in /api /api/v1/auth/session /anything; do
  [[ "$(topomare_status topomare.de "${topomare_path}")" == 404 ]] || {
    printf 'apex path %s did not fail closed\n' "${topomare_path}" >&2
    exit 1
  }
done
[[ "$(topomare_status topomare.de / POST)" == 404 ]] || {
  printf 'apex POST did not fail closed\n' >&2
  exit 1
}
[[ "$(topomare_status www.topomare.de '/probe?cutover=1')" == 308 ]] || {
  printf 'www redirect did not return 308\n' >&2
  exit 1
}

topomare_gallery_status="$(topomare_status gallery.topomare.de /)"
case "${topomare_gallery_status}" in
  200|301|302|303) ;;
  *)
    printf 'legacy Gallery returned unexpected status %s\n' \
      "${topomare_gallery_status}" >&2
    exit 1
    ;;
esac
[[ "$(topomare_status gallery.topomare.de /api/v1/auth/session)" == 404 ]] || {
  printf 'Gallery Central-style API path did not fail closed\n' >&2
  exit 1
}

topomare_closed_hosts=(
  rockdev.topomare.de
  rockdevmap.topomare.de
  rockdevphotos.topomare.de
  rockdevdraw.topomare.de
  wabp.topomare.de
  rockingest.topomare.de
  rockdb.topomare.de
  auth.topomare.de
)
for topomare_host in "${topomare_closed_hosts[@]}"; do
  for topomare_path in / /api/v1/auth/session; do
    [[ "$(topomare_status "${topomare_host}" "${topomare_path}")" == 404 ]] || {
      printf '%s%s did not fail closed\n' "${topomare_host}" "${topomare_path}" >&2
      exit 1
    }
  done
done
[[ "$(topomare_status unknown.topomare.de /)" == 404 ]] || {
  printf 'unknown host did not fail closed\n' >&2
  exit 1
}

printf 'gateway standalone interim exact-host smoke valid\n'
