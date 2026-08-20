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
media_data_dir="${test_dir}/media"
config_dir="${test_dir}/config"
mkdir -m 0700 -- "${secret_dir}" "${generated_dir}" "${data_dir}" \
  "${media_data_dir}" "${config_dir}"

secret_names=(
  postgres-owner-password postgres-owner-password-operator runtime-database-password
  catalog-database-password keycloak-database-password-init
  mergin-worker-database-password
  keycloak-database-password-runtime
  owner-database-url runtime-database-url catalog-database-url keycloak-bootstrap-admin-password
  hub-oidc-client-secret gallery-oidc-client-secret catalog-oidc-client-secret
  rockdev-oidc-client-secret operator-console-oidc-client-secret climbing-ingest-oidc-client-secret
  wabp-gallery-service-oidc-client-secret piwigo-gallery-callback-oidc-client-secret
  drawpile-signing-private.pem rockdev-media-gateway-token media-gateway-service-token
  media-gateway-retention-service-token media-gateway-mergin-import-token
  media-gateway-mergin-protected-promotion-token
  media-gateway-drawpile-export-write-token media-gateway-catalog-source-read-token
  media-gateway-catalog-copy-token catalog-media-gateway-copy-token
  media-gateway-capability-hmac-key
  media-retention-database-password media-retention-database-url
  media-retention-gateway-token
)
for name in "${secret_names[@]}"; do
  printf '%s\n' "test-only-${name}-$(printf 'x%.0s' {1..40})" >"${secret_dir}/${name}"
  chmod 0600 "${secret_dir}/${name}"
done
cp -- "${secret_dir}/rockdev-media-gateway-token" \
  "${secret_dir}/media-gateway-service-token"
cp -- "${secret_dir}/media-gateway-retention-service-token" \
  "${secret_dir}/media-retention-gateway-token"
cp -- "${secret_dir}/media-gateway-catalog-copy-token" \
  "${secret_dir}/catalog-media-gateway-copy-token"
printf 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' | base64 >"${secret_dir}/media-gateway-capability-hmac-key"
chmod 0600 "${secret_dir}/media-gateway-service-token" \
  "${secret_dir}/media-gateway-retention-service-token" \
  "${secret_dir}/media-gateway-mergin-import-token" \
  "${secret_dir}/media-gateway-mergin-protected-promotion-token" \
  "${secret_dir}/media-gateway-drawpile-export-write-token" \
  "${secret_dir}/media-gateway-catalog-source-read-token" \
  "${secret_dir}/media-gateway-catalog-copy-token" \
  "${secret_dir}/catalog-media-gateway-copy-token" \
  "${secret_dir}/media-gateway-capability-hmac-key"
printf '%s\n' 'test-only-shared-keycloak-database-password-xxxxxxxxxxxxxxxxxxxxxxxx' \
  >"${secret_dir}/keycloak-database-password-init"
cp -- "${secret_dir}/keycloak-database-password-init" \
  "${secret_dir}/keycloak-database-password-runtime"
cp -- "${secret_dir}/postgres-owner-password" \
  "${secret_dir}/postgres-owner-password-operator"
owner_fixture_password="$(<"${secret_dir}/postgres-owner-password")"
runtime_fixture_password="$(<"${secret_dir}/runtime-database-password")"
catalog_fixture_password="$(<"${secret_dir}/catalog-database-password")"
retention_fixture_password="$(<"${secret_dir}/media-retention-database-password")"
printf 'postgresql://topomare_owner:%s@database:5432/topomare\n' "${owner_fixture_password}" \
  >"${secret_dir}/owner-database-url"
printf 'postgresql://topomare_runtime:%s@database:5432/topomare\n' "${runtime_fixture_password}" \
  >"${secret_dir}/runtime-database-url"
printf 'postgresql://topomare_catalog_publisher:%s@database:5432/topomare\n' \
  "${catalog_fixture_password}" >"${secret_dir}/catalog-database-url"
printf 'postgresql://topomare_media_retention_worker:%s@database:5432/topomare\n' \
  "${retention_fixture_password}" >"${secret_dir}/media-retention-database-url"
chmod 0600 "${secret_dir}/owner-database-url" "${secret_dir}/runtime-database-url" \
  "${secret_dir}/catalog-database-url"

cp -- "${runtime_dir}/../../ops/application-registry/applications.example.json" \
  "${config_dir}/applications.json"
chmod 0600 "${config_dir}/applications.json"

