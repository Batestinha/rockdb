#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

test_dir="$(mktemp -d /tmp/topomare-platform-runtime-test.XXXXXX)"
cleanup() { rm -rf -- "${test_dir}"; }
trap cleanup EXIT

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
fixture_env="${test_dir}/runtime.env"
rendered="${test_dir}/ordinary-egress.nft"

sed \
  -e 's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=1.1.1.1/' \
  -e 's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=8.8.8.8/' \
  "${runtime_dir}/.env.example" >"${fixture_env}"
chmod 0600 "${fixture_env}"

TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/ordinary-egress.sh" validate-config >/dev/null
TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  "${runtime_dir}/scripts/ordinary-egress.sh" render >"${rendered}"

grep -Fqx 'destroy table inet topomare_ordinary_egress' "${rendered}"
grep -Fqx '    elements = { 1.1.1.1, 8.8.8.8 }' "${rendered}"
grep -Fqx \
  '    iifname "topomare-eg0" ip saddr 172.30.253.2 ip daddr @oidc_ipv4 tcp dport 443 ct state new,established counter accept' \
  "${rendered}"
grep -Fqx \
  '    iifname "topomare-eg0" ct direction reply ct state established,related counter accept' \
  "${rendered}"
[[ "$(grep -Fxc '    iifname "topomare-eg0" counter drop' "${rendered}")" == 2 ]]
[[ "$(grep -Fc ' policy accept;' "${rendered}")" == 2 ]]

firewall_fixture="${test_dir}/firewall.json"
node --input-type=module --eval '
  const match = (left, right, op = "==") => ({ match: { op, left, right } });
  const interfaceMatch = match({ meta: { key: "iifname" } }, "topomare-eg0");
  const drop = [interfaceMatch, { counter: { packets: 3, bytes: 180 } }, { drop: null }];
  const document = { nftables: [
    { metainfo: { json_schema_version: 1 } },
    { table: { family: "inet", name: "topomare_ordinary_egress" } },
    { set: { family: "inet", table: "topomare_ordinary_egress", name: "oidc_ipv4",
      type: "ipv4_addr", elem: ["1.1.1.1", "8.8.8.8"] } },
    { chain: { family: "inet", table: "topomare_ordinary_egress", name: "constrain_forward",
      type: "filter", hook: "forward", prio: -2, policy: "accept" } },
    { chain: { family: "inet", table: "topomare_ordinary_egress", name: "deny_host_input",
      type: "filter", hook: "input", prio: -2, policy: "accept" } },
    { rule: { family: "inet", table: "topomare_ordinary_egress", chain: "constrain_forward", expr: [
      interfaceMatch,
      match({ payload: { protocol: "ip", field: "saddr" } }, "172.30.253.2"),
      match({ payload: { protocol: "ip", field: "daddr" } }, "@oidc_ipv4"),
      match({ payload: { protocol: "tcp", field: "dport" } }, 443),
      match({ ct: { key: "state" } }, ["established", "new"], "in"),
      { counter: { packets: 2, bytes: 120 } }, { accept: null },
    ] } },
    { rule: { family: "inet", table: "topomare_ordinary_egress", chain: "constrain_forward",
      expr: structuredClone(drop) } },
    { rule: { family: "inet", table: "topomare_ordinary_egress", chain: "deny_host_input",
      expr: [
        interfaceMatch,
        match({ ct: { key: "direction" } }, "reply"),
        match({ ct: { key: "state" } }, ["established", "related"], "in"),
        { counter: { packets: 2, bytes: 120 } }, { accept: null },
      ] } },
    { rule: { family: "inet", table: "topomare_ordinary_egress", chain: "deny_host_input",
      expr: structuredClone(drop) } },
  ] };
  process.stdout.write(JSON.stringify(document));
' >"${firewall_fixture}"
node "${runtime_dir}/scripts/validate-ordinary-egress-firewall.mjs" \
  topomare_ordinary_egress topomare-eg0 172.30.253.2 1.1.1.1 8.8.8.8 \
  <"${firewall_fixture}" >/dev/null
sed 's/"field":"dport"}},"right":443/"field":"dport"}},"right":80/' \
  "${firewall_fixture}" >"${test_dir}/firewall-drift.json"
if node "${runtime_dir}/scripts/validate-ordinary-egress-firewall.mjs" \
  topomare_ordinary_egress topomare-eg0 172.30.253.2 1.1.1.1 8.8.8.8 \
  <"${test_dir}/firewall-drift.json" >/dev/null 2>&1; then
  printf '%s\n' 'live-state validator accepted a drifted destination port' >&2
  exit 1
fi

# `nft --check` needs netlink read capability even though it does not mutate
# state. Exercise it where the runner has that capability; the root boundary
# test always performs the same check before installing its disposable table.
if nft list tables >/dev/null 2>&1; then
  nft --check --file "${rendered}"
fi

expect_config_rejection() {
  local label="$1"
  local expression="$2"
  local replacement="$3"
  local candidate="${test_dir}/${label}.env"
  sed "${expression}" "${fixture_env}" >"${candidate}"
  if [[ -n "${replacement}" ]]; then
    printf '%s\n' "${replacement}" >>"${candidate}"
  fi
  chmod 0600 "${candidate}"
  if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 TOPOMARE_PLATFORM_ENV_FILE="${candidate}" \
    "${runtime_dir}/scripts/ordinary-egress.sh" validate-config >/dev/null 2>&1; then
    printf 'ordinary-egress config accepted %s\n' "${label}" >&2
    exit 1
  fi
}

expect_config_rejection duplicate-a \
  's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B=1.1.1.1/' ''
