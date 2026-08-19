#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
runtime_dir="$(cd -- "${script_dir}/.." && pwd)"

network_name=topomare-host-publication
bridge_name=topomare-pub0
firewall_family=inet
firewall_table=topomare_host_publication
network_label=host-publication-v1

installed_root=/usr/local/libexec/topomare-platform
installed_script="${installed_root}/scripts/host-publication.sh"
installed_rules="${installed_root}/host-publication-firewall.nft"
installed_reference_unit="${installed_root}/systemd/topomare-host-publication-firewall.service"
installed_reference_docker_dropin="${installed_root}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf"
installed_unit=/etc/systemd/system/topomare-host-publication-firewall.service
installed_docker_dropin=/etc/systemd/system/docker.service.d/20-topomare-host-publication-firewall.conf
tracked_rules="${runtime_dir}/host-publication-firewall.nft"
tracked_unit="${runtime_dir}/systemd/topomare-host-publication-firewall.service"
tracked_docker_dropin="${runtime_dir}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf"
layout_test_root="${TOPOMARE_HOST_PUBLICATION_LAYOUT_TEST_ROOT:-}"
if [[ -n "${layout_test_root}" ]]; then
  [[ "${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}" == 1 \
     && "${layout_test_root}" == /tmp/topomare-platform-runtime-test.* \
     && -d "${layout_test_root}" && ! -L "${layout_test_root}" ]] || {
    printf '%s\n' 'error: invalid disposable host-publication layout root' >&2
    exit 1
  }
  installed_root="${layout_test_root}/usr/local/libexec/topomare-platform"
  installed_script="${installed_root}/scripts/host-publication.sh"
  installed_rules="${installed_root}/host-publication-firewall.nft"
  installed_reference_unit="${installed_root}/systemd/topomare-host-publication-firewall.service"
  installed_reference_docker_dropin="${installed_root}/systemd/docker.service.d/20-topomare-host-publication-firewall.conf"
  installed_unit="${layout_test_root}/etc/systemd/system/topomare-host-publication-firewall.service"
  installed_docker_dropin="${layout_test_root}/etc/systemd/system/docker.service.d/20-topomare-host-publication-firewall.conf"
fi

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is unavailable: $1"
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || die "host-publication administration requires the deployment root"
}

validate_firewall() {
  local rules_json
  require_command nft
  require_command node
  rules_json="$(nft --json list table "${firewall_family}" "${firewall_table}")" ||
    die "host-publication firewall table is absent"
  printf '%s' "${rules_json}" | node --input-type=module --eval '
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const document = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const entries = document.nftables.filter((entry) => !entry.metainfo);
    const fail = (message) => {
      process.stderr.write(`error: host-publication firewall drifted: ${message}\n`);
      process.exit(1);
    };
    const tables = entries.filter((entry) => entry.table).map((entry) => entry.table);
    const chains = entries.filter((entry) => entry.chain).map((entry) => entry.chain);
    const rules = entries.filter((entry) => entry.rule).map((entry) => entry.rule);
    if (entries.some((entry) => !entry.table && !entry.chain && !entry.rule)) fail("unexpected object");
    if (tables.length !== 1 || tables[0].family !== "inet"
      || tables[0].name !== "topomare_host_publication") fail("table identity");
    const expectedChains = new Map([
      ["deny_new_forward", "forward"],
      ["deny_new_host_input", "input"],
    ]);
    if (chains.length !== expectedChains.size) fail("chain count");
    for (const chain of chains) {
      if (chain.family !== "inet" || chain.table !== "topomare_host_publication"
        || chain.type !== "filter" || chain.prio !== -1 || chain.policy !== "accept"
        || expectedChains.get(chain.name) !== chain.hook) fail(`chain ${chain.name}`);
    }
    const isInterfaceMatch = (statement) => statement?.match?.op === "=="
      && statement.match.left?.meta?.key === "iifname"
      && statement.match.right === "topomare-pub0";
    const isEstablishedMatch = (statement) => statement?.match?.op === "in"
      && statement.match.left?.ct?.key === "state"
      && JSON.stringify(statement.match.right) === JSON.stringify(["established", "related"]);
    const isReplyDirection = (statement) => statement?.match?.op === "=="
      && statement.match.left?.ct?.key === "direction"
      && statement.match.right === "reply";
    for (const chainName of expectedChains.keys()) {
      const chainRules = rules.filter((rule) => rule.chain === chainName);
      if (chainRules.length !== 2) fail(`rules for ${chainName}`);
      const established = chainRules[0].expr;
      const denied = chainRules[1].expr;
      if (established.length !== 4 || !isInterfaceMatch(established[0])
        || !isReplyDirection(established[1]) || !isEstablishedMatch(established[2])
        || !Object.hasOwn(established[3], "accept")) fail(`return rule for ${chainName}`);
      if (denied.length !== 3 || !isInterfaceMatch(denied[0])
        || !Object.hasOwn(denied[1], "counter")
        || !Object.hasOwn(denied[2], "drop")) fail(`deny rule for ${chainName}`);
    }
    if (rules.some((rule) => rule.family !== "inet"
      || rule.table !== "topomare_host_publication"
      || !expectedChains.has(rule.chain))) fail("rule ownership");
  '
}

