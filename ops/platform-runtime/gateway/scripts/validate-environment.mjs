const drawpileValue = process.env.TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM;
const drawpileWebValue = process.env.TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM;

function fail(message) {
  process.stderr.write(`gateway environment invalid: ${message}\n`);
  process.exit(1);
}

function ipv4Parts(value, label) {
  const parts = value.split(".");
  if (
    parts.length !== 4 ||
    parts.some((part) => !/^(?:0|[1-9][0-9]{0,2})$/u.test(part))
  ) {
    fail(`${label} must contain a canonical IPv4 address`);
  }
  const numbers = parts.map(Number);
  if (numbers.some((part) => part > 255)) {
    fail(`${label} contains an out-of-range IPv4 octet`);
  }
  return numbers;
}

function isRfc1918(parts) {
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}

function endpoint(value, label) {
  const match = /^([^:]+):([0-9]+)$/u.exec(value);
  if (!match) fail(`${label} must be IPv4:port`);
  const address = ipv4Parts(match[1], label);
  const port = Number(match[2]);
  if (String(port) !== match[2] || port < 1 || port > 65535) {
    fail(`${label} has an invalid canonical port`);
  }
  return { address, port };
}

if (!drawpileValue) {
  fail("TOPOMARE_GATEWAY_DRAWPILE_WEBSOCKET_UPSTREAM is required");
}
const drawpile = endpoint(drawpileValue, "Drawpile WebSocket upstream");
if (!isRfc1918(drawpile.address)) {
  fail("Drawpile upstream must use a reviewed RFC1918 address");
}
if (drawpile.port !== 27751) {
  fail("Drawpile upstream must use the reviewed WebSocket port 27751");
}

if (!drawpileWebValue) {
  fail("TOPOMARE_GATEWAY_DRAWPILE_WEB_UPSTREAM is required");
}
const drawpileWeb = endpoint(drawpileWebValue, "Drawpile web upstream");
if (!(drawpileWeb.address.join(".") === "127.0.0.1" || isRfc1918(drawpileWeb.address))) {
  fail("Drawpile web upstream must use loopback or a reviewed RFC1918 address");
}
if (drawpileWeb.port < 1024 || [27750, 27751, 27780].includes(drawpileWeb.port)) {
  fail("Drawpile web upstream must use a non-Drawpile unprivileged service port");
}
if (drawpileWebValue === drawpileValue) {
  fail("Drawpile web and WebSocket upstreams must differ");
}

process.stdout.write("gateway environment valid\n");
