// The Drawpile sign-in handoff for the unified RockDB origin. The editor shell frames this page when it was opened
// from RockDB; the page proves the RockDB session to the RockDev service and returns one signed, launch-bound
// authorization to the editor and to nothing else. It mirrors RockDev's own handoff, on this host's session.
const status = document.querySelector("#status");
const parentWindow = window.parent;
const group = "rockdev-drawers";
const api = "/development/api";
// The editor is the `rockdevdraw` sibling of this host. Nothing in the address or a message can name another.
const host = /^rockdb\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(window.location.hostname);
const parentOrigin = window.location.protocol === "https:" && host ? "https://rockdevdraw." + host[1] : undefined;
let busy = false;
let complete = false;

function fail(message) {
  status.textContent = message;
  status.setAttribute("data-state", "error");
}

function csrfToken() {
  for (const part of document.cookie.split(";")) {
    const [name, ...value] = part.trim().split("=");
    if (["__Host-topomare-csrf", "topomare_csrf"].includes(name)) {
      return decodeURIComponent(value.join("="));
    }
  }
  return undefined;
}

function exactAuthenticateMessage(event) {
  const value = event.data;
  return event.origin === parentOrigin && event.source === parentWindow &&
    value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === "args\0type" &&
    value.type === "auth-authenticate" && value.args !== null &&
    typeof value.args === "object" && !Array.isArray(value.args) &&
    Object.keys(value.args).sort().join("\0") === "group\0nonce\0s" &&
    value.args.group === group && typeof value.args.nonce === "string" &&
    /^[1-9a-f][0-9a-f]{0,15}$/.test(value.args.nonce) &&
    typeof value.args.s === "string" && value.args.s.length >= 1 &&
    value.args.s.length <= 255 ? value : undefined;
}

async function request(path, init = {}) {
  const headers = new Headers(init.headers);
  if (init.method === "POST") {
    const csrf = csrfToken();
    if (!csrf) throw new Error("Sign in to RockDB, then reopen the topo editor.");
    headers.set("x-topomare-csrf", csrf);
  }
  return fetch(api + path, { ...init, headers, credentials: "same-origin" });
}

async function start() {
  if (!parentOrigin) throw new Error("Open the topo editor from RockDB.");
  if (parentWindow === window) throw new Error("This page must be opened by Drawpile.");
  const params = new URLSearchParams(window.location.search);
  if ([...params.keys()].some((key) => key !== "name" && key !== "launch") ||
      params.getAll("name").length > 1 || params.getAll("launch").length !== 1 ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(params.get("launch"))) {
    throw new Error("The Drawpile handoff URL contains unsupported parameters.");
  }
  const identityResponse = await request("/v1/rockdev/drawpile/identity");
  if (!identityResponse.ok) throw new Error(`Drawing access was denied (${identityResponse.status}).`);
  const identity = await identityResponse.json();
  if (
    identity === null || typeof identity !== "object" || Array.isArray(identity) ||
    Object.keys(identity).sort().join("") !== "username" ||
    typeof identity.username !== "string" || !/^[a-z0-9_-]{22}$/.test(identity.username)
  ) throw new Error("The drawing identity is not valid.");
  const suggested = params.get("name");
  if (suggested !== null && suggested !== identity.username) {
    throw new Error("The Drawpile username does not match this account.");
  }
  window.addEventListener("message", async (event) => {
    const message = exactAuthenticateMessage(event);
    if (!message || busy || complete) return;
    busy = true;
    status.textContent = "Signing Drawpile access…";
    try {
      const response = await request("/v1/rockdev/drawpile/auth", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: identity.username,
          nonce: message.args.nonce,
          group,
          launchId: params.get("launch"),
          session: message.args.s,
        }),
      });
      if (!response.ok) throw new Error(`The login was denied (${response.status}).`);
      const result = await response.json();
      if (
        result === null || typeof result !== "object" || Array.isArray(result) ||
        Object.keys(result).sort().join("\0") !== "status\0token" ||
        result.status !== "auth" || typeof result.token !== "string"
      ) throw new Error("The authorization response is not valid.");
      const presentationResponse = await request(
        `/v6/rockdev/editor-launches/${encodeURIComponent(params.get("launch"))}/presentation`,
      );
      if (!presentationResponse.ok) {
        throw new Error("Problem layers could not be loaded. Reopen the editor from RockDB.");
      }
      const presentation = await presentationResponse.json();
      if (presentation?.schemaVersion !== 1 ||
          presentation.contract !== "topomare.rockdev.editor-presentation.v1" ||
          presentation.launchId !== params.get("launch") ||
          !Array.isArray(presentation.layers) || presentation.layers.length < 1) {
        throw new Error("Problem layers changed. Reopen the editor from RockDB.");
      }
      complete = true;
      parentWindow.postMessage({ type: "auth-identified", token: result.token, presentation }, parentOrigin);
      status.textContent = "Authorized. Returning to Drawpile…";
    } catch (error) {
      fail(error instanceof Error ? error.message : "Drawpile authorization failed.");
    } finally {
      busy = false;
    }
  });
  parentWindow.postMessage({ type: "auth-username-selected", username: identity.username }, parentOrigin);
  status.textContent = "Waiting for Drawpile…";
}

start().catch((error) => fail(error instanceof Error ? error.message : "Drawpile authorization failed."));
