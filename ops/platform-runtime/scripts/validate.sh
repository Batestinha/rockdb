#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

require_running_bindings=0
case "${1:-}" in
  '') ;;
  --require-running-bindings)
    [[ "$#" -eq 1 ]] || platform_die "usage: validate.sh [--require-running-bindings]"
    require_running_bindings=1
    ;;
  *) platform_die "usage: validate.sh [--require-running-bindings]" ;;
esac

platform_require_command docker
platform_require_command base64
platform_require_command cmp
platform_require_command mktemp
platform_require_command node
platform_require_command stat
platform_require_command realpath
platform_load_env

validate_exact_tailscale_origin() {
  node --input-type=module --eval '
    const value = process.argv[1];
    const origin = new URL(value);
    const labels = origin.hostname.toLowerCase().split(".");
    const validLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
    if (
      value !== origin.origin || origin.protocol !== "https:" || origin.port ||
      origin.username || origin.password || labels.length < 4 ||
      labels.at(-2) !== "ts" || labels.at(-1) !== "net" ||
      labels.slice(0, -2).some((label) => !validLabel.test(label))
    ) process.exit(64);
  ' "$1"
}

test_disposable="${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}"
if [[ "${test_disposable}" != 1 && "${EUID}" -ne 0 ]]; then
  platform_die "production validation requires the narrowly scoped deployment root"
fi
if [[ "${test_disposable}" != 1 ]]; then
  "${script_dir}/host-publication.sh" validate >/dev/null
fi
"${script_dir}/ordinary-egress.sh" validate-config >/dev/null
if [[ "${test_disposable}" != 1 ]]; then
  "${script_dir}/ordinary-egress.sh" validate >/dev/null
fi

[[ "${TOPOMARE_API_LOOPBACK_PORT:-}" == 13200 ]] ||
  platform_die "API host-loopback port must be 13200 for the versioned gateway"

required_images=(
  TOPOMARE_POSTGRES_IMAGE TOPOMARE_KEYCLOAK_IMAGE TOPOMARE_API_IMAGE
  TOPOMARE_OPERATOR_IMAGE TOPOMARE_HUB_WEB_IMAGE TOPOMARE_CATALOG_WEB_IMAGE
  TOPOMARE_ROCKDEV_WEB_IMAGE TOPOMARE_MEDIA_GATEWAY_IMAGE
  TOPOMARE_MEDIA_RETENTION_WORKER_IMAGE
)
for key in "${required_images[@]}"; do
  value="${!key:-}"
  [[ "${value}" =~ @sha256:[0-9a-f]{64}$ ]] || platform_die "${key} must use an immutable image digest"
  [[ "${value}" != *@sha256:0000000000000000000000000000000000000000000000000000000000000000 ]] ||
    platform_die "${key} still contains the example digest"
  [[ "${value}" != *example.invalid* ]] || platform_die "${key} still uses the reserved example registry"
done

node "${platform_runtime_dir}/scripts/validate-ghcr-images.mjs" deploy \
  "${TOPOMARE_API_IMAGE:-}" \
  "${TOPOMARE_MEDIA_GATEWAY_IMAGE:-}" \
  "${TOPOMARE_MEDIA_RETENTION_WORKER_IMAGE:-}" \
  "${TOPOMARE_OPERATOR_IMAGE:-}" \
  "${TOPOMARE_HUB_WEB_IMAGE:-}" \
  "${TOPOMARE_CATALOG_WEB_IMAGE:-}" \
  "${TOPOMARE_ROCKDEV_WEB_IMAGE:-}"

for uid_key in TOPOMARE_POSTGRES_UID TOPOMARE_POSTGRES_GID TOPOMARE_KEYCLOAK_UID \
  TOPOMARE_KEYCLOAK_GID TOPOMARE_OPERATOR_UID TOPOMARE_OPERATOR_GID; do
  [[ "${!uid_key:-}" =~ ^[1-9][0-9]*$ ]] || platform_die "${uid_key} must be a positive numeric ID"