apply_firewall() {
  require_root
  require_command nft
  [[ -f "${tracked_rules}" && ! -L "${tracked_rules}" ]] ||
    die "host-publication nftables policy is unavailable"
  nft --check --file "${tracked_rules}"
  # `destroy` and recreation are one nftables transaction, so reapplication
  # never leaves a permissive interval.
  nft --file "${tracked_rules}"
  validate_firewall
}

validate_installed_files() {
  require_command cmp
  require_command stat
  local source_file installed_file expected_mode
  while read -r source_file installed_file expected_mode; do
    [[ -f "${installed_file}" && ! -L "${installed_file}" ]] ||
      die "installed host-publication guard is unavailable: ${installed_file}"
    cmp --silent -- "${source_file}" "${installed_file}" ||
      die "installed host-publication guard is stale: ${installed_file}"
    [[ "$(stat -c '%u:%g:%a' -- "${installed_file}")" == "0:0:${expected_mode}" \
       || -n "${layout_test_root}" ]] ||
      die "installed host-publication guard ownership or mode drifted: ${installed_file}"
  done <<EOF
${BASH_SOURCE[0]} ${installed_script} 755
${tracked_rules} ${installed_rules} 644
${tracked_unit} ${installed_unit} 644
${tracked_docker_dropin} ${installed_docker_dropin} 644
EOF
}

validate_systemd_ordering() {
  local docker_requires docker_after guard_fragment
  docker_requires="$(systemctl show --property Requires --value docker.service)"
  docker_after="$(systemctl show --property After --value docker.service)"
  guard_fragment="$(systemctl show --property FragmentPath --value \
    topomare-host-publication-firewall.service)"
  [[ " ${docker_requires} " == *' topomare-host-publication-firewall.service '* \
     && " ${docker_after} " == *' topomare-host-publication-firewall.service '* ]] ||
    die "Docker has not loaded the required host-publication guard ordering"
  [[ "${guard_fragment}" == "${installed_unit}" ]] ||
    die "effective host-publication firewall unit drifted"
}

validate_network() {
  local network_json
  require_command docker
  require_command node
  network_json="$(docker network inspect "${network_name}")" ||
    die "external host-publication network is absent"
  printf '%s' "${network_json}" | node --input-type=module --eval '
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const networks = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const network = networks[0];
    const expectedOptions = {
      "com.docker.network.bridge.enable_icc": "false",
      "com.docker.network.bridge.enable_ip_masquerade": "false",
      "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1",
      "com.docker.network.bridge.name": "topomare-pub0",
    };
    const fail = (message) => {
      process.stderr.write(`error: host-publication network drifted: ${message}\n`);
      process.exit(1);
    };
    if (networks.length !== 1 || network.Name !== "topomare-host-publication"
      || network.Driver !== "bridge" || network.Scope !== "local"
      || network.Internal !== false || network.EnableIPv6 !== false
      || network.Attachable !== false || network.Ingress !== false) fail("network boundary");
    if (JSON.stringify(Object.fromEntries(Object.entries(network.Options).sort()))
      !== JSON.stringify(Object.fromEntries(Object.entries(expectedOptions).sort()))) fail("driver options");
    if (network.Labels?.["de.topomare.boundary"] !== "host-publication-v1") fail("ownership label");
  '
  [[ -d "/sys/class/net/${bridge_name}" ]] ||
    die "host-publication bridge interface is absent"
}

