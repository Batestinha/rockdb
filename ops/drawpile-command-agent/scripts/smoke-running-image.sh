#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
image="${TOPOMARE_DRAWPILE_AGENT_SMOKE_IMAGE:?set smoke image}"
run_id="${BASHPID}-${RANDOM}-${RANDOM}"
volume="topomare-agent-smoke-${run_id}"
container="topomare-agent-smoke-${run_id}"

cleanup() {
  docker container rm --force "${container}" >/dev/null 2>&1 || true
  docker volume rm "${volume}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker volume create "${volume}" >/dev/null
docker run --rm --interactive --user 0:0 --entrypoint node \
  --security-opt label=disable --network none --read-only --ulimit core=0:0 \
  --mount "type=volume,src=${volume},dst=/bundle" \
  --mount "type=bind,src=${repository_root}/services/drawpile-command-agent/test/fixtures,dst=/fixtures,readonly" \
  "${image}" - <<'NODE'
import { copyFileSync, chmodSync, chownSync, mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

mkdirSync("/bundle/state", { mode: 0o700 });
mkdirSync("/bundle/secrets", { mode: 0o700 });
const generated = new Map([
  ["service-token", `${randomBytes(48).toString("base64url")}\n`],
  ["account-password", `${randomBytes(48).toString("base64url")}\n`],
  ["operator-root", randomBytes(48).toString("base64url")],
]);
for (const [name, value] of generated) {
  writeFileSync(`/bundle/secrets/${name}`, value, { mode: 0o600 });
}
copyFileSync("/fixtures/test-tls-key.pem", "/bundle/secrets/tls-key");
copyFileSync("/fixtures/test-tls-certificate.pem", "/bundle/secrets/tls-certificate");
copyFileSync("/fixtures/test-tls-certificate.pem", "/bundle/secrets/drawpile-server-certificate");
for (const name of [
  "service-token",
  "account-password",
  "operator-root",
  "tls-key",
  "tls-certificate",
  "drawpile-server-certificate",
]) {
  chmodSync(`/bundle/secrets/${name}`, 0o600);
  chownSync(`/bundle/secrets/${name}`, 10001, 10001);
}
chmodSync("/bundle/state", 0o700);
chmodSync("/bundle/secrets", 0o700);
chownSync("/bundle/state", 10001, 10001);
chownSync("/bundle/secrets", 10001, 10001);
NODE

docker run --detach --name "${container}" --user 10001:10001 \
  --read-only --network none --memory 768m \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 \
  --cap-drop ALL --security-opt no-new-privileges:true --pids-limit 128 \
  --ulimit core=0:0 \
  --mount "type=volume,src=${volume},dst=/bundle" \
  --env TOPOMARE_DRAWPILE_AGENT_HTTPS_HOST=127.0.0.1 \
  --env TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT=59443 \
  --env TOPOMARE_DRAWPILE_AGENT_TLS_SERVER_NAME=localhost \
  --env TOPOMARE_DRAWPILE_AGENT_STATE_ROOT=/bundle/state \
  --env TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE=/bundle/secrets/service-token \
  --env TOPOMARE_DRAWPILE_AGENT_TLS_KEY_FILE=/bundle/secrets/tls-key \
  --env TOPOMARE_DRAWPILE_AGENT_TLS_CERTIFICATE_FILE=/bundle/secrets/tls-certificate \
  --env TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE=/bundle/secrets/account-password \
  --env TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE=/bundle/secrets/operator-root \
  --env TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE=/bundle/secrets/drawpile-server-certificate \
  --env TOPOMARE_DRAWPILE_AGENT_NATIVE_EXECUTABLE=/usr/local/bin/topomare-drawpile-native \
  --env TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN=https://media.test.invalid \
  --env TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256=b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264 \
  --env TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES=1024 \
  --env TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS=100 \
  --env TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS=250 \
  --env TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS=1000 \
  --env TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS=5000 \
  --env TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS=1 \
  --env TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS=2 \
  --env TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS=5000 \
  "${image}" >/dev/null

for _attempt in $(seq 1 30); do
  if docker exec --interactive "${container}" node --input-type=module - <<'NODE'
import { readFileSync } from "node:fs";
import { request } from "node:https";

const certificate = readFileSync("/bundle/secrets/tls-certificate");
try {
  const result = await new Promise((resolve, reject) => {
    const probe = request({
      host: "127.0.0.1",
      port: 59443,
      path: "/healthz",
      method: "GET",
      ca: certificate,
      servername: "localhost",
      minVersion: "TLSv1.3",
      timeout: 2_000,
      agent: false,
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.once("error", reject);
      response.once("end", () => resolve({
        status: response.statusCode,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    probe.once("timeout", () => probe.destroy());
    probe.once("error", reject);
    probe.end();
  });
  if (
    result.status !== 503 ||
    result.body !==
      '{"status":"not_ready","requiredServerCapability":"topomare-durable-sync-v1"}'
  ) {
    process.exitCode = 1;
  }
} catch {
  process.exitCode = 1;
}
NODE
  then
    [[ "$(docker inspect --format '{{.State.Running}}' "${container}")" == true ]] || {
      echo 'command-agent exited after its readiness check' >&2
      exit 1
    }
    printf 'combined image HTTPS startup and fail-closed readiness smoke passed\n'
    exit 0
  fi
  sleep 1
done

echo 'combined image did not expose exact fail-closed readiness' >&2
docker logs "${container}" >&2 || true
exit 1
