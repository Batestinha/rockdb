#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

test_dir="$(mktemp -d /tmp/topomare-platform-runtime-test.XXXXXX)"
cleanup() { rm -rf -- "${test_dir}"; }
trap cleanup EXIT

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture_env="${test_dir}/runtime.env"
secret_dir="${test_dir}/secrets"
generated_dir="${test_dir}/generated"
data_dir="${test_dir}/postgres"
config_dir="${test_dir}/config"
mkdir -m 0700 -- "${secret_dir}" "${generated_dir}" "${data_dir}" "${config_dir}"

secret_names=(
  postgres-owner-password postgres-owner-password-operator runtime-database-password keycloak-database-password-init
  keycloak-database-password-runtime
  owner-database-url runtime-database-url keycloak-bootstrap-admin-password
  hub-oidc-client-secret gallery-oidc-client-secret catalog-oidc-client-secret
  rockdev-oidc-client-secret operator-console-oidc-client-secret
  wabp-gallery-service-oidc-client-secret piwigo-gallery-callback-oidc-client-secret
  drawpile-signing-private.pem rockdev-media-gateway-token
)
for name in "${secret_names[@]}"; do
  printf '%s\n' "test-only-${name}-$(printf 'x%.0s' {1..40})" >"${secret_dir}/${name}"
  chmod 0600 "${secret_dir}/${name}"
done
printf '%s\n' 'test-only-shared-keycloak-database-password-xxxxxxxxxxxxxxxxxxxxxxxx' \
  >"${secret_dir}/keycloak-database-password-init"
cp -- "${secret_dir}/keycloak-database-password-init" \
  "${secret_dir}/keycloak-database-password-runtime"
cp -- "${secret_dir}/postgres-owner-password" \
  "${secret_dir}/postgres-owner-password-operator"
owner_fixture_password="$(<"${secret_dir}/postgres-owner-password")"
runtime_fixture_password="$(<"${secret_dir}/runtime-database-password")"
printf 'postgresql://topomare_owner:%s@database:5432/topomare\n' "${owner_fixture_password}" \
  >"${secret_dir}/owner-database-url"
printf 'postgresql://topomare_runtime:%s@database:5432/topomare\n' "${runtime_fixture_password}" \
  >"${secret_dir}/runtime-database-url"
chmod 0600 "${secret_dir}/owner-database-url" "${secret_dir}/runtime-database-url"

cp -- "${runtime_dir}/../../ops/application-registry/applications.example.json" \
  "${config_dir}/applications.json"
sed -i \
  -e 's|https://gallery.example.invalid|https://gallery.topomare.de|' \
  -e 's|https://rockdev.example.invalid|https://rockdev.topomare.de|' \
  -e 's|https://catalog.example.invalid|https://catalog.topomare.de|' \
  -e 's|https://ingest.example.invalid|https://ingest.topomare.de|' \
  "${config_dir}/applications.json"
chmod 0600 "${config_dir}/applications.json"

