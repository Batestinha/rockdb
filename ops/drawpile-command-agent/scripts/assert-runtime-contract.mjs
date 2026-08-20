#!/usr/bin/env node
import { pathToFileURL } from "node:url";

const SERVER_USER = "10001:10001";
const ACCOUNT_USERNAME = "topomare-agent";
const ACCOUNT_FLAGS = ["HOST", "PERSIST", "WEBSESSION"];
const REQUIRED_CAPABILITY = "topomare-durable-sync-v1";
const GUEST_SWITCHES = [
  "allowGuests",
  "allowGuestHosts",
  "allowGuestWeb",
  "allowGuestWebSession",
  "allowGuestWebHosts",
];

function fail(message) {
  throw new Error(message);
}

function exactPinnedImage(value, label) {
  if (
    typeof value !== "string" ||
    !/^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(value) ||
    /@sha256:0{64}$/u.test(value)
  ) {
    fail(`${label} is not one non-placeholder immutable image digest`);
  }
}

function exactImageId(value, label) {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value)) {
    fail(`${label} is not one local content-addressed image ID`);
  }
}

function commandValue(command, flag) {
  const index = Array.isArray(command) ? command.indexOf(flag) : -1;
  return index < 0 ? undefined : command[index + 1];
}

function normalizedFlags(value) {
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((flag) => flag.trim().toUpperCase())
    .filter(Boolean)
    .sort();
}

