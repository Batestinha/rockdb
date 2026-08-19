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

network_containers="$(docker network inspect --format '{{json .Containers}}' \
  topomare-host-publication)" || platform_die "host-publication network is absent"

docker container inspect "${container_ids[@]}" |
  node "${script_dir}/validate-runtime-bindings.mjs" \
    "${COMPOSE_PROJECT_NAME}" "${network_containers}" \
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

printf 'effective publication-only TCP and direct embedded-DNS denial validated\n'
