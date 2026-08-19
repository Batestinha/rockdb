#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
test_dir="$(mktemp -d /tmp/topomare-drawpile-worker-policy.XXXXXX)"
cleanup() { find "${test_dir}" -depth -delete; }
trap cleanup EXIT

secret_dir="${test_dir}/secrets"
mkdir -m 0700 -- "${secret_dir}"
worker_database_password='worker-database-password-xxxxxxxxxxxxxxxx'
printf '%s\n' "postgresql://topomare_drawpile_worker:${worker_database_password}@database:5432/topomare" \
  >"${secret_dir}/runtime-database-url"
printf '%s\n' "${worker_database_password}" >"${secret_dir}/worker-database-password"
printf '%s\n' 'postgresql://topomare_owner:owner-database-password-yyyyyyyyyyyyyyyy@database:5432/topomare' \
  >"${secret_dir}/admin-database-url"
printf '%s\n' 'command-agent-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' \
  >"${secret_dir}/command-agent-token"
printf '%s\n' 'media-gateway-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' \
  >"${secret_dir}/media-gateway-token"
chmod 0600 "${secret_dir}"/*

fixture_env="${test_dir}/worker.env"
build_manifest="${test_dir}/build-manifest.json"
source_commit="$(git -C "${repository_root}" rev-parse --verify HEAD)"
source_tree="$(git -C "${repository_root}" rev-parse --verify HEAD^{tree})"
node "${runtime_dir}/scripts/write-build-manifest.mjs" \
  "${build_manifest}" "${source_commit}" "${source_tree}" \
  '1.0.0-precutover.1' \
  'node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3' \
  'topomare/drawpile-outbox-worker:release-candidate' \
  "sha256:$(printf '2%.0s' {1..64})" '12345678' '10001:10001'
if node "${runtime_dir}/scripts/write-build-manifest.mjs" \
  "${build_manifest}" "${source_commit}" "${source_tree}" \
  '1.0.0-precutover.1' \
  'node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3' \
  'topomare/drawpile-outbox-worker:release-candidate' \
  "sha256:$(printf '2%.0s' {1..64})" '12345678' '10001:10001' >/dev/null 2>&1; then
  echo 'build provenance writer overwrote an existing manifest' >&2
  exit 1
fi
sed \
  -e 's|registry.example.invalid/topomare/drawpile-outbox-worker@sha256:0\{64\}|registry.topomare.de/topomare/drawpile-outbox-worker@sha256:1111111111111111111111111111111111111111111111111111111111111111|' \
  -e 's|https://drawpile-agent.example.invalid|https://drawpile-agent.topomare.de|' \
  -e 's|https://media-gateway.example.invalid|https://media.topomare.de|' \
  -e 's|https://media-read.example.invalid|https://media-read.topomare.de|' \
  -e "s|/etc/topomare/drawpile-worker/secrets|${secret_dir}|g" \
  -e "s|/etc/topomare/drawpile-worker/operator|${secret_dir}|g" \
  -e "s|^TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE=.*|TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE=${build_manifest}|" \
  -e "s/^TOPOMARE_DRAWPILE_WORKER_UID=.*/TOPOMARE_DRAWPILE_WORKER_UID=$(id -u)/" \
  -e "s/^TOPOMARE_DRAWPILE_WORKER_GID=.*/TOPOMARE_DRAWPILE_WORKER_GID=$(id -g)/" \
  "${runtime_dir}/.env.example" >"${fixture_env}"
chmod 0600 "${fixture_env}"

TOPOMARE_DRAWPILE_WORKER_TEST_DISPOSABLE=1 \
  TOPOMARE_DRAWPILE_WORKER_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" --offline >/dev/null

if [[ "$(grep -c -- 'docker run --rm --interactive' \
  "${runtime_dir}/scripts/smoke-worker-image.sh")" != 2 ]]; then
  echo 'mounted-secret image smokes must pass their verification programs on stdin' >&2
  exit 1
fi

dockerfile="${runtime_dir}/Dockerfile.worker"
image_smoke="${runtime_dir}/scripts/smoke-worker-image.sh"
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
require_exact_line_count 2 "${dockerfile}" \
  'COPY packages/pixel-decoder/package.json packages/pixel-decoder/package.json'
require_exact_line_count 2 "${dockerfile}" \
  'COPY services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json'
require_exact_line_count 1 "${dockerfile}" \
  'COPY packages/pixel-decoder packages/pixel-decoder'
require_exact_line_count 1 "${dockerfile}" \
  'COPY services/mergin-attachment-worker services/mergin-attachment-worker'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/packages/pixel-decoder/package.json packages/pixel-decoder/package.json'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/packages/pixel-decoder/dist packages/pixel-decoder/dist'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/services/mergin-attachment-worker/package.json services/mergin-attachment-worker/package.json'
require_exact_line_count 1 "${dockerfile}" \
  'COPY --from=build /src/services/mergin-attachment-worker/dist services/mergin-attachment-worker/dist'