sed \
  -e 's/@sha256:0\{64\}/@sha256:1111111111111111111111111111111111111111111111111111111111111111/g' \
  -e 's|registry.example.invalid|registry.topomare.de|g' \
  -e "s|/var/lib/topomare/postgres|${data_dir}|" \
  -e "s|/var/lib/topomare/media|${media_data_dir}|" \
  -e "s|/etc/topomare/secrets|${secret_dir}|g" \
  -e "s|/etc/topomare/generated/topomare-realm.json|${generated_dir}/topomare-realm.json|" \
  -e "s|/etc/topomare/config/applications.v1.json|${config_dir}/applications.json|" \
  -e "s/^TOPOMARE_POSTGRES_UID=.*/TOPOMARE_POSTGRES_UID=$(id -u)/" \
  -e "s/^TOPOMARE_POSTGRES_GID=.*/TOPOMARE_POSTGRES_GID=$(id -g)/" \
  -e "s/^TOPOMARE_KEYCLOAK_UID=.*/TOPOMARE_KEYCLOAK_UID=$(id -u)/" \
  -e "s/^TOPOMARE_KEYCLOAK_GID=.*/TOPOMARE_KEYCLOAK_GID=$(id -g)/" \
  -e "s/^TOPOMARE_OPERATOR_UID=.*/TOPOMARE_OPERATOR_UID=$(id -u)/" \
  -e "s/^TOPOMARE_OPERATOR_GID=.*/TOPOMARE_OPERATOR_GID=$(id -g)/" \
  -e "s/^TOPOMARE_MEDIA_GATEWAY_UID=.*/TOPOMARE_MEDIA_GATEWAY_UID=$(id -u)/" \
  -e "s/^TOPOMARE_MEDIA_GATEWAY_GID=.*/TOPOMARE_MEDIA_GATEWAY_GID=$(id -g)/" \
  -e "s/^TOPOMARE_MEDIA_RETENTION_WORKER_UID=.*/TOPOMARE_MEDIA_RETENTION_WORKER_UID=$(id -u)/" \
  -e "s/^TOPOMARE_MEDIA_RETENTION_WORKER_GID=.*/TOPOMARE_MEDIA_RETENTION_WORKER_GID=$(id -g)/" \
  -e 's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=1.1.1.1/' \
  -e 's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=8.8.8.8/' \
  -e 's/^TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256=.*/TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256=b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264/' \
  -e 's|00000000-0000-4000-8000-000000000001|018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a|' \
  "${runtime_dir}/.env.example" >"${fixture_env}"
chmod 0600 "${fixture_env}"

TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" "${runtime_dir}/scripts/render-realm.sh" >/dev/null

TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null
node "${runtime_dir}/scripts/tests/runtime-binding-validator-test.mjs" >/dev/null
"${runtime_dir}/scripts/tests/ordinary-egress-policy-test.sh" >/dev/null

layout_root="${test_dir}/installed-host-publication"
layout_runtime="${layout_root}/usr/local/libexec/topomare-platform"
install -d -m 0755 \
  "${layout_runtime}/scripts" \
  "${layout_runtime}/systemd/docker.service.d" \
  "${layout_root}/etc/systemd/system/docker.service.d"
install -m 0755 "${runtime_dir}/scripts/host-publication.sh" \
  "${layout_runtime}/scripts/host-publication.sh"
install -m 0644 "${runtime_dir}/host-publication-firewall.nft" \
  "${layout_runtime}/host-publication-firewall.nft"
install -m 0644 "${runtime_dir}/systemd/topomare-host-publication-firewall.service" \
  "${layout_runtime}/systemd/topomare-host-publication-firewall.service"
install -m 0644 "${runtime_dir}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf" \
  "${layout_runtime}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf"
install -m 0644 "${runtime_dir}/systemd/topomare-host-publication-firewall.service" \
  "${layout_root}/etc/systemd/system/topomare-host-publication-firewall.service"
install -m 0644 "${runtime_dir}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf" \
  "${layout_root}/etc/systemd/system/docker.service.d/20-topomare-host-publication-firewall.conf"
TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 \
TOPOMARE_HOST_PUBLICATION_LAYOUT_TEST_ROOT="${layout_root}" \
  "${layout_runtime}/scripts/host-publication.sh" validate-files >/dev/null
printf '\n' >>"${layout_root}/etc/systemd/system/topomare-host-publication-firewall.service"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 \
  TOPOMARE_HOST_PUBLICATION_LAYOUT_TEST_ROOT="${layout_root}" \
  "${layout_runtime}/scripts/host-publication.sh" validate-files >/dev/null 2>&1; then
  printf '%s\n' 'installed-copy validator accepted a drifted systemd unit' >&2
  exit 1
