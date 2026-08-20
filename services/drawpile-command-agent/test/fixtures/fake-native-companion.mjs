#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";

const operation = process.argv[2];
const envelope = JSON.parse(readFileSync(3, "utf8"));
const accountPassword = operation === "probe" ? "" : readFileSync(4, "utf8");
const operatorRoot = operation === "probe" ? "" : readFileSync(5, "utf8");
const certificate = readFileSync(7, "utf8");
if (
  process.argv.length !== 3 ||
  !["probe", "provision", "route-layer"].includes(operation) ||
  (operation === "probe"
    ? accountPassword !== "" || operatorRoot !== ""
    : accountPassword !== "fake-account-password-12345" ||
      operatorRoot !== "fake-operator-root-12345678901234567890") ||
  certificate !== "-----BEGIN CERTIFICATE-----\nFAKE-SERVER-CERT\n-----END CERTIFICATE-----\n" ||
  !/^\/tmp\/topomare-command-agent-[A-Za-z0-9]+$/u.test(process.env.HOME ?? "") ||
  process.env.XDG_CONFIG_HOME !== `${process.env.HOME}/config` ||
  process.env.XDG_CACHE_HOME !== `${process.env.HOME}/cache` ||
  (statSync(process.env.HOME).mode & 0o777) !== 0o700 ||
  Object.values(process.env).some((value) =>
    [accountPassword, operatorRoot, certificate].some(
      (secret) => secret.length > 0 && value?.includes(secret),
    ),
  )
) {
  process.exit(71);
}

const request = envelope.request;
let response;
if (operation === "probe") {
  if (
    Object.keys(envelope).sort().join("\0") !==
      ["operation", "requiredServerCapability", "schemaVersion", "server"].join("\0") ||
    envelope.operation !== "probe" ||
    envelope.requiredServerCapability !== "topomare-durable-sync-v1" ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent"
  ) {
    process.exit(70);
  }
  response = {
    schemaVersion: 1,
    operation: "probe",
    status: "succeeded",
    serverCapability: "topomare-durable-sync-v1",
  };
} else if (operation === "provision") {
  const pixels = readFileSync(6);
  if (
    envelope.operation !== "provision" ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent" ||
    pixels.length !== envelope.background.rgbaByteLength
  ) {
    process.exit(72);
  }
  response = {
    schemaVersion: 1,
    operation: "provision",
    status: "succeeded",
    drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
    photoLayerId: 1,
  };
} else {
  if (
    envelope.operation !== "route-layer" ||
    envelope.provisionEvidence.sessionAlias !== "topo-0000000000000000001" ||
    envelope.provisionEvidence.photoLayerId !== 1 ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent"
  ) {
    process.exit(73);
  }
  response = {
    schemaVersion: 1,
    operation: "route-layer",
    status: "succeeded",
    drawpileLayerId: 2,
  };
}
process.stdout.write(JSON.stringify(response));
