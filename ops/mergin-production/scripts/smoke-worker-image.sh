#!/usr/bin/env bash
set -Eeuo pipefail

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${TOPOMARE_MERGIN_ENV_FILE:-${runtime_dir}/.env}"
[[ -f "${env_file}" ]] || {
  printf 'error: Mergin environment file not found: %s\n' "${env_file}" >&2
  exit 1
}

set -a
# shellcheck disable=SC1090
source "${env_file}"
set +a

intake_image="${TOPOMARE_MERGIN_WORKER_SMOKE_IMAGE:-${TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE:-}}"
attachment_image="${TOPOMARE_MERGIN_ATTACHMENT_WORKER_SMOKE_IMAGE:-${TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE:-}}"
[[ -n "${intake_image}" ]] || {
  printf '%s\n' 'error: set TOPOMARE_MERGIN_WORKER_SMOKE_IMAGE or TOPOMARE_MERGIN_INTAKE_WORKER_IMAGE' >&2
  exit 1
}
[[ -n "${attachment_image}" ]] || {
  printf '%s\n' 'error: set TOPOMARE_MERGIN_ATTACHMENT_WORKER_SMOKE_IMAGE or TOPOMARE_MERGIN_ATTACHMENT_WORKER_IMAGE' >&2
  exit 1
}

docker run --rm \
  --network none \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --entrypoint node \
  "${intake_image}" \
  --input-type=module \
  --eval 'const module = await import("./services/api/dist/rockdev/mergin-rockdev-field-v1-extractor.js"); if (module.ROCKDEV_FIELD_SCHEMA_V1 !== "rockdev-field-v1") process.exit(1); process.stdout.write("Mergin intake worker image smoke passed.\n");'

docker run --rm \
  --network none \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --entrypoint node \
  "${attachment_image}" \
  --input-type=module \
  --eval 'const worker = await import("@topomare/mergin-attachment-worker"); const decoder = await import("@topomare/pixel-decoder"); await decoder.verifyPixelDecoderKnownAnswer(); if (typeof worker.MerginAttachmentWorker !== "function") process.exit(1); process.stdout.write("Mergin attachment worker image smoke passed.\n");'