grep -Fq -- 'npm --workspace @topomare/pixel-decoder run build' "${dockerfile}" || {
  echo 'Drawpile worker image does not build the pixel decoder workspace' >&2
  exit 1
}
grep -Fq -- 'npm --workspace @topomare/mergin-attachment-worker run build' "${dockerfile}" || {
  echo 'Drawpile worker image does not build the attachment worker workspace' >&2
  exit 1
}
for required_smoke in \
  'import("@topomare/mergin-attachment-worker")' \
  'import("@topomare/pixel-decoder")' \
  'verifyPixelDecoderKnownAnswer()'; do
  grep -Fq -- "${required_smoke}" "${image_smoke}" || {
    printf 'Drawpile worker image smoke omits %s\n' "${required_smoke}" >&2
    exit 1
  }
done

expect_failure() {
  local name="$1"
  local mutation="$2"
  local invalid="${test_dir}/${name}.env"
  cp -- "${fixture_env}" "${invalid}"
  case "${mutation}" in
    tagged-image)
      sed -i 's|^TOPOMARE_DRAWPILE_WORKER_IMAGE=.*|TOPOMARE_DRAWPILE_WORKER_IMAGE=registry.topomare.de/topomare/drawpile-outbox-worker:latest|' "${invalid}"
      ;;
    reserved-origin)
      sed -i 's|^TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN=.*|TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN=https://agent.example.invalid|' "${invalid}"
      ;;
    shared-network)
      sed -i 's|^TOPOMARE_DRAWPILE_MEDIA_GATEWAY_NETWORK=.*|TOPOMARE_DRAWPILE_MEDIA_GATEWAY_NETWORK=topomare-platform_backend|' "${invalid}"
      ;;
    shared-origin)
      sed -i 's|^TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN=.*|TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN=https://drawpile-agent.topomare.de|' "${invalid}"
      ;;
    shared-media-origin)
      sed -i 's|^TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN=.*|TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN=https://media.topomare.de|' "${invalid}"
      ;;
    shared-credential-path)
      sed -i "s|^TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE=.*|TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE=${secret_dir}/command-agent-token|" "${invalid}"
      ;;
    weak-recovery-lease)
      sed -i 's|^TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS=.*|TOPOMARE_DRAWPILE_RECOVERY_AFTER_SECONDS=30|' "${invalid}"
      sed -i 's|^TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS=.*|TOPOMARE_DRAWPILE_REQUEST_TIMEOUT_MS=60000|' "${invalid}"
      ;;
    unknown-key)
      printf '%s\n' 'TOPOMARE_DRAWPILE_LEGACY_FALLBACK=true' >>"${invalid}"
      ;;
    provenance-drift)
      drift_manifest="${test_dir}/drift-build-manifest.json"
      node --input-type=module - "${build_manifest}" "${drift_manifest}" <<'NODE'
import { readFile, writeFile } from "node:fs/promises";
const [source, target] = process.argv.slice(2);
const manifest = JSON.parse(await readFile(source, "utf8"));
manifest.source.tree = "f".repeat(40);
await writeFile(target, `${JSON.stringify(manifest)}\n`, { mode: 0o600, flag: "wx" });
NODE
      sed -i "s|^TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE=.*|TOPOMARE_DRAWPILE_WORKER_BUILD_MANIFEST_FILE=${drift_manifest}|" "${invalid}"
      ;;
  esac
  chmod 0600 "${invalid}"
  if TOPOMARE_DRAWPILE_WORKER_TEST_DISPOSABLE=1 \
    TOPOMARE_DRAWPILE_WORKER_ENV_FILE="${invalid}" \
    "${runtime_dir}/scripts/validate.sh" --offline >/dev/null 2>&1; then
    printf 'validator accepted invalid fixture: %s\n' "${name}" >&2
    exit 1
  fi
}

expect_failure tagged-image tagged-image
expect_failure reserved-origin reserved-origin
expect_failure shared-network shared-network
expect_failure shared-origin shared-origin
expect_failure shared-media-origin shared-media-origin
expect_failure shared-credential-path shared-credential-path
expect_failure weak-recovery-lease weak-recovery-lease
expect_failure unknown-key unknown-key
expect_failure provenance-drift provenance-drift

mv -- "${secret_dir}/command-agent-token" "${secret_dir}/command-agent-token.real"
ln -s -- "${secret_dir}/command-agent-token.real" "${secret_dir}/command-agent-token"
if TOPOMARE_DRAWPILE_WORKER_TEST_DISPOSABLE=1 \
  TOPOMARE_DRAWPILE_WORKER_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/validate.sh" --offline >/dev/null 2>&1; then
  echo 'validator accepted a symlink command-agent token' >&2
  exit 1
fi

printf 'Drawpile outbox worker policy tests passed\n'
"${runtime_dir}/scripts/tests/database-wrapper-policy-test.sh"