fi

dockerfile="${runtime_dir}/Dockerfile"
build_images="${runtime_dir}/scripts/build-images.sh"
require_exact_line_count() {
  local expected="$1"
  local file="$2"
  local line="$3"
  local actual
  actual="$(grep -Fxc -- "${line}" "${file}" || true)"
  [[ "${actual}" == "${expected}" ]] || {
    printf 'image dependency closure drifted for %s: expected %s, found %s\n' \
      "${line}" "${expected}" "${actual}" >&2
    exit 1
  }
}
require_exact_line_count 4 "${dockerfile}" \
  'COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json'
require_exact_line_count 4 "${dockerfile}" \
  'COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json'
require_exact_line_count 2 "${dockerfile}" \
  'COPY --from=build /src/packages/pixel-decoder/package.json packages/pixel-decoder/package.json'
require_exact_line_count 2 "${dockerfile}" \
  'COPY --from=build /src/packages/pixel-decoder/dist packages/pixel-decoder/dist'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/services/mergin-attachment-worker/dist services/mergin-attachment-worker/dist'
for required_smoke in \
  'import("@topomare/mergin-attachment-worker")' \
  'import("@topomare/pixel-decoder")' \
  'verifyPixelDecoderKnownAnswer()'; do
  grep -Fq -- "${required_smoke}" "${build_images}" || {
    printf 'platform API image smoke omits %s\n' "${required_smoke}" >&2
    exit 1
  }
done
grep -Fq -- '--format '\''{{.Id}}{{"\t"}}{{.Size}}{{"\t"}}{{.Config.User}}'\''' \
  "${build_images}" || {
  printf '%s\n' 'platform image result rows do not use real tab delimiters' >&2
  exit 1
}

ghcr_build_images=(
  'ghcr.io/batestinha/topomare-api:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-media-gateway:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-media-retention-worker:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-operator:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-hub-web:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-catalog-web:1.0.0-precutover.2'
  'ghcr.io/batestinha/topomare-rockdev-web:1.0.0-precutover.2'
)
node "${runtime_dir}/scripts/validate-ghcr-images.mjs" build "${ghcr_build_images[@]}"
expect_ghcr_build_failure() {
  local label="$1"
  if node "${runtime_dir}/scripts/validate-ghcr-images.mjs" build \
    "${ghcr_build_images[@]}" >/dev/null 2>&1; then
    printf 'GHCR image validator accepted %s\n' "${label}" >&2
    exit 1
  fi
}
ghcr_build_images[0]='ghcr.io/Batestinha/topomare-api:1.0.0-precutover.2'
expect_ghcr_build_failure 'a noncanonical namespace'
ghcr_build_images[0]='ghcr.io/batestinha/topomare-api:1.0.0-precutover.2'
ghcr_build_images[1]='ghcr.io/batestinha/topomare-api:1.0.0-precutover.2'
expect_ghcr_build_failure 'a package assigned to the wrong target'
ghcr_build_images[1]='ghcr.io/batestinha/topomare-media-gateway:1.0.0-precutover.2'
ghcr_build_images[6]='ghcr.io/batestinha/topomare-rockdev-web:1.0.0-precutover.3'
expect_ghcr_build_failure 'a tag from a different runtime VERSION'
unset ghcr_build_images

build_results="${test_dir}/build-results.tsv"
build_manifest="${test_dir}/build-manifest.json"
for image_row in \
  'api ghcr.io/batestinha/topomare-api:1.0.0-precutover.2 10001:10001' \
  'media-gateway ghcr.io/batestinha/topomare-media-gateway:1.0.0-precutover.2 10002:10002' \
  'media-retention-worker ghcr.io/batestinha/topomare-media-retention-worker:1.0.0-precutover.2 10003:10003' \
  'operator ghcr.io/batestinha/topomare-operator:1.0.0-precutover.2 10001:10001' \
  'hub-web ghcr.io/batestinha/topomare-hub-web:1.0.0-precutover.2 101:101' \
  'catalog-web ghcr.io/batestinha/topomare-catalog-web:1.0.0-precutover.2 101:101' \
  'rockdev-web ghcr.io/batestinha/topomare-rockdev-web:1.0.0-precutover.2 101:101'; do
  read -r image_target image_tag image_user <<<"${image_row}"
  printf '%s\t%s\tsha256:%064d\t12345\t%s\n' \
    "${image_target}" "${image_tag}" 1 "${image_user}" >>"${build_results}"
