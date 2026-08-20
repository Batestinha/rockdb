#!/usr/bin/env node

import { isIPv4 } from "node:net";
import process from "node:process";

const [tableName, bridgeName, apiIpv4, oidcIpv4A, oidcIpv4B] = process.argv.slice(2);
if (
  process.argv.length !== 7 ||
  !/^[a-z][a-z0-9_]{0,31}$/u.test(tableName ?? "") ||
  !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$/u.test(bridgeName ?? "") ||
  !isIPv4(apiIpv4 ?? "") ||
  !isIPv4(oidcIpv4A ?? "") ||
  !isIPv4(oidcIpv4B ?? "") ||
  oidcIpv4A === oidcIpv4B
) {
  fail("validator invocation");
}

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
let document;
try {
  document = JSON.parse(Buffer.concat(chunks).toString("utf8"));
} catch {
  fail("nftables JSON");
}
const entries = document?.nftables?.filter((entry) => !entry.metainfo);
if (!Array.isArray(entries)) fail("nftables envelope");
if (entries.some((entry) => !entry.table && !entry.set && !entry.chain && !entry.rule)) {
  fail("unexpected object");
}

const tables = entries.filter((entry) => entry.table).map((entry) => entry.table);
const sets = entries.filter((entry) => entry.set).map((entry) => entry.set);
const chains = entries.filter((entry) => entry.chain).map((entry) => entry.chain);
const rules = entries.filter((entry) => entry.rule).map((entry) => entry.rule);

if (
  tables.length !== 1 ||
  tables[0].family !== "inet" ||
  tables[0].name !== tableName
) fail("table identity");

if (sets.length !== 1) fail("set count");
const oidcSet = sets[0];
if (
  oidcSet.family !== "inet" ||
  oidcSet.table !== tableName ||
  oidcSet.name !== "oidc_ipv4" ||
  oidcSet.type !== "ipv4_addr" ||
  JSON.stringify(normalizedSetElements(oidcSet.elem)) !==
    JSON.stringify([oidcIpv4A, oidcIpv4B].sort(compareIpv4))
) fail("OIDC address set");

const expectedChains = new Map([
  ["constrain_forward", "forward"],
  ["deny_host_input", "input"],
]);
if (chains.length !== expectedChains.size) fail("chain count");
for (const chain of chains) {
  if (
    chain.family !== "inet" ||
    chain.table !== tableName ||
    chain.type !== "filter" ||
    chain.prio !== -2 ||
    chain.policy !== "accept" ||
    expectedChains.get(chain.name) !== chain.hook
  ) fail(`chain ${chain.name ?? "unknown"}`);
}

const forwardRules = rules.filter((rule) => rule.chain === "constrain_forward");
const inputRules = rules.filter((rule) => rule.chain === "deny_host_input");
if (forwardRules.length !== 2 || inputRules.length !== 2) fail("rule count");

const allowed = forwardRules[0].expr;
if (
  allowed.length !== 7 ||
  !isMetaMatch(allowed[0], "iifname", bridgeName) ||
  !isPayloadMatch(allowed[1], "ip", "saddr", apiIpv4) ||
  !isPayloadMatch(allowed[2], "ip", "daddr", "@oidc_ipv4") ||
  !isPayloadMatch(allowed[3], "tcp", "dport", 443) ||
  !isCtStateMatch(allowed[4], ["established", "new"]) ||
  !Object.hasOwn(allowed[5] ?? {}, "counter") ||
  !Object.hasOwn(allowed[6] ?? {}, "accept")
) fail("OIDC allow rule");

const returned = inputRules[0].expr;
if (
  returned.length !== 5 ||
  !isMetaMatch(returned[0], "iifname", bridgeName) ||
  !isCtDirectionMatch(returned[1], "reply") ||
  !isCtStateMatch(returned[2], ["established", "related"]) ||
  !Object.hasOwn(returned[3] ?? {}, "counter") ||
  !Object.hasOwn(returned[4] ?? {}, "accept")
) fail("host reply rule");

if (!isDropRule(forwardRules[1].expr) || !isDropRule(inputRules[1].expr)) {
  fail("terminal deny rule");
}
if (rules.some((rule) => rule.family !== "inet" || rule.table !== tableName)) {
  fail("rule ownership");
}

process.stdout.write("ordinary-egress live nftables policy validated\n");

function fail(message) {
  process.stderr.write(`error: ordinary-egress firewall drifted: ${message}\n`);
  process.exit(1);
}

function normalizedSetElements(elements) {
  if (!Array.isArray(elements) || elements.some((entry) => typeof entry !== "string")) {
    fail("OIDC address set elements");
  }
  return [...elements].sort(compareIpv4);
}

function compareIpv4(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 4; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

function isMetaMatch(statement, key, right) {
  return statement?.match?.op === "==" &&
    statement.match.left?.meta?.key === key &&
    statement.match.right === right;
}

function isPayloadMatch(statement, protocol, field, right) {
  return statement?.match?.op === "==" &&
    statement.match.left?.payload?.protocol === protocol &&
    statement.match.left?.payload?.field === field &&
    statement.match.right === right;
}

function isCtStateMatch(statement, expected) {
  const right = statement?.match?.right;
  return statement?.match?.op === "in" &&
    statement.match.left?.ct?.key === "state" &&
    Array.isArray(right) &&
    JSON.stringify([...right].sort()) === JSON.stringify([...expected].sort());
}

function isCtDirectionMatch(statement, expected) {
  return statement?.match?.op === "==" &&
    statement.match.left?.ct?.key === "direction" &&
    statement.match.right === expected;
}

function isDropRule(expressions) {
  return expressions.length === 3 &&
    isMetaMatch(expressions[0], "iifname", bridgeName) &&
    Object.hasOwn(expressions[1] ?? {}, "counter") &&
    Object.hasOwn(expressions[2] ?? {}, "drop");
}