sed \
  -e 's/@sha256:0\{64\}/@sha256:1111111111111111111111111111111111111111111111111111111111111111/g' \
  -e 's|registry.example.invalid|registry.topomare.de|g' \
  -e "s|/var/lib/topomare/postgres|${data_dir}|" \
  -e "s|/etc/topomare/secrets|${secret_dir}|g" \
  -e "s|/etc/topomare/generated/topomare-realm.json|${generated_dir}/topomare-realm.json|" \
  -e "s|/etc/topomare/config/applications.v1.json|${config_dir}/applications.json|" \
  -e "s/^TOPOMARE_POSTGRES_UID=.*/TOPOMARE_POSTGRES_UID=$(id -u)/" \
  -e "s/^TOPOMARE_POSTGRES_GID=.*/TOPOMARE_POSTGRES_GID=$(id -g)/" \
  -e "s/^TOPOMARE_KEYCLOAK_UID=.*/TOPOMARE_KEYCLOAK_UID=$(id -u)/" \
  -e "s/^TOPOMARE_KEYCLOAK_GID=.*/TOPOMARE_KEYCLOAK_GID=$(id -g)/" \
  -e "s/^TOPOMARE_OPERATOR_UID=.*/TOPOMARE_OPERATOR_UID=$(id -u)/" \
  -e "s/^TOPOMARE_OPERATOR_GID=.*/TOPOMARE_OPERATOR_GID=$(id -g)/" \
  -e 's|00000000-0000-4000-8000-000000000001|11111111-1111-4111-8111-111111111111|' \
  -e 's|https://media-gateway.example.invalid|https://media.topomare.de|' \
  -e 's|https://mergin.example.invalid|https://mergin.topomare.de|' \
  -e 's|https://tiles.example.invalid|https://tiles.topomare.de|' \
  "${runtime_dir}/.env.example" >"${fixture_env}"
chmod 0600 "${fixture_env}"

TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" "${runtime_dir}/scripts/render-realm.sh" >/dev/null

TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null

expect_validation_failure() {
  local label="$1"
  local invalid_env="${test_dir}/invalid-${label}.env"
  shift
  cp -- "${fixture_env}" "${invalid_env}"
  "$@" "${invalid_env}"
  chmod 0600 "${invalid_env}"
  if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${invalid_env}" \
    "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
    printf 'validator accepted invalid fixture: %s\n' "${label}" >&2
    exit 1
  fi
}

replace_reserved_image() {
  sed -i \
    's|^TOPOMARE_API_IMAGE=.*|TOPOMARE_API_IMAGE=registry.example.invalid/topomare/api@sha256:1111111111111111111111111111111111111111111111111111111111111111|' \
    "$1"
}
replace_placeholder_owner() {
  sed -i \
    's|^TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID=.*|TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID=00000000-0000-4000-8000-000000000001|' \
    "$1"
}
replace_reserved_media_url() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_MEDIA_GATEWAY_ORIGIN=.*|TOPOMARE_ROCKDEV_MEDIA_GATEWAY_ORIGIN=https://media-gateway.example.invalid|' \
    "$1"
}
append_unknown_key() {
  printf '%s\n' 'TOPOMARE_UNDECLARED_RUNTIME_INPUT=forbidden' >>"$1"
}
append_test_control() {
  printf '%s\n' 'TOPOMARE_RUNTIME_TEST_DISPOSABLE=1' >>"$1"
}

expect_validation_failure reserved-image replace_reserved_image
expect_validation_failure placeholder-owner replace_placeholder_owner
expect_validation_failure reserved-media-url replace_reserved_media_url
expect_validation_failure unknown-environment-key append_unknown_key
expect_validation_failure environment-test-control append_test_control

printf '\n' >>"${generated_dir}/topomare-realm.json"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a stale rendered realm' >&2
  exit 1
fi
TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" "${runtime_dir}/scripts/render-realm.sh" >/dev/null

rendered="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" --profile operator config)"
[[ "$(grep -c 'host_ip: 127.0.0.1' <<<"${rendered}")" -eq 6 ]]
[[ "$(grep -c 'published:' <<<"${rendered}")" -eq 6 ]]
grep -q 'published: "3200"' <<<"${rendered}"
grep -q 'published: "58080"' <<<"${rendered}"
grep -q 'published: "59000"' <<<"${rendered}"
[[ "${rendered}" != *'/var/run/docker.sock'* ]]
[[ "${rendered}" != *'published: "5432"'* ]]

mv -- "${secret_dir}/hub-oidc-client-secret" "${secret_dir}/hub-secret-real"
ln -s -- "${secret_dir}/hub-secret-real" "${secret_dir}/hub-oidc-client-secret"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a symlink secret' >&2
  exit 1
fi

printf 'platform runtime policy tests passed\n'
