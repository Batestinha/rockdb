#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=../lib.sh
source "${runtime_dir}/scripts/lib.sh"

platform_require_command curl
platform_require_command docker
platform_require_command nft
platform_require_command node
platform_load_env
[[ "${EUID}" -eq 0 ]] || platform_die "host-publication boundary test requires root"
[[ "${TOPOMARE_API_IMAGE:-}" =~ @sha256:[a-f0-9]{64}$ ]] ||
  platform_die "boundary test requires the digest-pinned API image"
docker image inspect "${TOPOMARE_API_IMAGE}" >/dev/null 2>&1 ||
  platform_die "boundary test image is not present locally"

suffix="$(printf '%06x' "$$")"
suffix="${suffix: -6}"
test_network="topomare-host-publication-test-${suffix}"
test_container="topomare-host-publication-test-${suffix}"
test_bridge="tm-pub-t${suffix}"
test_table="topomare_pub_test_${suffix}"

cleanup() {
  docker container rm --force "${test_container}" >/dev/null 2>&1 || true
  docker network rm "${test_network}" >/dev/null 2>&1 || true
  nft destroy table inet "${test_table}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

[[ ! -e "/sys/class/net/${test_bridge}" ]] || platform_die "disposable bridge name collided"
docker network inspect "${test_network}" >/dev/null 2>&1 &&
  platform_die "disposable network name collided"
docker container inspect "${test_container}" >/dev/null 2>&1 &&
  platform_die "disposable container name collided"

nft --file - <<NFT
destroy table inet ${test_table}
table inet ${test_table} {
  chain deny_new_forward {
    type filter hook forward priority -1; policy accept;
    iifname "${test_bridge}" ct direction reply ct state established,related accept
    iifname "${test_bridge}" counter drop
  }
  chain deny_new_host_input {
    type filter hook input priority -1; policy accept;
    iifname "${test_bridge}" ct direction reply ct state established,related accept
    iifname "${test_bridge}" counter drop
  }
}
NFT

docker network create \
  --driver bridge \
  --label de.topomare.test=host-publication-boundary \
  --opt "com.docker.network.bridge.name=${test_bridge}" \
  --opt com.docker.network.bridge.enable_ip_masquerade=false \
  --opt com.docker.network.bridge.enable_icc=false \
  --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
  "${test_network}" >/dev/null
docker run --detach --pull never \
  --name "${test_container}" \
  --label de.topomare.test=host-publication-boundary \
  --network "${test_network}" \
  --dns 127.0.0.1 \
  --publish 127.0.0.1::8080 \
  --read-only \
  --cap-drop ALL \
  --security-opt no-new-privileges:true \
  --user 10001:10001 \
  --entrypoint node \
  "${TOPOMARE_API_IMAGE}" \
  --input-type=module --eval \
    'import http from "node:http"; http.createServer((_, response) => response.end("ok")).listen(8080, "0.0.0.0"); setInterval(() => {}, 60_000);' \
  >/dev/null

host_port="$(docker container inspect --format \
  '{{(index (index .NetworkSettings.Ports "8080/tcp") 0).HostPort}}' "${test_container}")"
[[ "${host_port}" =~ ^[1-9][0-9]{0,4}$ ]] || platform_die "engine did not activate a host port"
for _ in $(seq 1 30); do
  if response="$(curl --fail --silent --max-time 1 "http://127.0.0.1:${host_port}/")"; then
    break
  fi
  sleep 0.1
done
[[ "${response:-}" == ok ]] || platform_die "loopback publication did not reach the container"
[[ "$(docker container inspect --format '{{(index (index .NetworkSettings.Ports "8080/tcp") 0).HostIp}}' \
  "${test_container}")" == 127.0.0.1 ]] || platform_die "published probe port is not loopback-only"

docker exec "${test_container}" node --input-type=module --eval '
  import net from "node:net";
  const socket = net.connect({ host: "1.1.1.1", port: 443 });
  const timeout = setTimeout(() => { socket.destroy(); process.exit(0); }, 1500);
  socket.once("connect", () => { clearTimeout(timeout); socket.destroy(); process.exit(21); });
  socket.once("error", () => { clearTimeout(timeout); process.exit(0); });
' || platform_die "publication-only container established external TCP egress"

gateway="$(docker network inspect --format '{{(index .IPAM.Config 0).Gateway}}' "${test_network}")"
docker exec "${test_container}" node --input-type=module --eval '
  import net from "node:net";
  const socket = net.connect({ host: process.argv[1], port: 22 });
  const timeout = setTimeout(() => { socket.destroy(); process.exit(0); }, 1000);
  socket.once("connect", () => { clearTimeout(timeout); socket.destroy(); process.exit(22); });
  socket.once("error", () => { clearTimeout(timeout); process.exit(23); });
' "${gateway}" || platform_die "publication-only container reached a new host flow"

docker exec "${test_container}" node --input-type=module --eval '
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
  const udp = await new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const timeout = setTimeout(() => { socket.close(); reject(new Error("udp-timeout")); }, 2000);
    socket.once("message", (response) => { clearTimeout(timeout); socket.close(); resolve(verdict(response)); });
    socket.send(query, 53, "127.0.0.11");
  });
  const tcp = await new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.11", port: 53 });
    const timeout = setTimeout(() => { socket.destroy(); reject(new Error("tcp-timeout")); }, 2000);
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
    socket.once("error", reject);
  });
  if (udp.rcode !== 2 || udp.answers !== 0 || tcp.rcode !== 2 || tcp.answers !== 0) process.exit(24);
' || platform_die "Docker embedded DNS forwarded an external query"

firewall_json="$(nft --json list table inet "${test_table}")"
printf '%s' "${firewall_json}" | node --input-type=module --eval '
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const entries = JSON.parse(Buffer.concat(chunks).toString("utf8")).nftables;
  const counters = entries.filter((entry) => entry.rule)
    .flatMap((entry) => entry.rule.expr)
    .filter((expression) => expression.counter)
    .map((expression) => expression.counter.packets);
  if (counters.length !== 2 || counters.some((packets) => packets < 1)) process.exit(1);
' || platform_die "host-publication deny rules did not observe both negative probes"

printf 'host-publication positive loopback and negative TCP/host/DNS boundary tests passed\n'
