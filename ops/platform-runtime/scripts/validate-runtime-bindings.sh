#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib.sh
source "${script_dir}/lib.sh"

platform_require_command docker
platform_require_command node
platform_load_env

[[ "${EUID}" -eq 0 ]] || platform_die "effective runtime binding validation requires the deployment root"
"${script_dir}/host-publication.sh" validate >/dev/null
"${script_dir}/ordinary-egress.sh" validate >/dev/null

services=(
  database keycloak api media-gateway media-retention-worker
  hub-web catalog-web rockdev-web
)
container_ids=()
declare -A service_ids=()
for service in "${services[@]}"; do
  container_id="$(platform_compose ps --quiet --status running "${service}")"
  [[ "${container_id}" =~ ^[a-f0-9]{64}$ ]] ||
    platform_die "expected exactly one running container for ${service}"
  container_ids+=("${container_id}")
  service_ids["${service}"]="${container_id}"
done

publication_network_containers="$(docker network inspect --format '{{json .Containers}}' \
  topomare-host-publication)" || platform_die "host-publication network is absent"
egress_network_containers="$(docker network inspect --format '{{json .Containers}}' \
  topomare-ordinary-egress)" || platform_die "ordinary-egress network is absent"

docker container inspect "${container_ids[@]}" |
  node "${script_dir}/validate-runtime-bindings.mjs" \
    "${COMPOSE_PROJECT_NAME}" \
    "${publication_network_containers}" \
    "${egress_network_containers}" \
    "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
    "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" \
    'database=' \
    "keycloak=8080/tcp@127.0.0.1:${TOPOMARE_KEYCLOAK_LOOPBACK_PORT},9000/tcp@127.0.0.1:${TOPOMARE_KEYCLOAK_MANAGEMENT_LOOPBACK_PORT}" \
    "api=3200/tcp@127.0.0.1:${TOPOMARE_API_LOOPBACK_PORT}" \
    "media-gateway=59090/tcp@127.0.0.1:${TOPOMARE_MEDIA_GATEWAY_LOOPBACK_PORT}" \
    'media-retention-worker=' \
    "hub-web=8080/tcp@127.0.0.1:${TOPOMARE_HUB_LOOPBACK_PORT}" \
    "catalog-web=8080/tcp@127.0.0.1:${TOPOMARE_CATALOG_LOOPBACK_PORT}" \
    "rockdev-web=8080/tcp@127.0.0.1:${TOPOMARE_ROCKDEV_LOOPBACK_PORT}"

docker exec "${service_ids[media-gateway]}" node --input-type=module --eval '
  import net from "node:net";
  const socket = net.connect({ host: "1.1.1.1", port: 443 });
  const timeout = setTimeout(() => { socket.destroy(); process.exit(0); }, 1500);
  socket.once("connect", () => { clearTimeout(timeout); socket.destroy(); process.exit(31); });
  socket.once("error", () => { clearTimeout(timeout); process.exit(0); });
' || platform_die "publication-only runtime established external TCP egress"

docker exec "${service_ids[media-gateway]}" node --input-type=module --eval '
  import dgram from "node:dgram";
  import net from "node:net";
  const labels = "example.com".split(".");
  const question = Buffer.concat([
    ...labels.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0, 0, 1, 0, 1]),
  ]);
  const header = Buffer.from([0x5a, 0x17, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
  const query = Buffer.concat([header, question]);
  const verdict = (response) => ({ rcode: response[3] & 0x0f, answers: response.readUInt16BE(6) });
  const udp = await new Promise((resolve) => {
    const socket = dgram.createSocket("udp4");
    const timeout = setTimeout(() => { socket.close(); resolve(null); }, 2000);
    socket.once("message", (response) => { clearTimeout(timeout); socket.close(); resolve(verdict(response)); });
    socket.send(query, 53, "127.0.0.11");
  });
  const tcp = await new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.11", port: 53 });
    const timeout = setTimeout(() => { socket.destroy(); resolve(null); }, 2000);
    let response = Buffer.alloc(0);
    socket.once("connect", () => {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(query.length);
      socket.write(Buffer.concat([length, query]));
    });
    socket.on("data", (chunk) => {
      response = Buffer.concat([response, chunk]);
      if (response.length >= 2 && response.length >= response.readUInt16BE(0) + 2) {
        clearTimeout(timeout);
        socket.destroy();
        resolve(verdict(response.subarray(2)));
      }
    });
    socket.once("error", () => { clearTimeout(timeout); resolve(null); });
  });
  for (const result of [udp, tcp]) {
    if (result !== null && (result.rcode !== 2 || result.answers !== 0)) process.exit(32);
  }
' || platform_die "Docker embedded DNS forwarded an external runtime query"