validate_installation() {
  require_root
  require_command systemctl
  validate_installed_files
  systemctl is-enabled --quiet topomare-host-publication-firewall.service ||
    die "host-publication firewall service is not enabled"
  systemctl is-active --quiet topomare-host-publication-firewall.service ||
    die "host-publication firewall service is not active"
  validate_systemd_ordering
  validate_firewall
  validate_network
}

prepare_network() {
  require_root
  require_command docker
  require_command systemctl
  validate_installed_files
  systemctl is-enabled --quiet topomare-host-publication-firewall.service ||
    die "host-publication firewall service is not enabled"
  systemctl is-active --quiet topomare-host-publication-firewall.service ||
    die "host-publication firewall service is not active"
  validate_systemd_ordering
  "${installed_script}" apply
  if ! docker network inspect "${network_name}" >/dev/null 2>&1; then
    docker network create \
      --driver bridge \
      --label "de.topomare.boundary=${network_label}" \
      --opt "com.docker.network.bridge.name=${bridge_name}" \
      --opt com.docker.network.bridge.enable_ip_masquerade=false \
      --opt com.docker.network.bridge.enable_icc=false \
      --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
      "${network_name}" >/dev/null
  fi
  validate_firewall
  validate_network
  printf 'host-publication network and fail-closed egress guard prepared\n'
}

install_guard() {
  require_root
  require_command install
  require_command systemctl
  for path in "${tracked_rules}" "${tracked_unit}" "${tracked_docker_dropin}"; do
    [[ -f "${path}" && ! -L "${path}" ]] || die "tracked installation input is invalid: ${path}"
  done
  install -d -o root -g root -m 0755 "${installed_root}/scripts"
  install -o root -g root -m 0755 -- "${BASH_SOURCE[0]}" "${installed_script}"
  install -o root -g root -m 0644 -- "${tracked_rules}" "${installed_rules}"
  install -D -o root -g root -m 0644 -- "${tracked_unit}" "${installed_reference_unit}"
  install -D -o root -g root -m 0644 -- \
    "${tracked_docker_dropin}" "${installed_reference_docker_dropin}"
  install -o root -g root -m 0644 -- "${tracked_unit}" "${installed_unit}"
  install -D -o root -g root -m 0644 -- "${tracked_docker_dropin}" "${installed_docker_dropin}"
  systemctl daemon-reload
  systemctl enable topomare-host-publication-firewall.service >/dev/null
  # Never restart the guard: after the Docker Requires= drop-in is loaded, a
  # guard restart could propagate a stop to the already-running daemon.
  systemctl start topomare-host-publication-firewall.service
  "${installed_script}" apply
  prepare_network
  printf 'persistent host-publication guard installed; Docker was not restarted\n'
}

case "${1:-}" in
  apply)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot apply firewall state"
    [[ "$#" -eq 1 ]] || die "usage: host-publication.sh apply"
    apply_firewall
    ;;
  install)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot install host state"
    [[ "$#" -eq 1 ]] || die "usage: host-publication.sh install"
    install_guard
    ;;
  prepare)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot prepare Docker state"
    [[ "$#" -eq 1 ]] || die "usage: host-publication.sh prepare"
    prepare_network
    ;;
  validate)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot validate live host state"
    [[ "$#" -eq 1 ]] || die "usage: host-publication.sh validate"
    validate_installation
    printf 'host-publication network and fail-closed egress guard validated\n'
    ;;
  validate-files)
    [[ "$#" -eq 1 ]] || die "usage: host-publication.sh validate-files"
    [[ -n "${layout_test_root}" ]] || die "validate-files is available only to the disposable layout test"
    validate_installed_files
    printf 'installed host-publication file layout validated\n'
    ;;
  *)
    die "usage: host-publication.sh {apply|install|prepare|validate}"
    ;;
esac