done
for uid_key in TOPOMARE_MEDIA_GATEWAY_UID TOPOMARE_MEDIA_GATEWAY_GID; do
  [[ "${!uid_key:-}" =~ ^[1-9][0-9]*$ ]] || platform_die "${uid_key} must be a positive numeric ID"
done
for uid_key in TOPOMARE_MEDIA_RETENTION_WORKER_UID TOPOMARE_MEDIA_RETENTION_WORKER_GID; do
  [[ "${!uid_key:-}" =~ ^[1-9][0-9]*$ ]] || platform_die "${uid_key} must be a positive numeric ID"
done
if [[ "${test_disposable}" != 1 ]]; then
  [[ "${TOPOMARE_MEDIA_RETENTION_WORKER_UID}:${TOPOMARE_MEDIA_RETENTION_WORKER_GID}" == \
     '10003:10003' ]] ||
    platform_die "production media retention worker identity must remain 10003:10003"
fi

postgres_secrets=(
  TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE
  TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE
  TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE
)
keycloak_secrets=(
  TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_RUNTIME_FILE
  TOPOMARE_KEYCLOAK_REALM_FILE
)
operator_secrets=(
  TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE
  TOPOMARE_OWNER_DATABASE_URL_FILE TOPOMARE_RUNTIME_DATABASE_URL_FILE
  TOPOMARE_CATALOG_DATABASE_URL_FILE
  TOPOMARE_HUB_OIDC_CLIENT_SECRET_FILE TOPOMARE_GALLERY_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_CATALOG_OIDC_CLIENT_SECRET_FILE TOPOMARE_ROCKDEV_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_OPERATOR_CONSOLE_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_CLIMBING_INGEST_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_WABP_GALLERY_SERVICE_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_PIWIGO_GALLERY_CALLBACK_OIDC_CLIENT_SECRET_FILE
  TOPOMARE_DRAWPILE_SIGNING_PRIVATE_KEY_FILE TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE
  TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE
  TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE
)
media_gateway_secrets=(
  TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE
  TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE
)
media_retention_worker_secrets=(
  TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE
  TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE
)
for key in "${postgres_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_POSTGRES_UID}"
done
for key in "${keycloak_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_KEYCLOAK_UID}"
done
for key in "${operator_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_OPERATOR_UID}"
done
for key in "${media_gateway_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_MEDIA_GATEWAY_UID}"
done
for key in "${media_retention_worker_secrets[@]}"; do
  [[ -n "${!key:-}" ]] || platform_die "${key} is required"
  platform_require_secret_file "${!key}" "${TOPOMARE_MEDIA_RETENTION_WORKER_UID}"
done
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${platform_runtime_env_file}")" == 0 ]] ||
    platform_die "production environment file must be root-owned"
  for key in "${postgres_secrets[@]}" "${keycloak_secrets[@]}" "${operator_secrets[@]}" \
    "${media_gateway_secrets[@]}" "${media_retention_worker_secrets[@]}"; do
    parent="$(dirname -- "${!key}")"
    [[ -d "${parent}" && ! -L "${parent}" && "$(realpath -e -- "${parent}")" == "${parent}" ]] ||
      platform_die "secret parent must be an absolute non-symlink directory: ${parent}"
    [[ "$(stat -c '%u:%a' -- "${parent}")" == '0:700' ]] ||
      platform_die "secret parent must be root-owned mode 0700: ${parent}"
  done
  unset parent
fi
cmp --silent -- "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE}" \
  "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_RUNTIME_FILE}" ||
  platform_die "the separately owned Keycloak database password files differ"
cmp --silent -- "${TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE}" \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE}" ||
  platform_die "the separately owned Postgres owner password files differ"
