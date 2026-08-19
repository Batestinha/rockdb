import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const gatewayDirectory = join(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(
  await readFile(join(gatewayDirectory, "release-manifest.json"), "utf8"),
);
const index = await readFile(join(gatewayDirectory, "assets/landing/index.html"), "utf8");
const stylesheet = await readFile(join(gatewayDirectory, "assets/landing/style.css"), "utf8");

const digest = (value) => createHash("sha256").update(value).digest("hex");

assert.deepEqual(manifest.staticAssets, {
  installRoot: "/usr/share/caddy/topomare/1.0.0-precutover.6",
  owner: "root:root",
  directoryMode: "0755",
  fileMode: "0644",
  files: [
    {
      source: "assets/landing/index.html",
      installName: "index.html",
      sha256: digest(index),
    },
    {
      source: "assets/landing/style.css",
      installName: "style.css",
      sha256: digest(stylesheet),
    },
  ],
});

assert.match(index, /^<!doctype html>\n<html lang="en">/u);
assert.match(index, /<meta name="viewport"/u);
assert.match(index, /<title>Topomare<\/title>/u);
assert.match(index, /<h1 id="topomare-title">Topomare<\/h1>/u);
assert.match(index, /href="\/style\.css"/u);
assert.match(index, /href="https:\/\/gallery\.topomare\.de\/"/u);

assert.doesNotMatch(index, /<(?:script|form|iframe|object|embed|video|audio|source)\b/iu);
assert.doesNotMatch(index, /\s(?:src|srcset|action|ping|integrity|crossorigin)=/iu);
assert.doesNotMatch(index, /\son[a-z]+=|javascript:/iu);
assert.doesNotMatch(index, /(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/u);
assert.doesNotMatch(index, /(?:localStorage|sessionStorage|document\.cookie)/u);
assert.doesNotMatch(index, /(?:\/api(?:\/|\b)|\/auth(?:\/|\b)|\/login(?:\/|\b)|\/session(?:\/|\b))/iu);
assert.doesNotMatch(index, /http:\/\//iu);

const hrefs = [...index.matchAll(/\shref="([^"]+)"/gu)].map((match) => match[1]);
assert.deepEqual(hrefs, ["/style.css", "https://gallery.topomare.de/"]);
assert.doesNotMatch(stylesheet, /@import|url\s*\(/iu);
assert.doesNotMatch(stylesheet, /expression\s*\(|javascript:/iu);

process.stdout.write("gateway standalone landing asset policy valid\n");