done
TOPOMARE_ROCKDEV_MERGIN_URL='https://rockdevmap.topomare.de/projects/topomare/rockdev' \
TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL='https://rockdevdraw.topomare.de' \
TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE='https://rockdb.topomare.de/review/proposals/{proposalId}' \
TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE='https://tile.openstreetmap.org/{z}/{x}/{y}.png' \
TOPOMARE_ROCKDEV_MAP_TILE_ATTRIBUTION='© OpenStreetMap contributors' \
node "${runtime_dir}/scripts/write-build-manifest.mjs" \
  "${build_manifest}" "${build_results}" "$(printf 'a%.0s' {1..40})" \
  "$(printf 'b%.0s' {1..40})" '1.0.0-precutover.2' \
  'node@sha256:1111111111111111111111111111111111111111111111111111111111111111' \
  'nginx@sha256:2222222222222222222222222222222222222222222222222222222222222222' \
  'b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264'
node -e '
  const manifest = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (manifest.images.length !== 7 ||
      manifest.mediaGatewayPixelDecoderSha256 !==
        "b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264" ||
      manifest.buildArguments.merginUrl !==
        "https://rockdevmap.topomare.de/projects/topomare/rockdev" ||
      manifest.buildArguments.drawpileClientUrl !==
        "https://rockdevdraw.topomare.de" ||
      manifest.buildArguments.catalogReviewUrlTemplate !==
        "https://rockdb.topomare.de/review/proposals/{proposalId}" ||
      manifest.buildArguments.mapTileUrlTemplate !==
        "https://tile.openstreetmap.org/{z}/{x}/{y}.png" ||
      manifest.buildArguments.mapTileAttribution !==
        "© OpenStreetMap contributors") process.exit(1);
