#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const runtimeDir = resolve(scriptDir, "../..");
const composePath = resolve(runtimeDir, "compose.yaml");
const stubPath = resolve(runtimeDir, "tests/drawpile-stub.compose.yaml");
const environment = {
  ...process.env,
  COMPOSE_PROJECT_NAME: "topomare-drawpile-agent-policy",
  TOPOMARE_DRAWPILE_AGENT_IMAGE: `registry.test/agent@sha256:${"1".repeat(64)}`,
  TOPOMARE_DRAWPILE_SERVER_IMAGE: `registry.test/drawpile-srv-durable-sync@sha256:${"2".repeat(64)}`,
  TOPOMARE_DRAWPILE_AGENT_STATE_ROOT: "/var/lib/topomare/drawpile-command-agent",
  TOPOMARE_DRAWPILE_AGENT_SECRET_ROOT: "/etc/topomare/drawpile-command-agent/secrets",
  TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT: "59443",
  TOPOMARE_DRAWPILE_AGENT_PROTECTED_MEDIA_ORIGIN: "https://media.test.invalid",
  TOPOMARE_DRAWPILE_AGENT_EXPECTED_PIXEL_DECODER_SHA256:
    "b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264",
  TOPOMARE_DRAWPILE_AGENT_MAXIMUM_BACKGROUND_BYTES: "25000000",
  TOPOMARE_DRAWPILE_AGENT_MAXIMUM_PIXELS: "20000000",
  TOPOMARE_DRAWPILE_AGENT_MEDIA_TIMEOUT_MS: "10000",
  TOPOMARE_DRAWPILE_AGENT_NATIVE_TIMEOUT_MS: "40000",
  TOPOMARE_DRAWPILE_AGENT_READINESS_TIMEOUT_MS: "2000",
  TOPOMARE_DRAWPILE_AGENT_MINIMUM_AUTHORIZATION_LIFETIME_MS: "15000",
  TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONCURRENT_COMMANDS: "2",
  TOPOMARE_DRAWPILE_AGENT_MAXIMUM_CONNECTIONS: "32",
  TOPOMARE_DRAWPILE_AGENT_REQUEST_TIMEOUT_MS: "58000",
};
const model = JSON.parse(execFileSync(
  "docker",
  ["compose", "-f", stubPath, "-f", composePath, "config", "--format", "json"],
  { env: environment, encoding: "utf8" },
));
const service = model.services?.["drawpile-command-agent"];
const drawpileServer = model.services?.["drawpile-srv"];
if (
  !service ||
  service.image !== environment.TOPOMARE_DRAWPILE_AGENT_IMAGE ||
  service.network_mode !== "service:drawpile-srv" ||
  service.user !== "10001:10001" ||
  service.read_only !== true ||
  service.restart !== "unless-stopped" ||
  service.pids_limit !== 128 ||
  service.ulimits?.core === undefined ||
  service.mem_limit !== "805306368" ||
  service.ports !== undefined || service.expose !== undefined || service.networks !== undefined ||
  service.privileged === true ||
  JSON.stringify(service).includes("/var/run/docker.sock") ||
  !service.cap_drop?.includes("ALL") ||
  !service.security_opt?.includes("no-new-privileges:true")
) {
  throw new Error("command-agent compose isolation policy drifted");
}
if (drawpileServer?.image !== environment.TOPOMARE_DRAWPILE_SERVER_IMAGE) {
  throw new Error("command-agent overlay did not pin the durable-sync Drawpile server image");
}
const volumes = service.volumes ?? [];
if (
  volumes.length !== 7 ||
  volumes[0]?.read_only === true ||
  volumes.slice(1).some((volume) => volume.read_only !== true) ||
  volumes.some((volume) => volume.type !== "bind" || volume.bind?.create_host_path !== false)
) {
  throw new Error("command-agent state/secret volume policy drifted");
}
const secretEnvironment = Object.keys(service.environment ?? {}).filter((key) =>
  /(?:TOKEN|PASSWORD|OPERATOR_ROOT|CERTIFICATE)$/u.test(key),
);
if (secretEnvironment.length !== 0) {
  throw new Error("secret values must not be present in the service environment");
}
for (const key of [
  "TOPOMARE_DRAWPILE_AGENT_SERVICE_TOKEN_FILE",
  "TOPOMARE_DRAWPILE_AGENT_ACCOUNT_PASSWORD_FILE",
  "TOPOMARE_DRAWPILE_AGENT_OPERATOR_ROOT_FILE",
  "TOPOMARE_DRAWPILE_AGENT_SERVER_CERTIFICATE_FILE",
]) {
  if (!String(service.environment?.[key] ?? "").startsWith("/run/secrets/")) {
    throw new Error("private configuration must be file-backed");
  }
}
const dockerfile = await readFile(resolve(runtimeDir, "Dockerfile"), "utf8");
const composeSource = await readFile(composePath, "utf8");
const drawpileComposeSource = await readFile(
  resolve(runtimeDir, "../drawpile/compose.yaml"),
  "utf8",
);
const runningSmoke = await readFile(
  resolve(runtimeDir, "scripts/smoke-running-image.sh"),
  "utf8",
);
const realNativeGate = await readFile(
  resolve(runtimeDir, "scripts/test-real-native-known-answer.sh"),
  "utf8",
);
if (
  !dockerfile.includes("USER 10001:10001") ||
  !dockerfile.includes("HEALTHCHECK") ||
  !dockerfile.includes("TOPOMARE_DRAWPILE_NATIVE_IMAGE") ||
  !dockerfile.includes("TOPOMARE_NODE_IMAGE") ||
  dockerfile.includes("npm install ")
) {
  throw new Error("combined image build policy drifted");
}
if (
  !/core:\s*\{\s*soft:\s*0,\s*hard:\s*0\s*\}/u.test(composeSource) ||
  !composeSource.includes("stop_grace_period: 150s") ||
  !composeSource.includes('user: "10001:10001"')
) {
  throw new Error("command-agent process lifetime policy drifted");
}
if (
  !drawpileComposeSource.includes("- --sessions\n      - /home/drawpile/sessions") ||
  !composeSource.includes("TOPOMARE_DRAWPILE_SERVER_IMAGE")
) {
  throw new Error("durable-sync server image or FiledHistory runtime seam drifted");
}
if (
  !runningSmoke.includes("--read-only") ||
  !runningSmoke.includes("--cap-drop ALL") ||
  !runningSmoke.includes("--ulimit core=0:0") ||
  !runningSmoke.includes("topomare-durable-sync-v1") ||
  !runningSmoke.includes('minVersion: "TLSv1.3"') ||
  /--env [^=]*(?:TOKEN|PASSWORD|SECRET)=[^/]/u.test(runningSmoke)
) {
  throw new Error("running image health-smoke policy drifted");
}
if (
  !realNativeGate.includes("TOPOMARE_NATIVE_KNOWN_ANSWER_FILE") ||
  !realNativeGate.includes("TOPOMARE_NATIVE_KNOWN_ANSWER_GENERATOR") ||
  !realNativeGate.includes("native-contract-known-answer.json") ||
  !realNativeGate.includes("dist/write-native-known-answer.js")
) {
  throw new Error("real-native outer known-answer gate drifted");
}
const example = await readFile(resolve(runtimeDir, ".env.example"), "utf8");
if (
  !example.includes("b1c72c2f72606d92974f2b560e840efdd9dc3080d3b44c92836bb2b00b0b9264") ||
  !example.includes(`node:22-alpine@sha256:c610fcdfb1d5b4740dd70c284ed3cb16bb857e0f7166196e36a5501df7a3aa32`) ||
  !example.includes(`TOPOMARE_DRAWPILE_NATIVE_IMAGE=registry.example.invalid/`) ||
  !example.includes(`TOPOMARE_DRAWPILE_SERVER_IMAGE=registry.example.invalid/topomare/drawpile-srv-durable-sync@sha256:`) ||
  !example.includes("TOPOMARE_DRAWPILE_SERVER_SOURCE_COMMIT=") ||
  !example.includes("TOPOMARE_DRAWPILE_SERVER_SOURCE_TREE=")
) {
  throw new Error("candidate image pins or decoder contract drifted");
}