for service in api keycloak; do
  docker exec "${service_ids[${service}]}" node --input-type=module --eval '
    import dgram from "node:dgram";
    import net from "node:net";
    const labels = "example.com".split(".");
    const question = Buffer.concat([
      ...labels.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
      Buffer.from([0, 0, 1, 0, 1]),
    ]);
    const header = Buffer.from([0x7a, 0x41, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    const query = Buffer.concat([header, question]);
    const verdict = (response) => ({ rcode: response[3] & 0x0f, answers: response.readUInt16BE(6) });
    const udp = await new Promise((resolve) => {
      const socket = dgram.createSocket("udp4");
      const timeout = setTimeout(() => { socket.close(); resolve(null); }, 2000);
      socket.once("message", (response) => { clearTimeout(timeout); socket.close(); resolve(verdict(response)); });
      socket.send(query, 53, "127.0.0.11");
    });
    const tcp = await new Promise((resolve) => {
      const socket = net.connect({ host: "127.0.0.11", port: 53 });
      const timeout = setTimeout(() => { socket.destroy(); resolve(null); }, 2000);
      let response = Buffer.alloc(0);
      socket.once("connect", () => {
        const length = Buffer.alloc(2);
        length.writeUInt16BE(query.length);
        socket.write(Buffer.concat([length, query]));
      });
      socket.on("data", (chunk) => {
        response = Buffer.concat([response, chunk]);
        if (response.length >= 2 && response.length >= response.readUInt16BE(0) + 2) {
          clearTimeout(timeout);
          socket.destroy();
          resolve(verdict(response.subarray(2)));
        }
      });
      socket.once("error", () => { clearTimeout(timeout); resolve(null); });
    });
    for (const result of [udp, tcp]) {
      if (result !== null && (result.rcode !== 2 || result.answers !== 0)) process.exit(33);
    }
  ' || platform_die "Docker embedded DNS forwarded an external ${service} query"
done

docker exec "${service_ids[api]}" node --input-type=module --eval '
  import { lookup } from "node:dns/promises";
  const expected = process.argv.slice(1).sort();
  const auth = (await lookup("auth.topomare.de", { all: true, family: 4 }))
    .map(({ address }) => address).sort();
  if (JSON.stringify(auth) !== JSON.stringify(expected)) process.exit(34);
  for (const service of ["database", "media-gateway"]) {
    const internal = await lookup(service, { all: true, family: 4 });
    if (internal.length === 0) process.exit(35);
  }
' "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
  "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" ||
  platform_die "API pinned OIDC or internal service-name resolution failed"

docker exec "${service_ids[keycloak]}" node --input-type=module --eval '
  import { lookup } from "node:dns/promises";
  if ((await lookup("database", { all: true, family: 4 })).length === 0) process.exit(36);
' || platform_die "Keycloak internal database service-name resolution failed"

unapproved_ipv4=1.0.0.1
if [[ "${unapproved_ipv4}" == "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
   || "${unapproved_ipv4}" == "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" ]]; then
  unapproved_ipv4=8.8.4.4
fi
egress_gateway="$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' \
  topomare-ordinary-egress)"

docker exec "${service_ids[api]}" node --input-type=module --eval '
  import net from "node:net";
  const connect = (host, port, mustConnect) => new Promise((resolve, reject) => {
    const socket = net.connect({ host, port: Number(port) });
    const timeout = setTimeout(() => {
      socket.destroy();
      mustConnect ? reject(new Error(`allowed flow timed out: ${host}:${port}`)) : resolve();
    }, 2500);
    socket.once("connect", () => {
      clearTimeout(timeout);
      socket.destroy();
      mustConnect ? resolve() : reject(new Error(`denied flow connected: ${host}:${port}`));
    });
    socket.once("error", () => {
      clearTimeout(timeout);
      mustConnect ? reject(new Error(`allowed flow failed: ${host}:${port}`)) : resolve();
    });
  });
  const [a, b, unapproved, gateway] = process.argv.slice(1);
  await connect(a, 443, true);
  await connect(b, 443, true);
  await connect(a, 80, false);
  await connect(unapproved, 443, false);
  await connect(gateway, 22, false);
' "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
  "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" \
  "${unapproved_ipv4}" "${egress_gateway}" ||
  platform_die "API ordinary-egress positive or negative TCP boundary failed"

docker exec "${service_ids[keycloak]}" node --input-type=module --eval '
  import net from "node:net";
  const socket = net.connect({ host: process.argv[1], port: 443 });
  const timeout = setTimeout(() => { socket.destroy(); process.exit(0); }, 1500);
  socket.once("connect", () => { clearTimeout(timeout); socket.destroy(); process.exit(37); });
  socket.once("error", () => { clearTimeout(timeout); process.exit(0); });
' "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" ||
  platform_die "Keycloak unexpectedly established ordinary egress"

firewall_json="$(nft --json list table inet topomare_ordinary_egress)"
printf '%s' "${firewall_json}" | node --input-type=module --eval '
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const rules = JSON.parse(Buffer.concat(chunks).toString("utf8")).nftables
    .filter((entry) => entry.rule).map((entry) => entry.rule);
  const counters = rules.map((rule) => rule.expr.find((expression) => expression.counter)?.counter?.packets);
  if (counters.length !== 3 || counters[0] < 2 || counters[1] < 2 || counters[2] < 1) process.exit(1);
' || platform_die "ordinary-egress live allow/drop counters lack probe evidence"

printf 'effective publication isolation, DNS denial and API-only egress validated\n'
