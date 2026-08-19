#!/usr/bin/env bash
set -euo pipefail

if (($# != 0)); then
  printf 'usage: %s\n' "$0" >&2
  exit 64
fi

command -v curl >/dev/null 2>&1 || {
  printf 'MFA window smoke requires curl\n' >&2
  exit 1
}

TOPOMARE_GATEWAY_ORIGIN="${TOPOMARE_MFA_GATEWAY_SMOKE_ORIGIN:-http://127.0.0.1}"
TOPOMARE_INDEX_SHA256=4ac5dc670e4aa5439e7ce94f570b507854f8ec9d2e41f14f4a311ad8d0d0cab2
TOPOMARE_STYLESHEET_SHA256=0423c4e97c7f9f295d7bbd0ba65f382d8e5840ca03f4bde2861238ce5f4f2653

[[ "${TOPOMARE_GATEWAY_ORIGIN}" =~ ^http://127\.0\.0\.1(:[0-9]{1,5})?$ ]] || {
  printf 'MFA window smoke origin must be an HTTP IPv4 loopback URL\n' >&2
  exit 1
}

topomare_request() {
  local topomare_host="$1"
  local topomare_path="$2"
  local topomare_method="${3:-GET}"
  curl --silent --show-error --output /dev/null --dump-header - \
    --request "${topomare_method}" --header "Host: ${topomare_host}" \
    "${TOPOMARE_GATEWAY_ORIGIN}${topomare_path}"
}

topomare_status() {
  topomare_request "$@" | awk 'NR == 1 { print $2 }'
}

topomare_assert_upstream() {
  local topomare_headers
  topomare_headers="$(topomare_request "$@")"
  grep -Fqi 'X-Topomare-Auth-Surface: mfa-enrollment' <<<"${topomare_headers}" || {
    printf 'allowlisted auth request did not reach the MFA upstream: %s %s\n' \
      "${3:-GET}" "$2" >&2
    exit 1
  }
}

topomare_assert_closed() {
  local topomare_headers
  topomare_headers="$(topomare_request "$@")"
  [[ "$(awk 'NR == 1 { print $2 }' <<<"${topomare_headers}")" == 404 ]] || {
    printf 'request did not return local 404: %s %s%s\n' \
      "${3:-GET}" "$1" "$2" >&2
    exit 1
  }
  ! grep -Fqi 'X-Topomare-Auth-Surface:' <<<"${topomare_headers}" || {
    printf 'closed request unexpectedly reached Keycloak: %s %s\n' \
      "${3:-GET}" "$2" >&2
    exit 1
  }
}

[[ "$(topomare_status topomare.de /)" == 200 ]]
[[ "$(curl --fail --silent --show-error --header 'Host: topomare.de' \
  "${TOPOMARE_GATEWAY_ORIGIN}/" | sha256sum | cut -d ' ' -f 1)" == \
  "${TOPOMARE_INDEX_SHA256}" ]]
[[ "$(curl --fail --silent --show-error --header 'Host: topomare.de' \
  "${TOPOMARE_GATEWAY_ORIGIN}/style.css" | sha256sum | cut -d ' ' -f 1)" == \
  "${TOPOMARE_STYLESHEET_SHA256}" ]]
[[ "$(topomare_status www.topomare.de '/probe?mfa=1')" == 308 ]]

case "$(topomare_status gallery.topomare.de /)" in
  200|301|302|303) ;;
  *) printf 'legacy Gallery is unavailable\n' >&2; exit 1 ;;
esac
topomare_assert_closed gallery.topomare.de /api/v1/auth/session

for topomare_host in rockdev.topomare.de rockdevmap.topomare.de \
  rockdevphotos.topomare.de rockdevdraw.topomare.de wabp.topomare.de \
  rockingest.topomare.de rockdb.topomare.de; do
  topomare_assert_closed "${topomare_host}" /
done
topomare_assert_closed unknown.topomare.de /

for topomare_realm in master topomare; do
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/account/"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/account/?userProfileMetadata=true"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/account/credentials"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/login-status-iframe.html"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/3p-cookies/step1.html"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/token" POST
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/login-actions/authenticate" POST
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/login-actions/required-action"
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/login-actions/required-action" POST
  topomare_assert_upstream auth.topomare.de "/realms/${topomare_realm}/login-actions/restart"

  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/account/" DELETE
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/account/" POST
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/token"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/logout" POST
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/registrations"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/userinfo"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/protocol/openid-connect/introspect" POST
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/login-actions/authenticate"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/login-actions/reset-credentials"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/login-actions/action-token"
  topomare_assert_closed auth.topomare.de "/realms/${topomare_realm}/login-actions/restart" POST
done

topomare_account_html="$(curl --fail --silent --show-error \
  --header 'Host: auth.topomare.de' \
  "${TOPOMARE_GATEWAY_ORIGIN}/realms/master/account/")"
topomare_resource_path="$(sed -n 's|.*src="\(/resources/[^"?]*/account/keycloak\.v3/[^"?]*\.js\)".*|\1|p' \
  <<<"${topomare_account_html}" | head -1)"
[[ -n "${topomare_resource_path}" ]] || {
  printf 'could not discover the pinned account-console resource path\n' >&2
  exit 1
}
topomare_assert_upstream auth.topomare.de "${topomare_resource_path}"

topomare_assert_closed auth.topomare.de /admin/master/console/
topomare_assert_closed auth.topomare.de /admin/realms/master/users
topomare_assert_closed auth.topomare.de /realms/other/account/
topomare_assert_closed auth.topomare.de /resources/1b3q8/admin/keycloak.v2/index.js
topomare_assert_closed auth.topomare.de /resources/1b3q8/account/other-theme/index.js

printf 'temporary MFA gateway exact-host and negative-route smoke valid\n'
