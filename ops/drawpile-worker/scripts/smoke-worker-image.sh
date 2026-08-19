#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"
drawpile_worker_require_command docker

image="${TOPOMARE_DRAWPILE_WORKER_SMOKE_IMAGE:-${TOPOMARE_DRAWPILE_WORKER_IMAGE:-}}"
[[ -n "${image}" ]] || drawpile_worker_die 'set the Drawpile worker smoke image'
[[ "$(docker image inspect --format '{{.Config.User}}' "${image}")" == '10001:10001' ]] ||
  drawpile_worker_die 'worker image runtime user is not 10001:10001'

docker run --rm \
  --network none \
  --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --entrypoint node \
  "${image}" \
  --input-type=module \
  --eval '
    if (process.getuid() !== 10001 || process.getgid() !== 10001) process.exit(1);
    const [contracts, worker, attachmentWorker, decoder] = await Promise.all([
      import("./packages/contracts/dist/index.js"),
      import("./services/api/dist/rockdev/drawpile-outbox-worker.js"),
      import("@topomare/mergin-attachment-worker"),
      import("@topomare/pixel-decoder"),
    ]);
    await decoder.verifyPixelDecoderKnownAnswer();
    if (contracts.DrawpileSessionUlidSchema.parse("01j5a7b8c9d0e1f2g3h4jkmnpq").length !== 26) process.exit(1);
    if (typeof worker.DrawpileOutboxWorker !== "function") process.exit(1);
    if (typeof attachmentWorker.MerginAttachmentWorker !== "function") process.exit(1);
    if (contracts.drawpileRouteLayerName("R000001", "North Arete") !== "R000001 North Arete") process.exit(1);
    process.stdout.write("Drawpile outbox worker image smoke passed.\n");
  '

fixture_dir="$(mktemp -d /tmp/topomare-drawpile-worker-mounted-secrets.XXXXXX)"
cleanup() { find "${fixture_dir}" -depth -delete; }
trap cleanup EXIT
docker run --rm --interactive --network none --user 0:0 \
  --volume "${fixture_dir}:/fixture:rw,z" \
  --entrypoint node "${image}" --input-type=module <<'NODE'
import { chmod, chown, writeFile } from "node:fs/promises";
const fixtures = new Map([
  [
    "/fixture/database-url",
    "postgresql://topomare_drawpile_worker:worker-database-password-xxxxxxxxxxxxxxxx@database:5432/topomare\n",
  ],
  ["/fixture/command-agent-token", "command-agent-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"],
  ["/fixture/media-gateway-token", "media-gateway-token-yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy\n"],
]);
for (const [path, value] of fixtures) {
  await writeFile(path, value, { encoding: "utf8", mode: 0o600, flag: "wx" });
  await chown(path, 10_001, 10_001);
  await chmod(path, 0o600);
}
NODE

docker run --rm --interactive --network none --read-only \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=16m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true \
  --env TOPOMARE_DRAWPILE_WORKER_DATABASE_URL_FILE=/run/secrets/runtime-database-url \
  --env TOPOMARE_DRAWPILE_COMMAND_AGENT_ORIGIN=https://drawpile-agent.topomare.de \
  --env TOPOMARE_DRAWPILE_COMMAND_AGENT_TOKEN_FILE=/run/secrets/command-agent-token \
  --env TOPOMARE_DRAWPILE_MEDIA_GATEWAY_ORIGIN=https://media-gateway.topomare.de \
  --env TOPOMARE_DRAWPILE_MEDIA_READ_ORIGIN=https://media-read.topomare.de \
  --env TOPOMARE_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE=/run/secrets/media-gateway-token \
  --env TOPOMARE_DRAWPILE_WORKER_INSTANCE_ID=drawpile.smoke-1 \
  --volume "${fixture_dir}/database-url:/run/secrets/runtime-database-url:ro,z" \
  --volume "${fixture_dir}/command-agent-token:/run/secrets/command-agent-token:ro,z" \
  --volume "${fixture_dir}/media-gateway-token:/run/secrets/media-gateway-token:ro,z" \
  --entrypoint node "${image}" --input-type=module <<'NODE'
import { loadDrawpileOutboxWorkerConfig } from "./services/api/dist/rockdev/drawpile-outbox-worker-config.js";
const config = await loadDrawpileOutboxWorkerConfig();
if (
  process.getuid() !== 10_001 ||
  process.getgid() !== 10_001 ||
  config.databaseUrl.includes("topomare_drawpile_worker") !== true ||
  config.commandAgentOrigin !== "https://drawpile-agent.topomare.de" ||
  config.mediaGatewayOrigin !== "https://media-gateway.topomare.de" ||
  config.mediaReadOrigin !== "https://media-read.topomare.de"
) process.exit(1);
process.stdout.write("Drawpile worker mounted-secret startup gate passed.\n");
NODE
cleanup
trap - EXIT
