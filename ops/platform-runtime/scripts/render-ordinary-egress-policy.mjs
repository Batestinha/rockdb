#!/usr/bin/env node

import { isIPv4 } from "node:net";
import { readFile } from "node:fs/promises";
import process from "node:process";

function fail(message) {
  process.stderr.write(`error: ordinary-egress policy is invalid: ${message}\n`);
  process.exit(1);
}

function option(name) {
  const index = process.argv.indexOf(name);
  if (index === -1 || index + 1 >= process.argv.length) fail(`missing ${name}`);
  return process.argv[index + 1];
}

const allowedArguments = new Set([
  "--template", "--table", "--bridge", "--api-ip", "--oidc-ip-a", "--oidc-ip-b",
]);
if (process.argv.length !== 14) fail("argument count");
const seenArguments = new Set();
for (let index = 2; index < process.argv.length; index += 2) {
  if (!allowedArguments.has(process.argv[index]) || index + 1 >= process.argv.length) {
    fail("unexpected argument");
  }
  if (seenArguments.has(process.argv[index])) fail("duplicate argument");
  seenArguments.add(process.argv[index]);
}

const templatePath = option("--template");
const table = option("--table");
const bridge = option("--bridge");
const apiIp = option("--api-ip");
const oidcIps = [option("--oidc-ip-a"), option("--oidc-ip-b")];

if (!/^[a-z][a-z0-9_]{0,31}$/u.test(table)) fail("table name");
if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/u.test(bridge)) fail("bridge name");
if (!isIPv4(apiIp)) fail("API source address");
if (new Set(oidcIps).size !== 2) fail("OIDC addresses must be distinct");
for (const address of oidcIps) {
  if (!isPublicUnicastIpv4(address)) fail(`OIDC address is not public unicast IPv4: ${address}`);
}

let rendered = await readFile(templatePath, "utf8");
const replacements = new Map([
  ["@TABLE@", table],
  ["@BRIDGE@", bridge],
  ["@API_IPV4@", apiIp],
  ["@OIDC_IPV4_ELEMENTS@", [...oidcIps].sort(compareIpv4).join(", ")],
]);
for (const [placeholder, value] of replacements) {
  const occurrences = rendered.split(placeholder).length - 1;
  if (occurrences === 0) fail(`template lacks ${placeholder}`);
  rendered = rendered.replaceAll(placeholder, value);
}
if (/@[A-Z0-9_]+@/u.test(rendered)) fail("template contains an unresolved placeholder");
process.stdout.write(rendered);

function octets(address) {
  return address.split(".").map(Number);
}

function compareIpv4(left, right) {
  const a = octets(left);
  const b = octets(right);
  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function isPublicUnicastIpv4(address) {
  if (!isIPv4(address)) return false;
  const [a, b, c] = octets(address);
  return !(
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}