runtime_database_password="$(<"${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}")"
catalog_database_password="$(<"${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}")"
mergin_database_password="$(<"${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE}")"
[[ "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}" != \
   "${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}" \
   && "$(stat -c '%d:%i' -- "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}")" != \
      "$(stat -c '%d:%i' -- "${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}")" \
   && "${runtime_database_password}" != "${catalog_database_password}" \
   && "${runtime_database_password}" != "${mergin_database_password}" \
   && "${catalog_database_password}" != "${mergin_database_password}" \
   && "$(stat -c '%d:%i' -- "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}")" != \
      "$(stat -c '%d:%i' -- "${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE}")" \
   && "$(stat -c '%d:%i' -- "${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}")" != \
      "$(stat -c '%d:%i' -- "${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE}")" \
   && "$(stat -c '%d:%i' -- "${TOPOMARE_RUNTIME_DATABASE_URL_FILE}")" != \
      "$(stat -c '%d:%i' -- "${TOPOMARE_CATALOG_DATABASE_URL_FILE}")" ]] ||
  platform_die "runtime, Catalog publication, and Mergin worker credentials must be distinct files and values"
unset runtime_database_password catalog_database_password mergin_database_password
cmp --silent -- "${TOPOMARE_ROCKDEV_MEDIA_GATEWAY_TOKEN_FILE}" \
  "${TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE}" ||
  platform_die "the separately owned media gateway service-token files differ"

media_service_token="$(<"${TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE}")"
[[ "${media_service_token}" =~ ^[A-Za-z0-9._~-]{32,512}$ ]] ||
  platform_die "media gateway service token has an invalid format"
media_retention_token="$(<"${TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE}")"
[[ "${media_retention_token}" =~ ^[A-Za-z0-9._~-]{32,512}$ ]] ||
  platform_die "media gateway retention token has an invalid format"
media_retention_token_size="$(stat -c '%s' -- \
  "${TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE}")"
