#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command curl
platform_load_env
"${script_dir}/validate-runtime-bindings.sh" >/dev/null

curl --fail --silent --show-error --max-time 10 \
  "http://127.0.0.1:${TOPOMARE_API_LOOPBACK_PORT}/health" |
  grep -qx '{"status":"ok"}' || platform_die "API health response is invalid"
curl --fail --silent --show-error --max-time 10 \
  "http://127.0.0.1:${TOPOMARE_API_LOOPBACK_PORT}/ready" |
  grep -qx '{"status":"ready"}' || platform_die "API database readiness response is invalid"
media_ready="$(curl --fail --silent --show-error --max-time 10 \
  "http://127.0.0.1:${TOPOMARE_MEDIA_GATEWAY_LOOPBACK_PORT}/ready")"
[[ "${media_ready}" == \
  "{\"status\":\"ready\",\"pixelDecoderSha256\":\"${TOPOMARE_MEDIA_GATEWAY_EXPECTED_PIXEL_DECODER_SHA256}\"}" ]] ||
  platform_die "protected-media gateway readiness response is invalid"

for port_key in TOPOMARE_HUB_LOOPBACK_PORT TOPOMARE_CATALOG_LOOPBACK_PORT TOPOMARE_ROCKDEV_LOOPBACK_PORT; do
  curl --fail --silent --show-error --max-time 10 \
    "http://127.0.0.1:${!port_key}/health" |
    grep -qx '{"status":"ok"}' || platform_die "web health response is invalid for ${port_key}"
  index_html="$(curl --fail --silent --show-error --max-time 10 "http://127.0.0.1:${!port_key}/")"
  [[ "${index_html}" =~ /assets/index-[A-Za-z0-9_-]+\.js ]] ||
    platform_die "web entrypoint does not reference a hashed production asset for ${port_key}"
done

curl --fail --silent --show-error --max-time 10 \
  "http://127.0.0.1:${TOPOMARE_KEYCLOAK_MANAGEMENT_LOOPBACK_PORT}/health/ready" >/dev/null ||
  platform_die "Keycloak readiness failed"

actual_services="$(platform_compose ps --services --status running | sort)"
expected_services=$'api\ncatalog-web\ndatabase\nhub-web\nkeycloak\nmedia-gateway\nmedia-retention-worker\nrockdev-web'
[[ "${actual_services}" == "${expected_services}" ]] ||
  platform_die "unexpected running service set"
printf 'platform runtime loopback smoke passed\n'
