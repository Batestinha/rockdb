import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const validator = fileURLToPath(new URL("../validate-runtime-bindings.mjs", import.meta.url));
const project = "topomare-runtime-binding-test";
const specifications = [
  "database=",
  "keycloak=8080/tcp@127.0.0.1:58080,9000/tcp@127.0.0.1:59000",
  "api=3200/tcp@127.0.0.1:13200",
  "media-gateway=59090/tcp@127.0.0.1:3213",
  "media-retention-worker=",
  "hub-web=8080/tcp@127.0.0.1:3210",
  "catalog-web=8080/tcp@127.0.0.1:3211",
  "rockdev-web=8080/tcp@127.0.0.1:3212",
];
const publicationServices = new Set([
  "keycloak",
  "media-gateway",
  "hub-web",
  "catalog-web",
  "rockdev-web",
]);
const expectedNetworks = new Map([
  ["database", [`${project}_backend`]],
  ["keycloak", [`${project}_backend`, "topomare-host-publication"]],
  ["api", [
    `${project}_backend`,
    `${project}_media-control`,
    "topomare-browser-control",
    "topomare-ordinary-egress",
  ]],
  ["media-gateway", [`${project}_media-control`, "topomare-host-publication"]],
  ["media-retention-worker", [`${project}_backend`, `${project}_media-control`]],
  ["hub-web", [`${project}_frontend`, "topomare-host-publication"]],
  ["catalog-web", [`${project}_frontend`, "topomare-host-publication"]],
  ["rockdev-web", [`${project}_frontend`, "topomare-host-publication"]],
]);

function parsedBindings(specification) {
  const value = specification.slice(specification.indexOf("=") + 1);
  const ports = {};
  if (value === "") return ports;
  for (const item of value.split(",")) {
    const [containerPort, host] = item.split("@");
    const separator = host.lastIndexOf(":");
    ports[containerPort] = [{ HostIp: host.slice(0, separator), HostPort: host.slice(separator + 1) }];
  }
  return ports;
}

const oidcAddresses = ["1.1.1.1", "8.8.8.8"];
const dnsConstrainedServices = new Set(expectedNetworks.keys());
const inspections = specifications.map((specification, index) => {
  const service = specification.slice(0, specification.indexOf("="));
  const ports = parsedBindings(specification);
  return {
    Id: (index + 1).toString(16).padStart(64, "0"),
    Config: { Labels: {
      "com.docker.compose.project": project,
      "com.docker.compose.service": service,
    } },
    State: { Running: true },
    HostConfig: {
      Dns: dnsConstrainedServices.has(service) ? ["127.0.0.1"] : [],
      ExtraHosts: service === "api"
        ? oidcAddresses.map((address) => `auth.topomare.de:${address}`)
        : null,
      PortBindings: structuredClone(ports),
    },
    NetworkSettings: {
      Ports: structuredClone(ports),
      Networks: Object.fromEntries(expectedNetworks.get(service).map((network) => [network, {
        IPAddress: service === "api" && network === "topomare-ordinary-egress"
          ? "172.30.253.2"
          : "",
      }])),
    },
  };
});
const networkContainers = Object.fromEntries(inspections
  .filter((inspection) => publicationServices.has(
    inspection.Config.Labels["com.docker.compose.service"],
  ))
  .map((inspection) => [inspection.Id, { Name: inspection.Config.Labels["com.docker.compose.service"] }]));
const apiInspection = inspections.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "api");
const egressNetworkContainers = {
  [apiInspection.Id]: {
    Name: "api",
    IPv4Address: "172.30.253.2/29",
  },
};

function validate(
  candidateInspections = inspections,
  candidateMembers = networkContainers,
  candidateEgressMembers = egressNetworkContainers,
) {
  return spawnSync(process.execPath, [
    validator,
    project,
    JSON.stringify(candidateMembers),
    JSON.stringify(candidateEgressMembers),
    ...oidcAddresses,
    ...specifications,
  ], {
    encoding: "utf8",
    input: JSON.stringify(candidateInspections),
  });
}

const valid = validate();
assert.equal(valid.status, 0, valid.stderr);

const inactiveEffectivePort = structuredClone(inspections);
inactiveEffectivePort.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "hub-web")
  .NetworkSettings.Ports["8080/tcp"] = null;
assert.notEqual(validate(inactiveEffectivePort).status, 0,
  "validator accepted a requested but inactive engine port mapping");

const inactiveKeycloakPort = structuredClone(inspections);
inactiveKeycloakPort.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "keycloak")
  .NetworkSettings.Ports["8080/tcp"] = null;
assert.notEqual(validate(inactiveKeycloakPort).status, 0,
  "validator accepted an inactive Keycloak loopback mapping");

const externalDns = structuredClone(inspections);
externalDns.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "api")
  .HostConfig.Dns = [];
assert.notEqual(validate(externalDns).status, 0,
  "validator accepted Docker external DNS forwarding");

const unexpectedMember = structuredClone(networkContainers);
unexpectedMember["f".repeat(64)] = { Name: "unexpected" };
assert.notEqual(validate(inspections, unexpectedMember).status, 0,
  "validator accepted an unexpected publication-network member");

const extraEgressNetwork = structuredClone(inspections);
extraEgressNetwork.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "hub-web")
  .NetworkSettings.Networks["topomare-ordinary-egress"] = {};
assert.notEqual(validate(extraEgressNetwork).status, 0,
  "validator accepted an extra ordinary-egress attachment");

const keycloakEgress = structuredClone(inspections);
keycloakEgress.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "keycloak")
  .NetworkSettings.Networks["topomare-ordinary-egress"] = { IPAddress: "172.30.253.3" };
assert.notEqual(validate(keycloakEgress).status, 0,
  "validator accepted Keycloak ordinary-egress membership");

const hostPinDrift = structuredClone(inspections);
hostPinDrift.find((inspection) =>
  inspection.Config.Labels["com.docker.compose.service"] === "api")
  .HostConfig.ExtraHosts[1] = "auth.topomare.de:9.9.9.9";
assert.notEqual(validate(hostPinDrift).status, 0,
  "validator accepted an unreviewed API OIDC host pin");

const extraEgressMember = structuredClone(egressNetworkContainers);
extraEgressMember["f".repeat(64)] = { Name: "unexpected", IPv4Address: "172.30.253.3/29" };
assert.notEqual(validate(inspections, networkContainers, extraEgressMember).status, 0,
  "validator accepted an unexpected ordinary-egress member");

process.stdout.write("effective runtime binding validator tests passed\n");
