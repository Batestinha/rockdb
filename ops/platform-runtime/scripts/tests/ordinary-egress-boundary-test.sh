#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib.sh
source "${script_dir}/../lib.sh"

[[ "${EUID}" -eq 0 ]] || platform_die "ordinary-egress boundary test requires root"
[[ "${TOPOMARE_ORDINARY_EGRESS_BOUNDARY_SENTINEL:-}" == \
   TOPOMARE_ORDINARY_EGRESS_BOUNDARY_V1 ]] ||
  platform_die "ordinary-egress boundary test requires its explicit disposable sentinel"
platform_require_command docker
platform_require_command nft
platform_require_command node
platform_require_command mktemp
platform_load_env
"${script_dir}/../ordinary-egress.sh" validate-config >/dev/null

suffix="$(printf '%x' "$$")"
suffix="${suffix: -6}"
test_network="topomare-egress-boundary-${suffix}"
test_bridge="tm-eg-${suffix}"
test_table="tm_eg_${suffix}"
source_container="topomare-egress-source-${suffix}"
helper_container="topomare-egress-helper-${suffix}"
test_dir="$(mktemp -d /tmp/topomare-egress-boundary.XXXXXX)"
rendered_policy="${test_dir}/policy.nft"
test_label="ordinary-egress-boundary-${suffix}"

[[ "${test_network}" =~ ^topomare-egress-boundary-[a-f0-9]{1,6}$ \
   && "${test_bridge}" =~ ^tm-eg-[a-f0-9]{1,6}$ \
   && "${test_table}" =~ ^tm_eg_[a-f0-9]{1,6}$ \
   && "${source_container}" =~ ^topomare-egress-source-[a-f0-9]{1,6}$ \
   && "${helper_container}" =~ ^topomare-egress-helper-[a-f0-9]{1,6}$ \
   && "${test_dir}" == /tmp/topomare-egress-boundary.* \
   && -d "${test_dir}" && ! -L "${test_dir}" ]] ||
  platform_die "disposable ordinary-egress identifiers are invalid"

cleanup() {
  set +e
  if nft list table inet "${test_table}" >/dev/null 2>&1; then
    nft destroy table inet "${test_table}" >/dev/null 2>&1
  fi
  docker container rm --force "${source_container}" "${helper_container}" >/dev/null 2>&1
  docker network rm "${test_network}" >/dev/null 2>&1
  rm -rf -- "${test_dir}"
}
trap cleanup EXIT

for object in "${source_container}" "${helper_container}"; do
  ! docker container inspect "${object}" >/dev/null 2>&1 ||
    platform_die "refusing to reuse a disposable container name"
done
! docker network inspect "${test_network}" >/dev/null 2>&1 ||
  platform_die "refusing to reuse a disposable network name"
! nft list table inet "${test_table}" >/dev/null 2>&1 ||
  platform_die "refusing to reuse a disposable nftables table"

docker network create \
  --driver bridge \
  --label "de.topomare.boundary-test=${test_label}" \
  --opt "com.docker.network.bridge.name=${test_bridge}" \
  --opt com.docker.network.bridge.enable_ip_masquerade=true \
  --opt com.docker.network.bridge.enable_icc=false \
  --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
  "${test_network}" >/dev/null

network_json="$(docker network inspect "${test_network}")"
source_ipv4="$(printf '%s' "${network_json}" | node --input-type=module --eval '
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const network = JSON.parse(Buffer.concat(chunks).toString("utf8"))[0];
  const config = network?.IPAM?.Config?.[0];
  const match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/u.exec(config?.Subnet ?? "");
  if (!match || Number(match[5]) > 28) process.exit(1);
  const parts = match.slice(1, 5).map(Number);
  const base = parts.reduce((value, part) => (value << 8) + part, 0) >>> 0;
  const size = 2 ** (32 - Number(match[5]));
  const candidate = (base + Math.min(10, size - 2)) >>> 0;
  const address = [24, 16, 8, 0].map((shift) => (candidate >>> shift) & 255).join(".");
  if (address === config.Gateway) process.exit(1);
  process.stdout.write(address);
')" || platform_die "could not derive a disposable source address"

node "${script_dir}/../render-ordinary-egress-policy.mjs" \
  --template "${script_dir}/../../ordinary-egress-firewall.nft.in" \
  --table "${test_table}" \
  --bridge "${test_bridge}" \
  --api-ip "${source_ipv4}" \
  --oidc-ip-a "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
  --oidc-ip-b "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" \
  >"${rendered_policy}"
nft --check --file "${rendered_policy}"
nft --file "${rendered_policy}"