export function assertRuntimeContract(evidence) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    fail("runtime evidence must be one object");
  }
  const expected = evidence.expected;
  exactPinnedImage(expected?.serverImage, "expected custom server image");
  exactPinnedImage(expected?.agentImage, "expected command-agent image");
  if (
    typeof expected?.stateRoot !== "string" ||
    !/^\/(?:var\/lib|srv)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/drawpile$/u.test(
      expected.stateRoot,
    )
  ) {
    fail("expected Drawpile state root must be one narrow absolute path");
  }
  if (
    typeof expected?.agentStateRoot !== "string" ||
    !/^\/(?:var\/lib|srv)\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*\/drawpile-command-agent$/u.test(
      expected.agentStateRoot,
    ) ||
    expected.agentStateRoot === expected.stateRoot
  ) {
    fail("expected command-agent state root must be narrow and separate");
  }
  for (const [value, label] of [
    [expected?.serverNativeIpv4, "server native-control IPv4"],
    [expected?.agentNativeIpv4, "agent native-control IPv4"],
    [expected?.agentControlIpv4, "agent worker-control IPv4"],
  ]) {
    if (typeof value !== "string" || !/^172\.(?:1[6-9]|2[0-9]|3[01])\.(?:[0-9]{1,3})\.(?:[0-9]{1,3})$/u.test(value)) {
      fail(`${label} must be one private IPv4 address`);
    }
  }
  if (
    new Set([
      expected.serverNativeIpv4,
      expected.agentNativeIpv4,
      expected.agentControlIpv4,
    ]).size !== 3 ||
    typeof expected?.controlNetworkName !== "string" ||
    !/^[a-z0-9][a-z0-9._-]{0,62}$/u.test(expected.controlNetworkName)
  ) {
    fail("command-agent network identities are invalid or overlap");
  }

  const services = evidence.compose?.services;
  const server = services?.["drawpile-srv"];
  const agent = services?.["drawpile-command-agent"];
  if (!server || !agent) fail("merged Compose services are incomplete");
  if (server.image !== expected.serverImage || server.user !== SERVER_USER) {
    fail("merged Compose did not hard-pin the custom server image and user");
  }
  if (
    commandValue(server.command, "--sessions") !== "/home/drawpile/sessions" ||
    commandValue(server.command, "--database") !== "/home/drawpile/config.db" ||
    commandValue(server.command, "--listen") !== expected.serverNativeIpv4
  ) {
    fail("merged Compose did not retain file-backed Drawpile state");
  }
  const serverVolumes = server.volumes ?? [];
  if (
    serverVolumes.length !== 1 ||
    serverVolumes[0]?.type !== "bind" ||
    serverVolumes[0]?.source !== expected.stateRoot ||
    serverVolumes[0]?.target !== "/home/drawpile" ||
    serverVolumes[0]?.read_only === true ||
    serverVolumes[0]?.bind?.create_host_path !== false
  ) {
    fail("merged Compose server state bind is not exact and precreated");
  }
  if (
    server.ulimits?.core === undefined ||
    agent.image !== expected.agentImage ||
    agent.user !== SERVER_USER ||
    agent.network_mode !== undefined
  ) {
    fail("merged Compose process or namespace boundary drifted");
  }
  if (
    JSON.stringify(Object.keys(server.networks ?? {}).sort()) !==
      JSON.stringify(["drawpile-command-native", "drawpile-internal"]) ||
    server.networks?.["drawpile-command-native"]?.ipv4_address !==
      expected.serverNativeIpv4 ||
    JSON.stringify(Object.keys(agent.networks ?? {}).sort()) !==
      JSON.stringify(["drawpile-command-native", "drawpile-export-control"]) ||
    agent.networks?.["drawpile-command-native"]?.ipv4_address !==
      expected.agentNativeIpv4 ||
    agent.networks?.["drawpile-export-control"]?.ipv4_address !==
      expected.agentControlIpv4 ||
    evidence.compose?.networks?.["drawpile-export-control"]?.name !==
      expected.controlNetworkName ||
    evidence.compose?.networks?.["drawpile-export-control"]?.external !== true
  ) {
    fail("worker-facing network is not isolated from Drawpile listeners");
  }
  const agentStateVolumes = (agent.volumes ?? []).filter(
    (volume) => volume?.target === "/var/lib/topomare/drawpile-command-agent",
  );
  if (
    agentStateVolumes.length !== 1 ||
    agentStateVolumes[0]?.type !== "bind" ||
    agentStateVolumes[0]?.source !== expected.agentStateRoot ||
    agentStateVolumes[0]?.read_only === true ||
    agentStateVolumes[0]?.bind?.create_host_path !== false
  ) {
    fail("command-agent durable state is not one separate precreated bind");
  }

  const runtimeServer = evidence.serverContainer;
  exactImageId(runtimeServer?.expectedImageId, "expected server image ID");
  exactImageId(runtimeServer?.runningImageId, "running server image ID");
  if (
    runtimeServer?.configImage !== expected.serverImage ||
    runtimeServer.runningImageId !== runtimeServer.expectedImageId ||
    runtimeServer?.configUser !== SERVER_USER ||
    runtimeServer?.imageUser !== SERVER_USER
  ) {
    fail("running server or its image has the wrong identity");
  }
  const runtimeMounts = runtimeServer?.mounts ?? [];
  const coreLimit = (runtimeServer?.ulimits ?? []).find(
    (limit) => limit?.Name === "core",
  );
  if (
    runtimeMounts.length !== 1 ||
    runtimeMounts[0]?.Type !== "bind" ||
    runtimeMounts[0]?.Source !== expected.stateRoot ||
    runtimeMounts[0]?.Destination !== "/home/drawpile" ||
    runtimeMounts[0]?.RW !== true ||
    coreLimit?.Soft !== 0 ||
    coreLimit?.Hard !== 0
  ) {
    fail("running server state mount differs from merged Compose");
  }
  const runtimeAgent = evidence.agentContainer;
  exactImageId(runtimeAgent?.expectedImageId, "expected command-agent image ID");
  exactImageId(runtimeAgent?.runningImageId, "running command-agent image ID");
  if (
    runtimeAgent?.configImage !== expected.agentImage ||
    runtimeAgent.runningImageId !== runtimeAgent.expectedImageId ||
    runtimeAgent?.configUser !== SERVER_USER ||
    runtimeAgent?.imageUser !== SERVER_USER ||
    runtimeAgent?.healthStatus !== "healthy"
  ) {
    fail("command-agent readiness is not live and capability-attested");
  }
  const serverAddresses = Object.values(runtimeServer?.networks ?? {})
    .map((network) => network?.IPAddress)
    .filter(Boolean)
    .sort();
  const agentAddresses = Object.values(runtimeAgent?.networks ?? {})
    .map((network) => network?.IPAddress)
    .filter(Boolean)
    .sort();
  if (
    JSON.stringify(serverAddresses) !==
      JSON.stringify([
        expected.serverNativeIpv4,
        commandValue(server.command, "--websocket-listen"),
      ].sort()) ||
    JSON.stringify(agentAddresses) !==
      JSON.stringify([
        expected.agentNativeIpv4,
        expected.agentControlIpv4,
      ].sort())
  ) {
    fail("running network attachments differ from the disjoint Compose model");
  }
  const nativeRuntime = evidence.networkRuntime?.native?.[0];
  const controlRuntime = evidence.networkRuntime?.control?.[0];
  const networkMemberIds = (network) => Object.keys(network?.Containers ?? {});
  if (
    nativeRuntime?.Internal !== true ||
    nativeRuntime?.EnableIPv6 === true ||
    nativeRuntime?.Options?.["com.docker.network.bridge.name"] !==
      expected.nativeBridge ||
    nativeRuntime?.IPAM?.Config?.[0]?.Subnet !== expected.nativeSubnet ||
    nativeRuntime?.IPAM?.Config?.[0]?.Gateway !== expected.nativeGateway ||
    controlRuntime?.Name !== expected.controlNetworkName ||
    controlRuntime?.Internal !== true ||
    controlRuntime?.EnableIPv6 === true ||
    controlRuntime?.IPAM?.Config?.[0]?.Subnet !== expected.controlSubnet ||
    controlRuntime?.IPAM?.Config?.[0]?.Gateway !== expected.controlGateway ||
    !networkMemberIds(nativeRuntime).includes(runtimeServer.containerId) ||
    !networkMemberIds(nativeRuntime).includes(runtimeAgent.containerId) ||
    networkMemberIds(controlRuntime).includes(runtimeServer.containerId) ||
    !networkMemberIds(controlRuntime).includes(runtimeAgent.containerId)
  ) {
    fail("live worker-control network can reach Drawpile or lost its isolation");
  }

  const state = evidence.state;
  if (
    state?.fileType !== "directory" ||
    state?.symlink !== false ||
    state?.canonicalPath !== expected.stateRoot ||
    state?.mode !== "700" ||
    state?.uid !== 10001 ||
    state?.gid !== 10001 ||
    state?.writableFromServer !== true
  ) {
    fail("Drawpile durable state is not preowned, private, and writable");
  }
  const sessions = state.sessions;
  if (
    sessions?.fileType !== "directory" ||
    sessions?.symlink !== false ||
    sessions?.canonicalPath !== `${expected.stateRoot}/sessions` ||
    sessions?.mode !== "700" ||
    sessions?.uid !== 10001 ||
    sessions?.gid !== 10001 ||
    sessions?.writableFromServer !== true
  ) {
    fail("file-backed sessions path is not exact, contained, private, and writable");
  }

  const settings = evidence.serverSettings;
  for (const key of GUEST_SWITCHES) {
    if (settings?.[key] !== false) fail(`server setting ${key} must be false`);
  }
  if (
    settings?.invites !== false ||
    settings?.forceNsfm !== false ||
    settings?.idleTimeLimit !== 0 ||
    settings?.allowIdleOverride !== false ||
    settings?.unlistedHostPolicy !== ""
  ) {
    fail("server session defaults differ from the canonical native boundary");
  }

  if (!Array.isArray(evidence.accounts)) fail("account inventory is unavailable");
  const matchingAccounts = evidence.accounts.filter(
    (account) =>
      typeof account?.username === "string" &&
      account.username.toLowerCase() === ACCOUNT_USERNAME,
  );
  if (
    matchingAccounts.length !== 1 ||
    matchingAccounts[0].username !== ACCOUNT_USERNAME ||
    matchingAccounts[0].locked !== false ||
    JSON.stringify(normalizedFlags(matchingAccounts[0].flags)) !==
      JSON.stringify(ACCOUNT_FLAGS)
  ) {
    fail("dedicated Drawpile account authority is absent or over-privileged");
  }
  if (evidence.requiredServerCapability !== REQUIRED_CAPABILITY) {
    fail("readiness evidence did not require the durable-sync capability");
  }
}

async function main() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > 1024 * 1024) fail("runtime evidence exceeds one MiB");
    chunks.push(chunk);
  }
  const evidence = JSON.parse(Buffer.concat(chunks, length).toString("utf8"));
  assertRuntimeContract(evidence);
  process.stdout.write(
    "Drawpile command-agent runtime is ready with the exact durable server boundary\n",
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`runtime readiness failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