' "${build_manifest}"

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
replace_unreviewed_ghcr_package() {
  sed -i \
    's|^TOPOMARE_API_IMAGE=.*|TOPOMARE_API_IMAGE=ghcr.io/batestinha/topomare@sha256:1111111111111111111111111111111111111111111111111111111111111111|' \
    "$1"
}
replace_placeholder_owner() {
  sed -i \
    's|^TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID=.*|TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID=00000000-0000-4000-8000-000000000001|' \
    "$1"
}
replace_reserved_media_url() {
  sed -i \
    's|^TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=.*|TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=https://media-gateway.example.invalid|' \
    "$1"
}
replace_canonical_media_origin() {
  sed -i \
    's|^TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=.*|TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=https://media.topomare.de|' \
    "$1"
}
replace_media_control_origin() {
  sed -i \
    's|^TOPOMARE_MEDIA_GATEWAY_CONTROL_ORIGIN=.*|TOPOMARE_MEDIA_GATEWAY_CONTROL_ORIGIN=http://media-gateway:59091|' \
    "$1"
}
replace_api_loopback_port() {
  sed -i \
    's|^TOPOMARE_API_LOOPBACK_PORT=.*|TOPOMARE_API_LOOPBACK_PORT=3200|' \
    "$1"
}
replace_canonical_mergin_url() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_MERGIN_URL=.*|TOPOMARE_ROCKDEV_MERGIN_URL=https://mergin.topomare.de/projects/topomare/rockdev|' \
    "$1"
}
replace_canonical_drawpile_origin() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL=.*|TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL=https://drawpile.topomare.de|' \
    "$1"
}
replace_canonical_rockdev_origin() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_ORIGIN=.*|TOPOMARE_ROCKDEV_ORIGIN=https://legacy-rockdev.topomare.de|' \
    "$1"
}
replace_canonical_catalog_review_url() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE=.*|TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE=https://catalog.topomare.de/review/proposals/{proposalId}|' \
    "$1"
}
replace_approved_map_tile_url() {
  sed -i \
    's|^TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE=.*|TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE=https://tiles.example.invalid/{z}/{x}/{y}.png|' \
    "$1"
}
reuse_rockdev_media_hostname() {
  sed -i \
    's|^TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=.*|TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN=https://rockdev.topomare.de|' \
    "$1"
}
exceed_media_upload_capacity() {
  sed -i \
    's/^TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS=.*/TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS=33/' \
    "$1"
}
reuse_mergin_drawpile_source_token() {
  sed -i \
    "s|^TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE=.*|TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE=${secret_dir}/media-gateway-mergin-import-token|" \
    "$1"
}
reuse_mergin_promotion_token() {
  sed -i \
    "s|^TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE=.*|TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE=${secret_dir}/media-gateway-mergin-import-token|" \
    "$1"
}
reuse_source_read_catalog_copy_token() {
  sed -i \
    "s|^TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE=.*|TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE=${secret_dir}/media-gateway-catalog-source-read-token|" \
    "$1"
}
weaken_retention_lease() {
  sed -i \
    -e 's/^TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS=.*/TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS=30/' \
    -e 's/^TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS=.*/TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS=30000/' \
    "$1"
}
add_retention_database_tls_query() {
  local invalid_url="${test_dir}/retention-database-url-with-query"
  sed '$s/$/?sslmode=require/' "${secret_dir}/media-retention-database-url" \
    >"${invalid_url}"
  chmod 0600 "${invalid_url}"
  sed -i \
    "s|^TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=.*|TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=${invalid_url}|" \
    "$1"
}
replace_retention_database_endpoint() {
  local invalid_url="${test_dir}/retention-database-url-loopback"
  sed 's|@database:5432/topomare|@127.0.0.1:5432/topomare|' \
    "${secret_dir}/media-retention-database-url" >"${invalid_url}"
  chmod 0600 "${invalid_url}"
  sed -i \
    "s|^TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=.*|TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=${invalid_url}|" \
    "$1"
}
append_retention_database_url_newline() {
  local invalid_url="${test_dir}/retention-database-url-multiline"
  cp -- "${secret_dir}/media-retention-database-url" "${invalid_url}"
  printf '\n' >>"${invalid_url}"
  chmod 0600 "${invalid_url}"
  sed -i \
    "s|^TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=.*|TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE=${invalid_url}|" \
    "$1"
}
reuse_retention_database_password_as_gateway_token() {
  local gateway_token="${test_dir}/retention-gateway-token-shared-value"
  local worker_token="${test_dir}/retention-worker-token-shared-value"
  cp -- "${secret_dir}/media-retention-database-password" "${gateway_token}"
  cp -- "${secret_dir}/media-retention-database-password" "${worker_token}"
  chmod 0600 "${gateway_token}" "${worker_token}"
  sed -i \
    -e "s|^TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE=.*|TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE=${gateway_token}|" \
    -e "s|^TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE=.*|TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE=${worker_token}|" \
    "$1"
}
append_unknown_key() {
  printf '%s\n' 'TOPOMARE_UNDECLARED_RUNTIME_INPUT=forbidden' >>"$1"
}
append_test_control() {
  printf '%s\n' 'TOPOMARE_RUNTIME_TEST_DISPOSABLE=1' >>"$1"
}
restore_operator_console_tailscale_placeholder() {
  sed -i \
    's|^TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN=.*|TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN=https://wa-bot-operator-console.tailnet-name.ts.net|' \
    "$1"
}
enable_deferred_catalog_media_import() {
  sed -i \
    's|^TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED=.*|TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED=1|' \
    "$1"
}
reuse_runtime_catalog_credentials() {
  sed -i \
    -e "s|^TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE=.*|TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE=${secret_dir}/runtime-database-password|" \
    -e "s|^TOPOMARE_CATALOG_DATABASE_URL_FILE=.*|TOPOMARE_CATALOG_DATABASE_URL_FILE=${secret_dir}/runtime-database-url|" \
    "$1"
}
reuse_runtime_mergin_password() {
  sed -i \
    "s|^TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE=.*|TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE=${secret_dir}/runtime-database-password|" \
    "$1"
}

expect_validation_failure reserved-image replace_reserved_image
expect_validation_failure unreviewed-ghcr-package replace_unreviewed_ghcr_package
expect_validation_failure placeholder-owner replace_placeholder_owner
expect_validation_failure reserved-media-url replace_reserved_media_url
expect_validation_failure noncanonical-media-origin replace_canonical_media_origin
expect_validation_failure noncanonical-media-control-origin replace_media_control_origin
expect_validation_failure colliding-api-loopback-port replace_api_loopback_port
expect_validation_failure noncanonical-mergin-url replace_canonical_mergin_url
expect_validation_failure noncanonical-drawpile-origin replace_canonical_drawpile_origin
expect_validation_failure noncanonical-rockdev-origin replace_canonical_rockdev_origin
expect_validation_failure noncanonical-catalog-review-url replace_canonical_catalog_review_url
expect_validation_failure unapproved-map-tile-url replace_approved_map_tile_url
expect_validation_failure shared-media-cookie-host reuse_rockdev_media_hostname
expect_validation_failure excessive-media-upload-capacity exceed_media_upload_capacity
expect_validation_failure shared-source-authority-token reuse_mergin_drawpile_source_token
expect_validation_failure shared-mergin-promotion-token reuse_mergin_promotion_token
expect_validation_failure shared-source-read-copy-token reuse_source_read_catalog_copy_token
expect_validation_failure weak-retention-lease weaken_retention_lease
expect_validation_failure retention-database-tls-query add_retention_database_tls_query
expect_validation_failure retention-database-endpoint replace_retention_database_endpoint
expect_validation_failure retention-database-multiline append_retention_database_url_newline
expect_validation_failure shared-retention-database-gateway-secret \
  reuse_retention_database_password_as_gateway_token