const manifestRoot = await mkdtemp(join(tmpdir(), "topomare-agent-manifest-policy-"));
const manifestPath = join(manifestRoot, "build-manifest.json");
const inspectionPath = join(manifestRoot, "image-inspection.txt");
const manifestArguments = [
  manifestPath,
  "a".repeat(40),
  "b".repeat(40),
  "0.1.0-native-integration-blocked.1",
  `node:22-alpine@sha256:${"c".repeat(64)}`,
  `registry.test/native@sha256:${"d".repeat(64)}`,
  `registry.test/drawpile-srv-durable-sync@sha256:${"f".repeat(64)}`,
  "1".repeat(40),
  "2".repeat(40),
  "topomare/agent:policy",
];
try {
  execFileSync("node", [
    resolve(runtimeDir, "scripts/write-build-manifest.mjs"),
    ...manifestArguments,
    `sha256:${"e".repeat(64)}`,
    "123456",
    "10001:10001",
  ]);
  await writeFile(
    inspectionPath,
    `sha256:${"e".repeat(64)} 123456 10001:10001\n`,
    { mode: 0o600 },
  );
  execFileSync("node", [
    resolve(runtimeDir, "scripts/validate-build-manifest.mjs"),
    ...manifestArguments,
    inspectionPath,
  ]);
  if ((await stat(manifestPath)).mode & 0o077) {
    throw new Error("candidate build manifest is not owner-private");
  }
  await writeFile(
    inspectionPath,
    `sha256:${"f".repeat(64)} 123456 10001:10001\n`,
  );
  let staleInspectionAccepted = false;
  try {
    execFileSync("node", [
      resolve(runtimeDir, "scripts/validate-build-manifest.mjs"),
      ...manifestArguments,
      inspectionPath,
    ], { stdio: "pipe" });
    staleInspectionAccepted = true;
  } catch {
    // Expected: the inspected image no longer matches the sealed manifest.
  }
  if (staleInspectionAccepted) {
    throw new Error("stale candidate image inspection unexpectedly passed");
  }
  let unpinnedServerSourceAccepted = false;
  try {
    execFileSync("node", [
      resolve(runtimeDir, "scripts/write-build-manifest.mjs"),
      join(manifestRoot, "unpinned-server-source.json"),
      ...manifestArguments.slice(1, 7),
      "0".repeat(40),
      "0".repeat(40),
      manifestArguments[9],
      `sha256:${"e".repeat(64)}`,
      "123456",
      "10001:10001",
    ], { stdio: "pipe" });
    unpinnedServerSourceAccepted = true;
  } catch {
    // Expected: release provenance may not claim the zero source placeholder.
  }
  if (unpinnedServerSourceAccepted) {
    throw new Error("unpinned Drawpile server source unexpectedly passed");
  }
} finally {
  await rm(manifestRoot, { recursive: true });
}
process.stdout.write("Drawpile command-agent candidate policy passed; release remains blocked\n");
