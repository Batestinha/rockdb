#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertRuntimeContract } from "../assert-runtime-contract.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const runtimeDir = resolve(scriptDir, "../..");
const composePath = resolve(runtimeDir, "compose.yaml");
const baseComposePath = resolve(runtimeDir, "../drawpile/compose.yaml");
const environment = {
  ...process.env,
  COMPOSE_PROJECT_NAME: "topomare-drawpile-agent-policy",
  DRAWPILE_IMAGE: `registry.test/stock-drawpile@sha256:${"9".repeat(64)}`,
  DRAWPILE_DOMAIN: "rockdev.test.invalid",
  DRAWPILE_ANNOUNCE_PORT: "443",
  DRAWPILE_EXTAUTH_PAGE_URL: "https://rockdev.test.invalid/drawpile-auth/",
  DRAWPILE_ADMIN_USER: "drawpile-policy-test",
  DRAWPILE_ADMIN_PASSWORD: "a".repeat(64),
  DRAWPILE_STATE_DIR: "/var/lib/topomare/drawpile",
  // Deliberately retain the generic target's old values. The custom-server
  // overlay must replace this configurable identity with exact 10001:10001.
  DRAWPILE_RUNTIME_UID: "1000",
  DRAWPILE_RUNTIME_GID: "1000",
  DRAWPILE_INTERNAL_SUBNET: "172.29.0.0/24",
  DRAWPILE_INTERNAL_GATEWAY: "172.29.0.1",
  DRAWPILE_INTERNAL_IPV4: "172.29.0.2",
  DRAWPILE_INTERNAL_BRIDGE_NAME: "br-dp-agent-test",
  DRAWPILE_WEBSOCKET_LISTEN_PORT: "27751",
  DRAWPILE_ADMIN_LISTEN_PORT: "27780",
  DRAWPILE_NATIVE_LISTEN_PORT: "27750",
  TOPOMARE_DRAWPILE_AGENT_IMAGE: `registry.test/agent@sha256:${"1".repeat(64)}`,
  TOPOMARE_DRAWPILE_SERVER_IMAGE: `registry.test/drawpile-srv-durable-sync@sha256:${"2".repeat(64)}`,
  TOPOMARE_DRAWPILE_AGENT_STATE_ROOT: "/var/lib/topomare/drawpile-command-agent",
  TOPOMARE_DRAWPILE_AGENT_SECRET_ROOT: "/etc/topomare/drawpile-command-agent/secrets",
  TOPOMARE_DRAWPILE_AGENT_HTTPS_PORT: "59443",
  TOPOMARE_DRAWPILE_NATIVE_SUBNET: "172.30.0.0/29",
  TOPOMARE_DRAWPILE_NATIVE_GATEWAY: "172.30.0.1",
  TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4: "172.30.0.2",
  TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4: "172.30.0.3",
  TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME: "br-dp-native-test",
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME:
    "topomare-drawpile-export-control-test",
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_SUBNET: "172.31.0.0/29",
  TOPOMARE_DRAWPILE_EXPORT_CONTROL_GATEWAY: "172.31.0.1",
  TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4: "172.31.0.2",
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
  ["compose", "-f", baseComposePath, "-f", composePath, "config", "--format", "json"],
  { env: environment, encoding: "utf8" },
));
const service = model.services?.["drawpile-command-agent"];
const drawpileServer = model.services?.["drawpile-srv"];
if (
  !service ||
  service.image !== environment.TOPOMARE_DRAWPILE_AGENT_IMAGE ||
  service.network_mode !== undefined ||
  service.user !== "10001:10001" ||
  service.read_only !== true ||
  service.restart !== "unless-stopped" ||
  service.pids_limit !== 128 ||
  service.ulimits?.core === undefined ||
  service.mem_limit !== "805306368" ||
  service.ports !== undefined || service.expose !== undefined ||
  service.privileged === true ||
  JSON.stringify(service).includes("/var/run/docker.sock") ||
  !service.cap_drop?.includes("ALL") ||
  !service.security_opt?.includes("no-new-privileges:true")
) {
  throw new Error("command-agent compose isolation policy drifted");
}
if (
  JSON.stringify(Object.keys(service.networks ?? {}).sort()) !==
    JSON.stringify(["drawpile-command-native", "drawpile-export-control"]) ||
  service.networks?.["drawpile-command-native"]?.ipv4_address !==
    environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4 ||
  service.networks?.["drawpile-export-control"]?.ipv4_address !==
    environment.TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4 ||
  JSON.stringify(Object.keys(drawpileServer?.networks ?? {}).sort()) !==
    JSON.stringify(["drawpile-command-native", "drawpile-internal"]) ||
  drawpileServer?.networks?.["drawpile-command-native"]?.ipv4_address !==
    environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4 ||
  drawpileServer?.networks?.["drawpile-internal"]?.ipv4_address !==
    environment.DRAWPILE_INTERNAL_IPV4
) {
  throw new Error("worker, command-agent, and Drawpile networks are not disjoint");
}
const nativeNetwork = model.networks?.["drawpile-command-native"];
const controlNetwork = model.networks?.["drawpile-export-control"];
if (
  nativeNetwork?.driver !== "bridge" ||
  nativeNetwork?.internal !== true ||
  nativeNetwork?.enable_ipv6 === true ||
  nativeNetwork?.driver_opts?.["com.docker.network.bridge.name"] !==
    environment.TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME ||
  nativeNetwork?.ipam?.config?.[0]?.subnet !==
    environment.TOPOMARE_DRAWPILE_NATIVE_SUBNET ||
  nativeNetwork?.ipam?.config?.[0]?.gateway !==
    environment.TOPOMARE_DRAWPILE_NATIVE_GATEWAY ||
  controlNetwork?.external !== true ||
  controlNetwork?.name !== environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME
) {
  throw new Error("command-agent control network policy drifted");
}
const serverVolumes = drawpileServer?.volumes ?? [];
if (
  drawpileServer?.image !== environment.TOPOMARE_DRAWPILE_SERVER_IMAGE ||
  drawpileServer?.user !== "10001:10001" ||
  drawpileServer?.ulimits?.core === undefined ||
  drawpileServer.command?.[drawpileServer.command.indexOf("--listen") + 1] !==
    environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4 ||
  drawpileServer.command?.[drawpileServer.command.indexOf("--websocket-listen") + 1] !==
    environment.DRAWPILE_INTERNAL_IPV4 ||
  serverVolumes.length !== 1 ||
  serverVolumes[0]?.source !== environment.DRAWPILE_STATE_DIR ||
  serverVolumes[0]?.target !== "/home/drawpile" ||
  serverVolumes[0]?.read_only === true ||
  serverVolumes[0]?.bind?.create_host_path !== false
) {
  throw new Error("merged custom-server image, user, or preowned state policy drifted");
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
const readinessPath = resolve(runtimeDir, "scripts/readiness.sh");
const readiness = await readFile(readinessPath, "utf8");
const realNativeGate = await readFile(
  resolve(runtimeDir, "scripts/test-real-native-known-answer.sh"),
  "utf8",
);
if (
  !dockerfile.includes("USER 10001:10001") ||
  !dockerfile.includes("HEALTHCHECK") ||
  !dockerfile.includes("TOPOMARE_DRAWPILE_NATIVE_IMAGE") ||
  !dockerfile.includes("TOPOMARE_NODE_IMAGE") ||
  (dockerfile.match(
    /^COPY services\/mergin-attachment-worker\/package\.json services\/mergin-attachment-worker\/package\.json$/gmu,
  )?.length ?? 0) !== 2 ||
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
  !composeSource.includes("TOPOMARE_DRAWPILE_SERVER_IMAGE") ||
  !composeSource.includes("create_host_path: false") ||
  !composeSource.includes("drawpile-command-native") ||
  !composeSource.includes("drawpile-export-control")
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
  ((await stat(readinessPath)).mode & 0o111) === 0 ||
  !readiness.includes("assert-runtime-contract.mjs") ||
  !readiness.includes('"${admin_url}/accounts"') ||
  !readiness.includes("docker image inspect") ||
  !readiness.includes("test -w /home/drawpile/sessions") ||
  readiness.includes("--user ")
) {
  throw new Error("merged live readiness policy drifted");
}
if (
  !realNativeGate.includes("TOPOMARE_NATIVE_KNOWN_ANSWER_FILE") ||
  !realNativeGate.includes("TOPOMARE_NATIVE_KNOWN_ANSWER_GENERATOR") ||
  !realNativeGate.includes("native-contract-known-answer.json") ||
  !realNativeGate.includes("dist/write-native-known-answer.js") ||
  !realNativeGate.includes("native-durability.integration.sh")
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
  !example.includes("TOPOMARE_DRAWPILE_SERVER_SOURCE_TREE=") ||
  !example.includes("TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME=") ||
  !example.includes("TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4=")
) {
  throw new Error("candidate image pins or decoder contract drifted");
}

const runtimeEvidence = {
  expected: {
    serverImage: environment.TOPOMARE_DRAWPILE_SERVER_IMAGE,
    agentImage: environment.TOPOMARE_DRAWPILE_AGENT_IMAGE,
    stateRoot: environment.DRAWPILE_STATE_DIR,
    agentStateRoot: environment.TOPOMARE_DRAWPILE_AGENT_STATE_ROOT,
    nativeSubnet: environment.TOPOMARE_DRAWPILE_NATIVE_SUBNET,
    nativeGateway: environment.TOPOMARE_DRAWPILE_NATIVE_GATEWAY,
    nativeBridge: environment.TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME,
    serverNativeIpv4: environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4,
    agentNativeIpv4: environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4,
    controlNetworkName: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME,
    controlSubnet: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_SUBNET,
    controlGateway: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_GATEWAY,
    agentControlIpv4: environment.TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4,
  },
  compose: model,
  serverContainer: {
    containerId: "server-container-id",
    configImage: environment.TOPOMARE_DRAWPILE_SERVER_IMAGE,
    configUser: "10001:10001",
    runningImageId: `sha256:${"3".repeat(64)}`,
    expectedImageId: `sha256:${"3".repeat(64)}`,
    imageUser: "10001:10001",
    mounts: [{
      Type: "bind",
      Source: environment.DRAWPILE_STATE_DIR,
      Destination: "/home/drawpile",
      RW: true,
    }],
    ulimits: [{ Name: "core", Soft: 0, Hard: 0 }],
    networks: {
      internal: { IPAddress: environment.DRAWPILE_INTERNAL_IPV4 },
      native: { IPAddress: environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4 },
    },
  },
  agentContainer: {
    containerId: "agent-container-id",
    configImage: environment.TOPOMARE_DRAWPILE_AGENT_IMAGE,
    configUser: "10001:10001",
    runningImageId: `sha256:${"4".repeat(64)}`,
    expectedImageId: `sha256:${"4".repeat(64)}`,
    imageUser: "10001:10001",
    healthStatus: "healthy",
    networks: {
      native: { IPAddress: environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4 },
      control: { IPAddress: environment.TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4 },
    },
  },
  networkRuntime: {
    native: [{
      Internal: true,
      EnableIPv6: false,
      Options: {
        "com.docker.network.bridge.name": environment.TOPOMARE_DRAWPILE_NATIVE_BRIDGE_NAME,
      },
      IPAM: { Config: [{
        Subnet: environment.TOPOMARE_DRAWPILE_NATIVE_SUBNET,
        Gateway: environment.TOPOMARE_DRAWPILE_NATIVE_GATEWAY,
      }] },
      Containers: {
        "server-container-id": { IPv4Address: `${environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4}/29` },
        "agent-container-id": { IPv4Address: `${environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4}/29` },
      },
    }],
    control: [{
      Name: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_NETWORK_NAME,
      Internal: true,
      EnableIPv6: false,
      IPAM: { Config: [{
        Subnet: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_SUBNET,
        Gateway: environment.TOPOMARE_DRAWPILE_EXPORT_CONTROL_GATEWAY,
      }] },
      Containers: {
        "agent-container-id": { IPv4Address: `${environment.TOPOMARE_DRAWPILE_AGENT_CONTROL_IPV4}/29` },
      },
    }],
  },
  state: {
    fileType: "directory",
    symlink: false,
    canonicalPath: environment.DRAWPILE_STATE_DIR,
    mode: "700",
    uid: 10001,
    gid: 10001,
    writableFromServer: true,
    sessions: {
      fileType: "directory",
      symlink: false,
      canonicalPath: `${environment.DRAWPILE_STATE_DIR}/sessions`,
      mode: "700",
      uid: 10001,
      gid: 10001,
      writableFromServer: true,
    },
  },
  serverSettings: {
    allowGuests: false,
    allowGuestHosts: false,
    allowGuestWeb: false,
    allowGuestWebSession: false,
    allowGuestWebHosts: false,
    invites: false,
    forceNsfm: false,
    idleTimeLimit: 0,
    allowIdleOverride: false,
    unlistedHostPolicy: "",
  },
  accounts: [{
    id: 1,
    username: "topomare-agent",
    locked: false,
    flags: "HOST,PERSIST,WEBSESSION",
  }],
  requiredServerCapability: "topomare-durable-sync-v1",
};
assertRuntimeContract(runtimeEvidence);

function expectRuntimeRejection(label, mutate) {
  const tampered = structuredClone(runtimeEvidence);
  mutate(tampered);
  let rejected = false;
  try {
    assertRuntimeContract(tampered);
  } catch {
    rejected = true;
  }
  if (!rejected) throw new Error(`runtime policy accepted ${label}`);
}

expectRuntimeRejection("the generic 1000:1000 server override", (evidence) => {
  evidence.compose.services["drawpile-srv"].user = "1000:1000";
});
expectRuntimeRejection("a root-owned state directory", (evidence) => {
  evidence.state.uid = 0;
});
expectRuntimeRejection("a shared durable state root", (evidence) => {
  evidence.expected.agentStateRoot = evidence.expected.stateRoot;
});
expectRuntimeRejection("read-only durable state", (evidence) => {
  evidence.state.writableFromServer = false;
});
expectRuntimeRejection("a sessions symlink escape", (evidence) => {
  evidence.state.sessions.symlink = true;
  evidence.state.sessions.canonicalPath = "/tmp/escaped-sessions";
});
expectRuntimeRejection("a public sessions directory", (evidence) => {
  evidence.state.sessions.mode = "755";
});
expectRuntimeRejection("an over-privileged service account", (evidence) => {
  evidence.accounts[0].flags = "HOST,MOD,PERSIST,WEBSESSION";
});
expectRuntimeRejection("an unpinned server image user", (evidence) => {
  evidence.serverContainer.imageUser = "1000:1000";
});
expectRuntimeRejection("a stale running server image", (evidence) => {
  evidence.serverContainer.runningImageId = `sha256:${"5".repeat(64)}`;
});
expectRuntimeRejection("a root command-agent image", (evidence) => {
  evidence.agentContainer.imageUser = "";
});
expectRuntimeRejection("a stale running command-agent image", (evidence) => {
  evidence.agentContainer.runningImageId = `sha256:${"6".repeat(64)}`;
});
expectRuntimeRejection("a greeting-only unhealthy agent", (evidence) => {
  evidence.agentContainer.healthStatus = "unhealthy";
});
expectRuntimeRejection("Drawpile attached to worker control", (evidence) => {
  evidence.networkRuntime.control[0].Containers["server-container-id"] = {
    IPv4Address: `${environment.TOPOMARE_DRAWPILE_SERVER_NATIVE_IPV4}/29`,
  };
});
expectRuntimeRejection("agent listening on the native network only", (evidence) => {
  evidence.agentContainer.networks.control.IPAddress =
    environment.TOPOMARE_DRAWPILE_AGENT_NATIVE_IPV4;
});
for (const key of [
  "allowGuests",
  "allowGuestHosts",
  "allowGuestWeb",
  "allowGuestWebSession",
  "allowGuestWebHosts",
]) {
  expectRuntimeRejection(`${key}=true`, (evidence) => {
    evidence.serverSettings[key] = true;
  });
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