expect_config_rejection private-a \
  's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=10.0.0.8/' ''
expect_config_rejection cidr-a \
  's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=1.1.1.0\/24/' ''
expect_config_rejection hostname-a \
  's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=auth.topomare.de/' ''
expect_config_rejection documentation-a \
  's/^TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=.*/TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=192.0.2.10/' ''
expect_config_rejection wrong-issuer \
  's|^TOPOMARE_OIDC_ISSUER=.*|TOPOMARE_OIDC_ISSUER=https://other.topomare.de/realms/topomare|' ''
expect_config_rejection duplicate-key '1p' \
  'TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A=9.9.9.9'
expect_config_rejection unknown-policy-key '1p' \
  'TOPOMARE_ORDINARY_EGRESS_MAIL_IPV4=9.9.9.9'

node --input-type=module --eval '
  import { readFile } from "node:fs/promises";
  const compose = await readFile(process.argv[1], "utf8");
  const between = (start, end) => {
    const from = compose.indexOf(start);
    const to = compose.indexOf(end, from + start.length);
    if (from < 0 || to < 0) throw new Error(`missing Compose section: ${start}`);
    return compose.slice(from, to);
  };
  const keycloak = between("  keycloak:\n", "  keycloak-bootstrap:\n");
  const bootstrap = between("  keycloak-bootstrap:\n", "  provision-service-database-roles:\n");
  const api = between("  api:\n", "  media-gateway:\n");
  const networks = compose.slice(compose.lastIndexOf("\nnetworks:\n"));
  const exactCount = (haystack, needle) => haystack.split(needle).length - 1;
  if (!keycloak.includes("    dns: [127.0.0.1]\n")
    || !keycloak.includes("    networks: [backend, host-publication]\n")
    || keycloak.includes("ordinary-egress")) {
    throw new Error("normal Keycloak ordinary-egress boundary drifted");
  }
  if (!bootstrap.includes("    dns: [127.0.0.1]\n")
    || !bootstrap.includes("    networks: [backend, host-publication]\n")
    || bootstrap.includes("ordinary-egress")) {
    throw new Error("bootstrap Keycloak ordinary-egress boundary drifted");
  }
  if (!api.includes("    dns: [127.0.0.1]\n")
    || exactCount(api, "      - auth.topomare.de=${TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_") !== 2
    || !api.includes("      egress:\n        ipv4_address: 172.30.253.2\n")) {
    throw new Error("API ordinary-egress boundary drifted");
  }
  if (!networks.includes("  egress:\n    name: topomare-ordinary-egress\n    external: true\n")) {
    throw new Error("external ordinary-egress network declaration drifted");
  }
' "${runtime_dir}/compose.yaml"

grep -Fqx 'Before=docker.service' \
  "${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service"
grep -Fqx 'Environment=TOPOMARE_PLATFORM_ENV_FILE=/etc/topomare/platform-runtime.env' \
  "${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service"
! grep -q '^Condition' "${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service"
grep -Fqx 'Requires=topomare-ordinary-egress-firewall.service' \
  "${runtime_dir}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf"

layout_root="${test_dir}/installed-ordinary-egress"
layout_runtime="${layout_root}/usr/local/libexec/topomare-platform"
install -d -m 0755 \
  "${layout_runtime}/scripts" \
  "${layout_runtime}/systemd/docker.service.d" \
  "${layout_root}/etc/systemd/system/docker.service.d"
install -m 0755 "${runtime_dir}/scripts/ordinary-egress.sh" \
  "${layout_runtime}/scripts/ordinary-egress.sh"
install -m 0755 "${runtime_dir}/scripts/render-ordinary-egress-policy.mjs" \
  "${layout_runtime}/scripts/render-ordinary-egress-policy.mjs"
install -m 0755 "${runtime_dir}/scripts/validate-ordinary-egress-firewall.mjs" \
  "${layout_runtime}/scripts/validate-ordinary-egress-firewall.mjs"
install -m 0755 "${runtime_dir}/scripts/review-ordinary-egress-dns.mjs" \
  "${layout_runtime}/scripts/review-ordinary-egress-dns.mjs"
install -m 0644 "${runtime_dir}/ordinary-egress-firewall.nft.in" \
  "${layout_runtime}/ordinary-egress-firewall.nft.in"
install -m 0644 "${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service" \
  "${layout_runtime}/systemd/topomare-ordinary-egress-firewall.service"
install -m 0644 \
  "${runtime_dir}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf" \
  "${layout_runtime}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
install -m 0644 "${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service" \
  "${layout_root}/etc/systemd/system/topomare-ordinary-egress-firewall.service"
install -m 0644 \
  "${runtime_dir}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf" \
  "${layout_root}/etc/systemd/system/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 \
TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
TOPOMARE_ORDINARY_EGRESS_LAYOUT_TEST_ROOT="${layout_root}" \
  "${layout_runtime}/scripts/ordinary-egress.sh" validate-files >/dev/null
printf '\n' >>"${layout_root}/etc/systemd/system/topomare-ordinary-egress-firewall.service"
if TOPOMARE_RUNTIME_TEST_DISPOSABLE=1 \
  TOPOMARE_PLATFORM_ENV_FILE="${fixture_env}" \
  TOPOMARE_ORDINARY_EGRESS_LAYOUT_TEST_ROOT="${layout_root}" \
  "${layout_runtime}/scripts/ordinary-egress.sh" validate-files >/dev/null 2>&1; then
  printf '%s\n' 'installed-copy validator accepted a drifted ordinary-egress unit' >&2
  exit 1
fi

printf 'ordinary-egress offline policy and installed-copy tests passed\n'
