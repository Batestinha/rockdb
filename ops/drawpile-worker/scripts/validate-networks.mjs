#!/usr/bin/env node

import { readFile } from "node:fs/promises";

const [modelPath] = process.argv.slice(2);
if (!modelPath || process.argv.length !== 3) {
  throw new Error("usage: validate-networks.mjs <docker-network-inspect.json>");
}
const networks = JSON.parse(await readFile(modelPath, "utf8"));
if (!Array.isArray(networks) || networks.length !== 3) {
  throw new Error("exactly three external Docker networks must be inspected");
}
const expectedNames = new Set([
  process.env.TOPOMARE_PLATFORM_NETWORK,
  process.env.TOPOMARE_DRAWPILE_COMMAND_AGENT_NETWORK,
  process.env.TOPOMARE_DRAWPILE_MEDIA_GATEWAY_NETWORK,
]);
for (const network of networks) {
  if (
    !expectedNames.delete(network?.Name) ||
    typeof network?.Id !== "string" ||
    !/^[a-f0-9]{12,64}$/u.test(network.Id) ||
    network.Driver !== "bridge" ||
    network.Scope !== "local" ||
    network.Internal !== true ||
    network.EnableIPv6 !== false
  ) {
    throw new Error("Drawpile worker networks must be exact local internal IPv4 bridges");
  }
}
if (expectedNames.size !== 0) {
  throw new Error("Docker network inspection did not cover the configured boundary");
}