common_container_args=(
  --detach
  --network "${test_network}"
  --label "de.topomare.boundary-test=${test_label}"
  --read-only
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=4m
  --memory 96m
  --pids-limit 32
  --cap-drop ALL
  --security-opt no-new-privileges:true
  --entrypoint node
  "${TOPOMARE_API_IMAGE}"
  --input-type=module
  --eval '
    import net from "node:net";
    net.createServer((socket) => {
      socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
    }).listen(3200, "0.0.0.0");
  '
)

docker run --name "${helper_container}" \
  --dns 127.0.0.1 \
  --network-alias database \
  --network-alias media-gateway \
  "${common_container_args[@]}" >/dev/null

docker run --name "${source_container}" \
  --ip "${source_ipv4}" \
  --dns 127.0.0.1 \
  --publish 127.0.0.1::3200 \
  --add-host "auth.topomare.de=${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
  --add-host "auth.topomare.de=${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" \
  "${common_container_args[@]}" >/dev/null

docker exec "${source_container}" node --input-type=module --eval '
  import { lookup } from "node:dns/promises";
  const expected = process.argv.slice(1).sort();
  const auth = (await lookup("auth.topomare.de", { all: true, family: 4 }))
    .map(({ address }) => address).sort();
  if (JSON.stringify(auth) !== JSON.stringify(expected)) process.exit(41);
  for (const service of ["database", "media-gateway"]) {
    const internal = await lookup(service, { all: true, family: 4 });
    if (internal.length !== 1 || !internal[0].address) process.exit(42);
  }
' "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
  "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" ||
  platform_die "pinned host or internal Docker service-name resolution failed"

published_endpoint="$(docker port "${source_container}" 3200/tcp)"
[[ "${published_endpoint}" =~ ^127\.0\.0\.1:([1-9][0-9]{0,4})$ ]] ||
  platform_die "disposable loopback publication is not exact"
published_port="${BASH_REMATCH[1]}"
node --input-type=module --eval '
  import http from "node:http";
  const port = Number(process.argv[1]);
  await new Promise((resolve, reject) => {
    const request = http.get({ host: "127.0.0.1", port, path: "/" }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if (response.statusCode === 200 && body === "ok") resolve();
        else reject(new Error("unexpected loopback response"));
      });
    });
    request.setTimeout(3000, () => request.destroy(new Error("loopback timeout")));
    request.once("error", reject);
  });
' "${published_port}" || platform_die "ordinary-egress blocked loopback publication replies"

docker exec "${source_container}" node --input-type=module --eval '
  import dgram from "node:dgram";
  import net from "node:net";
  const labels = "example.com".split(".");
  const question = Buffer.concat([
    ...labels.map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label)])),
    Buffer.from([0, 0, 1, 0, 1]),
  ]);
  const header = Buffer.from([0x6a, 0x31, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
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
    if (result !== null && (result.rcode !== 2 || result.answers !== 0)) process.exit(43);
  }
' || platform_die "Docker embedded DNS forwarded an arbitrary external query"

unapproved_ipv4=1.0.0.1
if [[ "${unapproved_ipv4}" == "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A}" \
   || "${unapproved_ipv4}" == "${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B}" ]]; then
  unapproved_ipv4=8.8.4.4
fi

docker exec "${source_container}" node --input-type=module --eval '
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
  "${unapproved_ipv4}" \
  "$(printf '%s' "${network_json}" | node --input-type=module --eval '
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    process.stdout.write(JSON.parse(Buffer.concat(chunks).toString("utf8"))[0].IPAM.Config[0].Gateway);
  ')" || platform_die "ordinary-egress positive or negative TCP boundary failed"

firewall_json="$(nft --json list table inet "${test_table}")"
printf '%s' "${firewall_json}" | node --input-type=module --eval '
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const rules = JSON.parse(Buffer.concat(chunks).toString("utf8")).nftables
    .filter((entry) => entry.rule).map((entry) => entry.rule);
  const counters = rules.map((rule) => ({
    chain: rule.chain,
    packets: rule.expr.find((expression) => expression.counter)?.counter?.packets,
  }));
  if (counters.length !== 4
    || counters[0].chain !== "constrain_forward" || counters[0].packets < 2
    || counters[1].chain !== "constrain_forward" || counters[1].packets < 2
    || counters[2].chain !== "deny_host_input" || counters[2].packets < 1
    || counters[3].chain !== "deny_host_input" || counters[3].packets < 1) process.exit(1);
' || platform_die "ordinary-egress allow/drop counters lack probe evidence"

printf 'ordinary-egress isolated loopback, DNS and TCP positive/negative boundary tests passed\n'