[[ "${media_retention_token_size}" -eq "${#media_retention_token}" \
   || "${media_retention_token_size}" -eq $((${#media_retention_token} + 1)) ]] ||
  platform_die "media gateway retention token must have at most one trailing newline"
media_mergin_token="$(<"${TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE}")"
media_mergin_promotion_token="$(<"${TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE}")"
media_drawpile_token="$(<"${TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE}")"
media_catalog_token="$(<"${TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE}")"
media_catalog_copy_token="$(<"${TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE}")"
for value in "${media_mergin_token}" "${media_mergin_promotion_token}" \
  "${media_drawpile_token}" "${media_catalog_token}" \
  "${media_catalog_copy_token}"; do
  [[ "${value}" =~ ^[A-Za-z0-9._~-]{32,512}$ ]] ||
    platform_die "media gateway source authority token has an invalid format"
done
media_authority_files=(
  "${TOPOMARE_MEDIA_GATEWAY_SERVICE_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_MERGIN_IMPORT_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_MERGIN_PROTECTED_PROMOTION_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_DRAWPILE_EXPORT_WRITE_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_CATALOG_SOURCE_READ_TOKEN_FILE}"
  "${TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE}"
)
media_authority_values=(
  "${media_service_token}" "${media_retention_token}" "${media_mergin_token}"
  "${media_mergin_promotion_token}" "${media_drawpile_token}" "${media_catalog_token}"
  "${media_catalog_copy_token}"
)
for ((left = 0; left < ${#media_authority_files[@]}; left++)); do
  for ((right = left + 1; right < ${#media_authority_files[@]}; right++)); do
    [[ "${media_authority_files[left]}" != "${media_authority_files[right]}" \
       && "$(stat -c '%d:%i' -- "${media_authority_files[left]}")" != \
          "$(stat -c '%d:%i' -- "${media_authority_files[right]}")" \
       && "${media_authority_values[left]}" != "${media_authority_values[right]}" ]] ||
      platform_die "media gateway authorities require distinct files, inodes, and values"
  done
done
cmp --silent -- "${TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE}" \
  "${TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE}" ||
  platform_die "the separately owned Catalog-copy token files differ"
[[ "$(stat -c '%d:%i' -- "${TOPOMARE_CATALOG_MEDIA_GATEWAY_COPY_TOKEN_FILE}")" != \
   "$(stat -c '%d:%i' -- "${TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_TOKEN_FILE}")" ]] ||
  platform_die "Catalog-copy client and gateway token copies require separate private inodes"
cmp --silent -- "${TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE}" \
  "${TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE}" ||
  platform_die "gateway-owned and worker-owned retention token files differ"
media_retention_database_password="$(<"${TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE}")"
media_retention_database_password_size="$(stat -c '%s' -- \
  "${TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE}")"
[[ "${media_retention_database_password_size}" -eq \
     "${#media_retention_database_password}" \
   || "${media_retention_database_password_size}" -eq \
     $((${#media_retention_database_password} + 1)) ]] ||
  platform_die "media retention database password must have at most one trailing newline"
[[ "$(stat -c '%d:%i' -- "${TOPOMARE_MEDIA_GATEWAY_RETENTION_SERVICE_TOKEN_FILE}")" != \
   "$(stat -c '%d:%i' -- "${TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE}")" \
   && "$(stat -c '%d:%i' -- "${TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE}")" != \
      "$(stat -c '%d:%i' -- "${TOPOMARE_MEDIA_RETENTION_GATEWAY_TOKEN_FILE}")" \
   && "${media_retention_database_password}" != "${media_retention_token}" ]] ||
  platform_die "retention credentials must use separate private inodes and values"
media_capability_key="$(<"${TOPOMARE_MEDIA_GATEWAY_CAPABILITY_HMAC_KEY_FILE}")"
[[ "${media_capability_key}" =~ ^[A-Za-z0-9+/]{43}=$ ]] ||
  platform_die "media gateway capability key must be canonical base64 for 32 bytes"
[[ "$(printf '%s' "${media_capability_key}" | base64 --decode | wc -c)" -eq 32 ]] ||
  platform_die "media gateway capability key must decode to exactly 32 bytes"
unset media_service_token media_retention_token media_mergin_token \
  media_mergin_promotion_token media_drawpile_token \
  media_catalog_token media_catalog_copy_token media_capability_key media_authority_files media_authority_values value \
  media_retention_database_password media_retention_database_password_size \
  media_retention_token_size left right

[[ "${TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256:-}" =~ ^[a-f0-9]{64}$ ]] ||
  platform_die "media gateway decoder digest must be lowercase SHA-256"
[[ "${TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256}" != \
  0000000000000000000000000000000000000000000000000000000000000000 ]] ||
  platform_die "media gateway decoder digest still uses the example value"
if [[ "${test_disposable}" != 1 ]]; then
  image_decoder_output="$(docker run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --entrypoint node \
    "${TOPOMARE_MEDIA_GATEWAY_IMAGE}" \
    services/media-gateway/dist/print-decoder-digest.js)" ||
    platform_die "media gateway decoder attestation could not run in the pinned image"
  image_decoder_digest="${image_decoder_output%% *}"
  [[ "${image_decoder_digest}" == \
     "${TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256}" ]] ||
    platform_die "pinned media gateway image has an unreviewed decoder digest"
  unset image_decoder_output image_decoder_digest
  [[ "$(docker image inspect --format '{{.Config.User}}' \
    "${TOPOMARE_MEDIA_RETENTION_WORKER_IMAGE}")" == '10003:10003' ]] ||
    platform_die "pinned media retention worker image has an unexpected runtime identity"
  docker run --rm --network none --read-only --cap-drop ALL \
    --security-opt no-new-privileges:true --entrypoint node \
    "${TOPOMARE_MEDIA_RETENTION_WORKER_IMAGE}" --input-type=module --eval '
      const [{ MediaCleanupClaimSchema }, worker, database, gateway] = await Promise.all([
        import("./packages/contracts/dist/index.js"),
        import("./services/media-retention-worker/dist/worker.js"),
        import("./services/media-retention-worker/dist/database.js"),
        import("./services/media-retention-worker/dist/gateway.js")
      ]);
      if (process.getuid() !== 10003 || process.getgid() !== 10003
        || typeof MediaCleanupClaimSchema?.safeParse !== "function"
        || typeof worker.MediaRetentionWorker !== "function"
        || typeof database.MediaRetentionDatabase !== "function"
        || typeof gateway.MediaRetentionGatewayClient !== "function") process.exit(1);
    ' || platform_die "pinned media retention worker image failed its isolated executable smoke"
fi

for password_file in \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_KEYCLOAK_DATABASE_PASSWORD_INIT_FILE}" \
  "${TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE}"; do
  password="$(<"${password_file}")"
  [[ "${password}" =~ ^[A-Za-z0-9_-]{32,256}$ ]] ||
    platform_die "database passwords must use 32-256 URL/pgpass-safe characters"
done
unset password

[[ "${TOPOMARE_OIDC_ISSUER:-}" == 'https://auth.topomare.de/realms/topomare' ]] ||
  platform_die "production issuer must be https://auth.topomare.de/realms/topomare"
[[ "${TOPOMARE_KEYCLOAK_ORIGIN:-}" == 'https://auth.topomare.de' ]] ||
  platform_die "production Keycloak origin must be https://auth.topomare.de"
[[ "${TOPOMARE_OIDC_ISSUER}" == "${TOPOMARE_KEYCLOAK_ORIGIN}/realms/topomare" ]] ||
  platform_die "OIDC issuer must be the Topomare realm below the Keycloak origin"
[[ "${TOPOMARE_HUB_ORIGIN:-}" == 'https://topomare.de' ]] || platform_die "unexpected hub origin"
[[ "${TOPOMARE_GALLERY_ORIGIN:-}" == 'https://gallery.topomare.de' ]] || platform_die "unexpected Gallery origin"
[[ "${TOPOMARE_CATALOG_ORIGIN:-}" == 'https://rockdb.topomare.de' ]] || platform_die "unexpected Catalog origin"
[[ "${TOPOMARE_ROCKDEV_ORIGIN:-}" == 'https://rockdev.topomare.de' ]] || platform_die "unexpected Rockdev origin"
[[ "${TOPOMARE_OPERATOR_CONSOLE_ORIGIN:-}" == 'https://wabp.topomare.de' ]] ||
  platform_die "unexpected operator-console canonical origin"
validate_exact_tailscale_origin "${TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN:-}" ||
  platform_die "operator-console alternate must be one exact Tailscale origin"
[[ "${TOPOMARE_OPERATOR_CONSOLE_TAILSCALE_ORIGIN}" == \
   'https://wa-bot-operator-console.tailfc55f6.ts.net' ]] ||
  platform_die "operator-console alternate must use the reviewed Tailscale hostname"
[[ "${TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID:-}" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$ ]] ||
  platform_die "operator-console owner must be one canonical UUID"
[[ "${TOPOMARE_OPERATOR_CONSOLE_OWNER_USER_ID}" != 00000000-0000-4000-8000-000000000001 ]] ||
  platform_die "operator-console owner still uses the reserved placeholder UUID"
[[ "${TOPOMARE_CLIMBING_INGEST_ORIGIN:-}" == 'https://rockingest.topomare.de' ]] ||
  platform_die "unexpected climbing-ingest canonical origin"

for url_key in TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN \
  TOPOMARE_ROCKDEV_MERGIN_URL TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL \
  TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE; do
  url="${!url_key:-}"
  [[ "${url}" == https://* && "${url}" != *example.invalid* && "${url}" != *.invalid* \
     && "${url}" != *.test/* && "${url}" != *'@'* ]] ||
    platform_die "${url_key} must be a non-reserved HTTPS URL"
done
unset url
[[ "${TOPOMARE_MEDIA_GATEWAY_PUBLIC_ORIGIN}" == \
   'https://rockdevphotos.topomare.de' ]] ||
  platform_die "protected-media origin must be https://rockdevphotos.topomare.de"
[[ "${TOPOMARE_MEDIA_GATEWAY_CONTROL_ORIGIN:-}" == \
   'http://media-gateway:59090' ]] ||
  platform_die "media gateway control origin must be http://media-gateway:59090"
[[ "${TOPOMARE_ROCKDEV_MERGIN_URL}" == \
   'https://rockdevmap.topomare.de/projects/topomare/rockdev' ]] ||
  platform_die "Rockdev Mergin URL must identify the canonical project"
[[ "${TOPOMARE_ROCKDEV_DRAWPILE_CLIENT_URL}" == \
   'https://rockdevdraw.topomare.de' ]] ||
  platform_die "Rockdev Drawpile client must use its canonical origin"
[[ "${TOPOMARE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE}" == \
   'https://rockdb.topomare.de/review/proposals/{proposalId}' ]] ||
  platform_die "Rockdev Catalog review URL must use the canonical Catalog origin"
[[ "${TOPOMARE_ROCKDEV_MAP_TILE_URL_TEMPLATE}" == \
   'https://tile.openstreetmap.org/{z}/{x}/{y}.png' ]] ||
  platform_die "Rockdev map tiles must use the approved OpenStreetMap template"
[[ "${TOPOMARE_ROCKDEV_MAP_TILE_ATTRIBUTION}" == \
   '© OpenStreetMap contributors' ]] ||
  platform_die "Rockdev map tiles must retain the approved OpenStreetMap attribution"
[[ "${TOPOMARE_CATALOG_MEDIA_IMPORT_ENABLED:-}" == 0 ]] ||
  platform_die "Catalog topo-media import must remain disabled for the supported launch"
[[ "${TOPOMARE_MEDIA_GATEWAY_CATALOG_COPY_VERIFIER_ID:-}" =~ \
   ^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$ ]] ||
  platform_die "Catalog-copy verifier ID has an invalid format"

for numeric_contract in \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS \
  TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES; do
  [[ "${!numeric_contract:-}" =~ ^[1-9][0-9]*$ ]] ||
    platform_die "${numeric_contract} must be a positive integer"
done
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_UPLOADS <= 32 )) ||
  platform_die "media gateway upload concurrency exceeds the reviewed maximum"
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_FINALIZATIONS <= 16 )) ||
  platform_die "media gateway finalization concurrency exceeds the reviewed maximum"
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_READS <= 64 )) ||
  platform_die "media gateway read concurrency exceeds the reviewed maximum"
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_WRITES <= 16 )) ||
  platform_die "media gateway source-write concurrency exceeds the reviewed maximum"
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_SOURCE_READS <= 32 )) ||
  platform_die "media gateway source-read concurrency exceeds the reviewed maximum"
(( TOPOMARE_MEDIA_GATEWAY_MAX_CONCURRENT_CATALOG_COPIES <= 16 )) ||
  platform_die "media gateway Catalog-copy concurrency exceeds the reviewed maximum"

for numeric_contract in \
  TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS \
  TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS \
  TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS; do
  [[ "${!numeric_contract:-}" =~ ^[1-9][0-9]*$ ]] ||
    platform_die "${numeric_contract} must be a positive integer"
done
(( TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS >= 250 \
   && TOPOMARE_MEDIA_RETENTION_POLL_MILLISECONDS <= 60000 )) ||
  platform_die "media retention poll interval is outside the reviewed bounds"
(( TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS >= 30 \
   && TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS <= 900 )) ||
  platform_die "media retention lease is outside the reviewed bounds"
(( TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS >= 250 \
   && TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS <= 30000 )) ||
  platform_die "media retention gateway timeout is outside the reviewed bounds"
(( TOPOMARE_MEDIA_RETENTION_LEASE_SECONDS * 1000 >= \
   TOPOMARE_MEDIA_RETENTION_GATEWAY_TIMEOUT_MILLISECONDS + 30000 )) ||
  platform_die "media retention lease lacks the required gateway timeout margin"

[[ -d "${TOPOMARE_POSTGRES_DATA_DIR:-}" && ! -L "${TOPOMARE_POSTGRES_DATA_DIR}" ]] ||
  platform_die "Postgres data path must be a real directory"
canonical_data_dir="$(realpath -e -- "${TOPOMARE_POSTGRES_DATA_DIR}")"
if [[ "${test_disposable}" == 1 ]]; then
  [[ "${canonical_data_dir}" == /tmp/topomare-platform-runtime-test.*/* ]] ||
    platform_die "disposable Postgres data path is outside the exact test root"
else
  [[ "${canonical_data_dir}" == /var/lib/topomare/postgres || "${canonical_data_dir}" == /srv/topomare/postgres ]] ||
    platform_die "Postgres data path must be the approved dedicated directory"
fi
[[ "$(stat -c '%a' -- "${canonical_data_dir}")" == 700 ]] || platform_die "Postgres data path must have mode 0700"

[[ -d "${TOPOMARE_MEDIA_GATEWAY_DATA_DIR:-}" && ! -L "${TOPOMARE_MEDIA_GATEWAY_DATA_DIR}" ]] ||
  platform_die "protected-media data path must be a real directory"
canonical_media_dir="$(realpath -e -- "${TOPOMARE_MEDIA_GATEWAY_DATA_DIR}")"
if [[ "${test_disposable}" == 1 ]]; then
  [[ "${canonical_media_dir}" == /tmp/topomare-platform-runtime-test.*/* ]] ||
    platform_die "disposable protected-media data path is outside the exact test root"
else
  [[ "${canonical_media_dir}" == /var/lib/topomare/media || \
     "${canonical_media_dir}" == /srv/topomare/media ]] ||
    platform_die "protected-media data path must be the approved dedicated directory"
fi
[[ "$(stat -c '%a' -- "${canonical_media_dir}")" == 700 ]] ||
  platform_die "protected-media data path must have mode 0700"
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${canonical_media_dir}")" == "${TOPOMARE_MEDIA_GATEWAY_UID}" ]] ||
    platform_die "protected-media data path must be owned by TOPOMARE_MEDIA_GATEWAY_UID"
fi
if [[ "${test_disposable}" != 1 ]]; then
  [[ "$(stat -c '%u' -- "${canonical_data_dir}")" == "${TOPOMARE_POSTGRES_UID}" ]] ||
    platform_die "Postgres data path must be owned by TOPOMARE_POSTGRES_UID"
  [[ -s "${canonical_data_dir}/PG_VERSION" ]] ||
    platform_die "normal runtime validation requires an initialized Postgres cluster"
  [[ ! -e "${TOPOMARE_POSTGRES_INITIALIZE_SENTINEL_FILE}" ]] ||
    platform_die "Postgres initialization sentinel must be retired"
  [[ ! -e "${TOPOMARE_KEYCLOAK_BOOTSTRAP_ADMIN_PASSWORD_FILE}" ]] ||
    platform_die "temporary Keycloak bootstrap credential must be retired"
fi

registry="${TOPOMARE_APPLICATION_REGISTRY_FILE:-}"
[[ "${registry}" == /* && -f "${registry}" && ! -L "${registry}" ]] ||
  platform_die "application registry must be an absolute regular non-symlink"
platform_require_secret_file "${registry}" "${TOPOMARE_OPERATOR_UID}"
if [[ "${test_disposable}" != 1 ]]; then
  registry_parent="$(dirname -- "${registry}")"
  [[ -d "${registry_parent}" && ! -L "${registry_parent}" \
     && "$(realpath -e -- "${registry_parent}")" == "${registry_parent}" \
     && "$(stat -c '%u:%a' -- "${registry_parent}")" == '0:700' ]] ||
    platform_die "application registry parent must be root-owned mode 0700 and non-symlink"
fi

repository_root="$(cd -- "${platform_runtime_dir}/../.." && pwd)"
validation_dir="$(mktemp -d /tmp/topomare-platform-runtime-validate.XXXXXX)"
cleanup() { find "${validation_dir}" -depth -delete; }
trap cleanup EXIT
(
  cd -- "${repository_root}"
  node ops/keycloak/render-realm.mjs --output "${validation_dir}/realm.json" >/dev/null
)
cmp --silent -- "${validation_dir}/realm.json" "${TOPOMARE_KEYCLOAK_REALM_FILE}" ||
  platform_die "rendered Keycloak realm is stale for the current environment and secrets"
registry_sha="$(node "${platform_runtime_dir}/scripts/validate-release-inputs.mjs" \
  "${registry}" \
  "${TOPOMARE_OWNER_DATABASE_URL_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_URL_FILE}" \
  "${TOPOMARE_CATALOG_DATABASE_URL_FILE}" \
  "${TOPOMARE_POSTGRES_OWNER_PASSWORD_OPERATOR_FILE}" \
  "${TOPOMARE_RUNTIME_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_CATALOG_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_MERGIN_WORKER_DATABASE_PASSWORD_FILE}" \
  "${TOPOMARE_MEDIA_RETENTION_DATABASE_URL_FILE}" \
  "${TOPOMARE_MEDIA_RETENTION_DATABASE_PASSWORD_FILE}")"

rendered="$(platform_compose --profile operator config)"
[[ "${rendered}" != *'/var/run/docker.sock'* ]] || platform_die "runtime must not mount the Docker socket"
[[ "$(grep -c 'host_ip: 127.0.0.1' <<<"${rendered}")" -eq 7 ]] ||
  platform_die "all seven runtime and management listeners must bind loopback"
[[ "$(grep -c 'published:' <<<"${rendered}")" -eq 7 ]] ||
  platform_die "runtime exposes an unexpected additional published port"
[[ "${rendered}" != *'create_host_path: true'* ]] ||
  platform_die "bind sources must never be created implicitly"
grep -q 'selinux: z' <<<"${rendered}" || platform_die "shared SELinux relabel policy is absent"
grep -q 'selinux: Z' <<<"${rendered}" || platform_die "private PGDATA SELinux relabel policy is absent"
grep -q 'no-new-privileges:true' <<<"${rendered}" || platform_die "no-new-privileges policy is absent"
rendered_json="$(platform_compose --profile operator config --format json)"
printf '%s' "${rendered_json}" | node --input-type=module --eval '
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const model = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const publication = model.networks?.["host-publication"];
  const expectedNetworks = new Map([
    ["keycloak", ["backend", "host-publication"]],
    ["media-gateway", ["host-publication", "media-control"]],
    ["hub-web", ["frontend", "host-publication"]],
    ["catalog-web", ["frontend", "host-publication"]],
    ["rockdev-web", ["frontend", "host-publication"]],
  ]);
  if (publication?.external !== true || publication?.name !== "topomare-host-publication") {
    process.exit(1);
  }
  for (const [name, expected] of expectedNetworks) {
    const service = model.services?.[name];
    if (!service
      || JSON.stringify(Object.keys(service.networks ?? {}).sort())
        !== JSON.stringify(expected.sort())
      || JSON.stringify(service.dns) !== JSON.stringify(["127.0.0.1"])) process.exit(1);
  }
' || platform_die "host-publication Compose boundary drifted"
unset rendered_json

cleanup
trap - EXIT
if [[ "${require_running_bindings}" == 1 ]]; then
  [[ "${test_disposable}" != 1 ]] || platform_die "running-binding validation is production-only"
  "${script_dir}/validate-runtime-bindings.sh" >/dev/null
  printf 'platform runtime target and effective loopback bindings validated; registry SHA-256 %s\n' \
    "${registry_sha}"
else
  printf 'platform runtime target validated offline; registry SHA-256 %s; no service was started\n' \
    "${registry_sha}"
fi