expect_validation_failure unknown-environment-key append_unknown_key
expect_validation_failure environment-test-control append_test_control
expect_validation_failure operator-console-placeholder restore_operator_console_tailscale_placeholder
expect_validation_failure deferred-catalog-media-import enable_deferred_catalog_media_import
expect_validation_failure shared-runtime-catalog-credentials reuse_runtime_catalog_credentials
expect_validation_failure shared-runtime-mergin-password reuse_runtime_mergin_password

printf '\n' >>"${generated_dir}/topomare-realm.json"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a stale rendered realm' >&2
  exit 1
fi
TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" "${runtime_dir}/scripts/render-realm.sh" >/dev/null

rendered="$(docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" --profile operator config)"
[[ "$(grep -c 'host_ip: 127.0.0.1' <<<"${rendered}")" -eq 7 ]]
[[ "$(grep -c 'published:' <<<"${rendered}")" -eq 7 ]]
grep -q 'published: "13200"' <<<"${rendered}"
grep -q 'published: "58080"' <<<"${rendered}"
grep -q 'published: "59000"' <<<"${rendered}"
grep -q 'published: "3213"' <<<"${rendered}"
[[ "${rendered}" != *'host-gateway'* ]]
grep -q 'TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN: http://media-gateway:59090' <<<"${rendered}"
grep -q 'TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN: https://rockdevphotos.topomare.de' <<<"${rendered}"
grep -q 'TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN: http://media-gateway:59090' <<<"${rendered}"
grep -q 'TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN: http://media-gateway:59090' <<<"${rendered}"
grep -q 'TOPOMARE_OPERATOR_CONSOLE_ORIGIN: https://wabp.topomare.de' <<<"${rendered}"
grep -q 'TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN: https://wa-bot-operator-console.tailfc55f6.ts.net' <<<"${rendered}"
grep -q 'TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL: https://rockdevdraw.topomare.de' <<<"${rendered}"
grep -q 'TOPOMARE_CLIMBING_INGEST_ORIGIN: https://rockingest.topomare.de' <<<"${rendered}"
[[ "${rendered}" != *'TOPOMARE_CLIMBING_INGEST_TAILSCALE_ORIGIN'* ]]
grep -q 'TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED: "0"' <<<"${rendered}"
grep -q 'target: /run/secrets/climbing-ingest-oidc-client-secret' <<<"${rendered}"
grep -q 'target: /run/secrets/catalog-database-url' <<<"${rendered}"
grep -q 'target: /run/secrets/mergin-worker-database-password' <<<"${rendered}"
grep -q 'target: /run/secrets/mergin-import-token' <<<"${rendered}"
grep -q 'target: /run/secrets/mergin-protected-promotion-token' <<<"${rendered}"
grep -q 'target: /run/secrets/drawpile-export-write-token' <<<"${rendered}"
grep -q 'target: /run/secrets/catalog-source-read-token' <<<"${rendered}"
grep -q 'target: /run/secrets/catalog-copy-token' <<<"${rendered}"
grep -q 'target: /contracts/provision-service-database-roles.sql' <<<"${rendered}"
grep -q 'target: /contracts/provision-service-database-roles.sh' <<<"${rendered}"
grep -q 'target: /contracts/provision-media-retention-access.sql' <<<"${rendered}"
grep -q 'target: /contracts/provision-media-retention-access.sh' <<<"${rendered}"
[[ "${rendered}" != *'/var/run/docker.sock'* ]]
[[ "${rendered}" != *'published: "5432"'* ]]

compose_model="${test_dir}/compose-model.json"
docker compose --env-file "${fixture_env}" --file "${runtime_dir}/compose.yaml" \
  --profile operator config --format json >"${compose_model}"
