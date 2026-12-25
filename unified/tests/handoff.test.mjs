import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const script = await readFile(new URL("../public/drawpile-auth/handoff.js", import.meta.url), "utf8");
const username = "tm_0000000000000000001";
const parentOrigin = "https://rockdevdraw.topomare.de";
const launchId = "11111111-1111-4111-8111-111111111111";
const problemId = "22222222-2222-4222-8222-222222222222";
const presentation = { schemaVersion: 1, contract: "topomare.rockdev.editor-presentation.v1",
  launchId, targetProblemId: problemId,
  layers: [{ problemId, layerId: 257, stableCode: "R000001", presentationName: "North arête" }] };

async function harness({ hostname = "rockdb.topomare.de", protocol = "https:", identityStatus = 200, search = `?launch=${launchId}`, cookie = "__Host-topomare-csrf=test-csrf", top = false } = {}) {
  const messages = [], requests = [], listeners = {};
  const status = { textContent: "", setAttribute() {} };
  const parent = { postMessage(message, target) { messages.push({ message, target }); } };
  const window = { location: { hostname, protocol, search }, addEventListener(type, handler) { listeners[type] = handler; } };
  window.parent = top ? window : parent;
  runInNewContext(script, {
    Headers, URLSearchParams, window,
    document: { cookie, querySelector: () => status },
    fetch: async (path, init) => {
      requests.push({ path, init });
      return path.endsWith("/identity")
        ? { ok: identityStatus === 200, status: identityStatus, json: async () => ({ username }) }
        : path.endsWith("/presentation")
          ? { ok: true, json: async () => presentation }
          : { ok: true, json: async () => ({ status: "auth", token: "test-signed-token" }) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { parent, messages, requests, listeners, status };
}

test("the handoff uses the RockDB session and answers only its exact editor parent", async () => {
  const h = await harness();
  assert.equal(h.requests[0].path, "/development/api/v1/rockdev/drawpile/identity");
  assert.equal(h.requests[0].init.credentials, "same-origin");
  assert.equal(h.requests[0].init.headers.get("x-topomare-csrf"), null);
  assert.equal(h.messages[0].target, parentOrigin);
  assert.equal(h.messages[0].message.username, username);
  const data = { type: "auth-authenticate", args: { group: "rockdev-drawers", nonce: "1234", s: "server" } };
  for (const event of [
    { origin: "https://rockdb.topomare.de", source: h.parent, data },
    { origin: "https://rockdev.topomare.de", source: h.parent, data },
    { origin: "https://hostile.invalid", source: h.parent, data },
    { origin: parentOrigin, source: {}, data },
    { origin: parentOrigin, source: h.parent, data: { ...data, extra: true } },
    { origin: parentOrigin, source: h.parent, data: { ...data, args: { ...data.args, group: "administrators" } } },
  ]) await h.listeners.message(event);
  assert.equal(h.requests.length, 1);
  await h.listeners.message({ origin: parentOrigin, source: h.parent, data });
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests[1].path, "/development/api/v1/rockdev/drawpile/auth");
  assert.equal(h.requests[1].init.headers.get("x-topomare-csrf"), "test-csrf");
  assert.deepEqual(JSON.parse(h.requests[1].init.body), { username, nonce: "1234", group: "rockdev-drawers", launchId, session: "server" });
  assert.equal(h.requests[2].path, `/development/api/v6/rockdev/editor-launches/${launchId}/presentation`);
  assert.equal(h.messages[1].target, parentOrigin);
  assert.equal(h.messages[1].message.token, "test-signed-token");
  assert.deepEqual(h.messages[1].message.presentation, presentation);
  // One authorization per page: a second request is ignored.
  await h.listeners.message({ origin: parentOrigin, source: h.parent, data });
  assert.equal(h.requests.length, 3);
});

test("the editor origin follows this installation's own host", async () => {
  const h = await harness({ hostname: "rockdb.example.org.au" });
  assert.equal(h.messages[0].target, "https://rockdevdraw.example.org.au");
});

test("the handoff asks for nothing from another host, an insecure page or a top-level tab", async () => {
  for (const options of [{ hostname: "rockdevdraw.topomare.de" }, { hostname: "rockdb.topomare.de.attacker.example".replace("rockdb.", "evil-rockdb.") },
    { hostname: "localhost" }, { protocol: "http:" }, { top: true }, { search: `?launch=${launchId}&next=https://attacker.example` }, { search: "?launch=nope" }]) {
    const h = await harness(options);
    assert.equal(h.requests.length, 0, JSON.stringify(options));
    assert.equal(h.messages.length, 0);
    assert.notEqual(h.status.textContent, "");
  }
});

test("a missing session or a missing CSRF token cannot start Drawpile authentication", async () => {
  const denied = await harness({ identityStatus: 401 });
  assert.equal(denied.requests.length, 1);
  assert.equal(denied.messages.length, 0);
  assert.equal(denied.listeners.message, undefined);
  assert.match(denied.status.textContent, /401/);
  const h = await harness({ cookie: "" });
  await h.listeners.message({ origin: parentOrigin, source: h.parent,
    data: { type: "auth-authenticate", args: { group: "rockdev-drawers", nonce: "1234", s: "server" } } });
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 1);
  assert.match(h.status.textContent, /Sign in to RockDB/);
});
