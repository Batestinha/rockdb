import process from "node:process";
import { isIPv4 } from "node:net";

function fail(message) {
  process.stderr.write(`error: effective runtime binding validation failed: ${message}\n`);
  process.exit(1);
}

function parseExpected(specification) {
  const separator = specification.indexOf("=");
  if (separator < 1) fail("invalid expected-binding specification");
  const service = specification.slice(0, separator);
  const value = specification.slice(separator + 1);
  const bindings = value === "" ? [] : value.split(",").map((entry) => {
    const match = /^(\d+\/tcp)@127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(entry);
    if (!match || Number(match[2]) > 65_535) fail(`invalid expected binding for ${service}`);
    return `${match[1]}@127.0.0.1:${match[2]}`;
  });
  return [service, bindings.sort()];
}

function activeBindings(bindingMap) {
  return Object.entries(bindingMap ?? {}).flatMap(([containerPort, bindings]) => {
    if (bindings === null || bindings === undefined) return [];
    if (!Array.isArray(bindings)) fail(`invalid engine binding object for ${containerPort}`);
    return bindings.map((binding) =>
      `${containerPort}@${binding.HostIp}:${binding.HostPort}`);
  }).sort();
}

const [
  projectName,
  publicationNetworkContainersJson,
  egressNetworkContainersJson,
  oidcIpv4A,
  oidcIpv4B,
  ...bindingSpecifications
] = process.argv.slice(2);
if (
  !projectName ||
  !publicationNetworkContainersJson ||
  !egressNetworkContainersJson ||
  !isIPv4(oidcIpv4A ?? "") ||
  !isIPv4(oidcIpv4B ?? "") ||
  oidcIpv4A === oidcIpv4B ||
  bindingSpecifications.length === 0
) {
  fail("validator invocation is incomplete");
}

const expectedByService = new Map(bindingSpecifications.map(parseExpected));
if (expectedByService.size !== bindingSpecifications.length) fail("duplicate expected service");
const publicationOnlyServices = new Set([
  "catalog-web",
  "hub-web",
  "keycloak",
  "media-gateway",
  "rockdev-web",
]);
const externalDnsConstrainedServices = new Set(expectedByService.keys());
const expectedNetworksByService = new Map([
  ["database", [`${projectName}_backend`]],
  ["keycloak", [`${projectName}_backend`, "topomare-host-publication"]],
  ["api", [
    `${projectName}_backend`,
    `${projectName}_media-control`,
    "topomare-browser-control",
    "topomare-ordinary-egress",
  ]],
  ["media-gateway", [`${projectName}_media-control`, "topomare-host-publication"]],
  ["media-retention-worker", [`${projectName}_backend`, `${projectName}_media-control`]],
  ["hub-web", [`${projectName}_frontend`, "topomare-host-publication"]],
  ["catalog-web", [`${projectName}_frontend`, "topomare-host-publication"]],
  ["rockdev-web", [`${projectName}_frontend`, "topomare-host-publication"]],
]);

const inputChunks = [];
for await (const chunk of process.stdin) inputChunks.push(chunk);
const inspections = JSON.parse(Buffer.concat(inputChunks).toString("utf8"));
if (!Array.isArray(inspections) || inspections.length !== expectedByService.size) {
  fail("running container count does not match the release contract");
}

const inspectionsByService = new Map();
for (const inspection of inspections) {
  const labels = inspection.Config?.Labels ?? {};
  const service = labels["com.docker.compose.service"];
  if (!expectedByService.has(service) || inspectionsByService.has(service)) {
    fail(`unexpected or duplicate service container: ${service ?? "unlabelled"}`);
  }
  if (labels["com.docker.compose.project"] !== projectName) {
    fail(`container belongs to the wrong Compose project: ${service}`);
  }
  if (inspection.State?.Running !== true) fail(`container is not running: ${service}`);
  inspectionsByService.set(service, inspection);
}

for (const [service, expected] of expectedByService) {
  const inspection = inspectionsByService.get(service);
  if (!inspection) fail(`running service is absent: ${service}`);
  const effective = activeBindings(inspection.NetworkSettings?.Ports);
  const requested = activeBindings(inspection.HostConfig?.PortBindings);
  if (JSON.stringify(effective) !== JSON.stringify(expected)) {
    fail(`engine did not activate the exact loopback bindings for ${service}`);
  }
  if (JSON.stringify(requested) !== JSON.stringify(expected)) {
    fail(`container request drifted from the exact loopback bindings for ${service}`);
  }
  const networks = inspection.NetworkSettings?.Networks ?? {};
  const actualNetworks = Object.keys(networks).sort();
  const expectedNetworks = expectedNetworksByService.get(service)?.sort();
  if (JSON.stringify(actualNetworks) !== JSON.stringify(expectedNetworks)) {
    fail(`effective network set drifted for ${service}`);
  }
  const hasPublicationNetwork = Object.hasOwn(networks, "topomare-host-publication");
  if (hasPublicationNetwork !== publicationOnlyServices.has(service)) {
    fail(`host-publication membership drifted for ${service}`);
  }
  if (externalDnsConstrainedServices.has(service)
    && JSON.stringify(inspection.HostConfig?.Dns) !== JSON.stringify(["127.0.0.1"])) {
    fail(`external DNS forwarding is not disabled for ${service}`);
  }
  if (service === "api") {
    if (networks["topomare-ordinary-egress"]?.IPAddress !== "172.30.253.2") {
      fail("API ordinary-egress source address drifted");
    }
    const hostPins = inspection.HostConfig?.ExtraHosts;
    if (!Array.isArray(hostPins) || hostPins.length !== 2) {
      fail("API OIDC host pins drifted");
    }
    const pinnedAddresses = hostPins.map((entry) => {
      const match = /^auth\.topomare\.de(?::|=)(\d+\.\d+\.\d+\.\d+)$/u.exec(entry);
      if (!match) fail("API OIDC host pin shape drifted");
      return match[1];
    }).sort();
    if (JSON.stringify(pinnedAddresses) !== JSON.stringify([oidcIpv4A, oidcIpv4B].sort())) {
      fail("API OIDC host pin addresses drifted");
    }
  } else if ((inspection.HostConfig?.ExtraHosts ?? []).some((entry) =>
    entry.startsWith("auth.topomare.de:") || entry.startsWith("auth.topomare.de="))) {
    fail(`OIDC host pin leaked to ${service}`);
  }
}

const publicationNetworkContainers = JSON.parse(publicationNetworkContainersJson);
const actualMemberIds = Object.keys(publicationNetworkContainers).sort();
const expectedMemberIds = [...publicationOnlyServices]
  .map((service) => inspectionsByService.get(service)?.Id)
  .sort();
if (JSON.stringify(actualMemberIds) !== JSON.stringify(expectedMemberIds)) {
  fail("host-publication network has an unexpected member set");
}

const egressNetworkContainers = JSON.parse(egressNetworkContainersJson);
const apiId = inspectionsByService.get("api")?.Id;
if (
  JSON.stringify(Object.keys(egressNetworkContainers).sort()) !== JSON.stringify([apiId]) ||
  egressNetworkContainers[apiId]?.IPv4Address !== "172.30.253.2/29"
) {
  fail("ordinary-egress network does not have the exact API-only member set");
}

process.stdout.write("effective loopback bindings, publication isolation and API-only egress validated\n");