node --input-type=module - "${compose_model}" "$(id -u):$(id -g)" <<'NODE'
import { readFile } from "node:fs/promises";
const model = JSON.parse(await readFile(process.argv[2], "utf8"));
const expectedFixtureUser = process.argv[3];
const api = model.services?.api;
const keycloak = model.services?.keycloak;
const worker = model.services?.["media-retention-worker"];
const gateway = model.services?.["media-gateway"];
const hub = model.services?.["hub-web"];
const catalog = model.services?.["catalog-web"];
const rockdev = model.services?.["rockdev-web"];
const serviceRoleProvisioner = model.services?.["provision-service-database-roles"];
const retentionRoleProvisioner = model.services?.["provision-media-retention-access"];
const mediaControlNetwork = model.networks?.["media-control"];
const browserControlNetwork = model.networks?.["browser-control"];
const hostPublicationNetwork = model.networks?.["host-publication"];
const ordinaryEgressNetwork = model.networks?.egress;
const mediaControlMembers = Object.entries(model.services ?? {})
  .filter(([, service]) => Object.hasOwn(service.networks ?? {}, "media-control"))
  .map(([name]) => name)
  .sort();
const browserControlMembers = Object.entries(model.services ?? {})
  .filter(([, service]) => Object.hasOwn(service.networks ?? {}, "browser-control"))
  .map(([name]) => name)
  .sort();
const hostPublicationMembers = Object.entries(model.services ?? {})
  .filter(([, service]) => Object.hasOwn(service.networks ?? {}, "host-publication"))
  .map(([name]) => name)
  .sort();
const ordinaryEgressMembers = Object.entries(model.services ?? {})
  .filter(([, service]) => Object.hasOwn(service.networks ?? {}, "egress"))
  .map(([name]) => name)
  .sort();
const expectedGatewayMounts = new Map([
  ["/data", false],
  ["/run/secrets/service-token", true],
  ["/run/secrets/retention-service-token", true],
  ["/run/secrets/mergin-import-token", true],
  ["/run/secrets/mergin-protected-promotion-token", true],
  ["/run/secrets/drawpile-export-write-token", true],
  ["/run/secrets/catalog-source-read-token", true],
  ["/run/secrets/catalog-copy-token", true],
  ["/run/secrets/capability-hmac-key", true],
]);
const gatewayVolumes = gateway?.volumes ?? [];
const gatewayTargets = gatewayVolumes.map((volume) => volume.target);
const gatewayMountsComply = gatewayVolumes.length === 9
  && expectedGatewayMounts.size === 9
  && new Set(gatewayTargets).size === 9
  && gatewayVolumes.every((volume) => {
    if (!expectedGatewayMounts.has(volume.target)) return false;
    return volume.type === "bind"
      && (volume.read_only === true) === expectedGatewayMounts.get(volume.target)
      && volume.bind?.create_host_path === false;
  });
const apiCatalogCopyMounts = (api?.volumes ?? [])
  .filter((volume) => volume.target === "/run/secrets/catalog-copy-token");
const apiCatalogCopyMountComplies = apiCatalogCopyMounts.length === 1
  && apiCatalogCopyMounts[0].type === "bind"
  && apiCatalogCopyMounts[0].read_only === true
  && apiCatalogCopyMounts[0].bind?.create_host_path === false;
