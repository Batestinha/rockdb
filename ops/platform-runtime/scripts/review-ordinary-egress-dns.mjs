#!/usr/bin/env node

import { resolve4 } from "node:dns/promises";
import { isIPv4 } from "node:net";
import process from "node:process";

const expected = process.argv.slice(2);
if (expected.length !== 2 || expected.some((address) => !isIPv4(address))) {
  throw new Error("usage: review-ordinary-egress-dns.mjs <IPv4-A> <IPv4-B>");
}

const answers = await resolve4("auth.topomare.de", { ttl: true });
const addresses = [...new Set(answers.map(({ address }) => address))].sort(compareIpv4);
const configured = [...new Set(expected)].sort(compareIpv4);
if (
  configured.length !== 2 ||
  addresses.length !== 2 ||
  JSON.stringify(addresses) !== JSON.stringify(configured)
) {
  process.stderr.write(
    `error: auth.topomare.de A records differ from the exact two-address policy; ` +
    `resolved=${JSON.stringify(addresses)} configured=${JSON.stringify(configured)}\n`,
  );
  process.exit(1);
}

process.stdout.write(`${JSON.stringify({
  schemaVersion: 1,
  checkedAt: new Date().toISOString(),
  hostname: "auth.topomare.de",
  ipv4: addresses,
  ttlSeconds: Object.fromEntries(
    addresses.map((address) => [
      address,
      Math.min(...answers.filter((answer) => answer.address === address).map(({ ttl }) => ttl)),
    ]),
  ),
}, null, 2)}\n`);

function compareIpv4(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}
