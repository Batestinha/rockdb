#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseLedger, signLedger, verifyLedgerSignature } from "./signature.js";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    ledger: { type: "string" },
    "private-key": { type: "string" },
    "public-key": { type: "string" },
    signature: { type: "string" },
    "key-id": { type: "string" },
  },
});

const command = positionals[0];
if (!command || !values.ledger || !values.signature) {
  throw new Error(
    "usage: topomare-ledger sign|verify --ledger FILE --signature FILE " +
      "[--private-key FILE --key-id ID | --public-key FILE]",
  );
}

const ledger = parseLedger(JSON.parse(await readFile(values.ledger, "utf8")));

if (command === "sign") {
  if (!values["private-key"] || !values["key-id"]) {
    throw new Error("sign requires --private-key and --key-id");
  }
  const privateKey = await readFile(values["private-key"]);
  const detached = signLedger(ledger, privateKey, values["key-id"]);
  await writeFile(values.signature, `${JSON.stringify(detached, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`signed ledger with ${detached.keyId}: ${detached.contentSha256}\n`);
} else if (command === "verify") {
  if (!values["public-key"]) {
    throw new Error("verify requires --public-key");
  }
  const publicKey = await readFile(values["public-key"]);
  const detached = JSON.parse(await readFile(values.signature, "utf8"));
  const verified = verifyLedgerSignature(ledger, detached, publicKey);
  process.stdout.write(`verified ledger with ${verified.keyId}: ${verified.contentSha256}\n`);
} else {
  throw new Error(`unknown command: ${command}`);
}