if (
  api?.environment?.TOPOMARE_OPERATOR_CONSOLE_ORIGIN !== "https://wabp.topomare.de" ||
  api?.environment?.TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN !==
    "https://wa-bot-operator-console.tailfc55f6.ts.net"
) {
  throw new Error("Central operator-console origin policy drifted");
}
if (!api || !keycloak || !worker || !gateway || !hub || !catalog || !rockdev
  || mediaControlNetwork?.internal !== true
  || mediaControlMembers.join(",") !== "api,media-gateway,media-retention-worker"
  || browserControlNetwork?.internal !== true
  || browserControlNetwork?.name !== "topomare-browser-control"
  || browserControlMembers.join(",") !== "api"
  || hostPublicationNetwork?.external !== true
  || hostPublicationNetwork?.name !== "topomare-host-publication"
  || hostPublicationMembers.join(",") !== "catalog-web,hub-web,keycloak,media-gateway,rockdev-web"
  || ordinaryEgressNetwork?.external !== true
  || ordinaryEgressNetwork?.name !== "topomare-ordinary-egress"
  || ordinaryEgressMembers.join(",") !== "api"
  || Object.values(model.services ?? {}).some((service) =>
    JSON.stringify(service.dns) !== JSON.stringify(["127.0.0.1"]))
  || !serviceRoleProvisioner || serviceRoleProvisioner.read_only !== true
  || serviceRoleProvisioner.privileged === true
  || serviceRoleProvisioner.ports !== undefined
  || serviceRoleProvisioner.pids_limit !== 128
  || serviceRoleProvisioner.mem_limit !== "536870912"
  || serviceRoleProvisioner.cap_drop?.join(",") !== "ALL"
  || !serviceRoleProvisioner.security_opt?.includes("no-new-privileges:true")
  || Object.keys(serviceRoleProvisioner.networks ?? {}).join(",") !== "backend"
  || serviceRoleProvisioner.volumes?.length !== 6
  || serviceRoleProvisioner.volumes.some((volume) => volume.type !== "bind"
    || volume.read_only !== true || volume.bind?.create_host_path !== false)
  || !retentionRoleProvisioner || retentionRoleProvisioner.read_only !== true
  || retentionRoleProvisioner.privileged === true
  || retentionRoleProvisioner.ports !== undefined
  || retentionRoleProvisioner.pids_limit !== 128
  || retentionRoleProvisioner.mem_limit !== "536870912"
  || retentionRoleProvisioner.cap_drop?.join(",") !== "ALL"
  || !retentionRoleProvisioner.security_opt?.includes("no-new-privileges:true")
  || retentionRoleProvisioner.user !== expectedFixtureUser
  || Object.keys(retentionRoleProvisioner.networks ?? {}).join(",") !== "backend"
  || retentionRoleProvisioner.volumes?.length !== 4
  || retentionRoleProvisioner.volumes.some((volume) => volume.type !== "bind"
    || volume.read_only !== true || volume.bind?.create_host_path !== false)
  || worker.read_only !== true || worker.privileged === true
  || worker.ports !== undefined || worker.expose !== undefined
  || worker.pids_limit !== 128 || worker.mem_limit !== "536870912"
  || worker.cap_drop?.join(",") !== "ALL"
  || !worker.security_opt?.includes("no-new-privileges:true")
  || Object.keys(api.networks ?? {}).sort().join(",") !== "backend,browser-control,egress,media-control"
  || api.networks?.["browser-control"]?.aliases?.join(",") !== "topomare-central-api"
  || api.networks?.egress?.ipv4_address !== "172.30.253.2"
  || JSON.stringify(api.dns) !== JSON.stringify(["127.0.0.1"])
  || JSON.stringify(api.extra_hosts) !== JSON.stringify([
    "auth.topomare.de=1.1.1.1",
    "auth.topomare.de=8.8.8.8",
  ])
  || Object.keys(keycloak.networks ?? {}).sort().join(",") !== "backend,host-publication"
  || JSON.stringify(keycloak.dns) !== JSON.stringify(["127.0.0.1"])
  || api.environment?.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_CONTROL_ORIGIN !== "http://media-gateway:59090"
  || api.environment?.TOPOMARE_ROCKDEV_MEDIA_GATEWAY_PUBLIC_ORIGIN !== "https://rockdevphotos.topomare.de"
  || api.environment?.TOPOMARE_CATALOG_MEDIA_GATEWAY_CONTROL_ORIGIN !== "http://media-gateway:59090"
  || Object.keys(worker.networks ?? {}).sort().join(",") !== "backend,media-control"
  || worker.extra_hosts !== undefined
  || worker.environment?.TOPOMARE_MEDIA_RETENTION_GATEWAY_CONTROL_ORIGIN !== "http://media-gateway:59090"
  || Object.keys(gateway.networks ?? {}).sort().join(",") !== "host-publication,media-control"
  || JSON.stringify(gateway.dns) !== JSON.stringify(["127.0.0.1"])
  || Object.keys(hub.networks ?? {}).sort().join(",") !== "frontend,host-publication"
  || Object.keys(catalog.networks ?? {}).sort().join(",") !== "frontend,host-publication"
  || Object.keys(rockdev.networks ?? {}).sort().join(",") !== "frontend,host-publication"
  || [hub, catalog, rockdev].some((service) =>
    JSON.stringify(service.dns) !== JSON.stringify(["127.0.0.1"]))
  || gateway.environment?.TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN !== "https://rockdevphotos.topomare.de"
  || worker.volumes?.length !== 2
  || worker.volumes.some((volume) => volume.type !== "bind"
    || volume.read_only !== true || volume.bind?.create_host_path !== false)
  || !apiCatalogCopyMountComplies
  || !gatewayMountsComply
  || JSON.stringify(model).includes("/var/run/docker.sock")) {
  throw new Error("operator, runtime, publication, or ordinary-egress Compose isolation drifted");
}
NODE

mv -- "${secret_dir}/hub-oidc-client-secret" "${secret_dir}/hub-secret-real"
ln -s -- "${secret_dir}/hub-secret-real" "${secret_dir}/hub-oidc-client-secret"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" >/dev/null 2>&1; then
  echo 'validator accepted a symlink secret' >&2
  exit 1
fi

printf 'platform runtime policy tests passed\n'
