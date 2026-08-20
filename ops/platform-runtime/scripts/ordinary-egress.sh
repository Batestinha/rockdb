#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
runtime_dir="$(cd -- "${script_dir}/.." && pwd)"

network_name=topomare-ordinary-egress
bridge_name=topomare-eg0
network_subnet=172.30.253.0/29
network_gateway=172.30.253.1
api_ipv4=172.30.253.2
firewall_family=inet
firewall_table=topomare_ordinary_egress
network_label=ordinary-egress-v1

installed_root=/usr/local/libexec/topomare-platform
installed_script="${installed_root}/scripts/ordinary-egress.sh"
installed_renderer="${installed_root}/scripts/render-ordinary-egress-policy.mjs"
installed_validator="${installed_root}/scripts/validate-ordinary-egress-firewall.mjs"
installed_dns_reviewer="${installed_root}/scripts/review-ordinary-egress-dns.mjs"
installed_template="${installed_root}/ordinary-egress-firewall.nft.in"
installed_reference_unit="${installed_root}/systemd/topomare-ordinary-egress-firewall.service"
installed_reference_docker_dropin="${installed_root}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
installed_unit=/etc/systemd/system/topomare-ordinary-egress-firewall.service
installed_docker_dropin=/etc/systemd/system/docker.service.d/30-topomare-ordinary-egress-firewall.conf
tracked_renderer="${runtime_dir}/scripts/render-ordinary-egress-policy.mjs"
tracked_validator="${runtime_dir}/scripts/validate-ordinary-egress-firewall.mjs"
tracked_dns_reviewer="${runtime_dir}/scripts/review-ordinary-egress-dns.mjs"
tracked_template="${runtime_dir}/ordinary-egress-firewall.nft.in"
tracked_unit="${runtime_dir}/systemd/topomare-ordinary-egress-firewall.service"
tracked_docker_dropin="${runtime_dir}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
policy_env_file="${TOPOMARE_PLATFORM_ENV_FILE:-${runtime_dir}/.env}"

layout_test_root="${TOPOMARE_ORDINARY_EGRESS_LAYOUT_TEST_ROOT:-}"
if [[ -n "${layout_test_root}" ]]; then
  [[ "${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}" == 1 \
     && "${layout_test_root}" == /tmp/topomare-platform-runtime-test.* \
     && -d "${layout_test_root}" && ! -L "${layout_test_root}" ]] || {
    printf '%s\n' 'error: invalid disposable ordinary-egress layout root' >&2
    exit 1
  }
  installed_root="${layout_test_root}/usr/local/libexec/topomare-platform"
  installed_script="${installed_root}/scripts/ordinary-egress.sh"
  installed_renderer="${installed_root}/scripts/render-ordinary-egress-policy.mjs"
  installed_validator="${installed_root}/scripts/validate-ordinary-egress-firewall.mjs"
  installed_dns_reviewer="${installed_root}/scripts/review-ordinary-egress-dns.mjs"
  installed_template="${installed_root}/ordinary-egress-firewall.nft.in"
  installed_reference_unit="${installed_root}/systemd/topomare-ordinary-egress-firewall.service"
  installed_reference_docker_dropin="${installed_root}/systemd/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
  installed_unit="${layout_test_root}/etc/systemd/system/topomare-ordinary-egress-firewall.service"
  installed_docker_dropin="${layout_test_root}/etc/systemd/system/docker.service.d/30-topomare-ordinary-egress-firewall.conf"
fi

die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "required command is unavailable: $1"
}

require_root() {
  [[ "${EUID}" -eq 0 ]] || die "ordinary-egress administration requires the deployment root"
}

require_live_policy_env() {
  local canonical_env=/etc/topomare/platform-runtime.env
  [[ "${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}" != 1 ]] ||
    die "disposable controls cannot administer live ordinary-egress state"
  if [[ "${policy_env_file}" != "${canonical_env}" ]]; then
    require_command cmp
    [[ -f "${canonical_env}" && ! -L "${canonical_env}" ]] ||
      die "systemd ordinary-egress environment is unavailable: ${canonical_env}"
    cmp --silent -- "${policy_env_file}" "${canonical_env}" ||
      die "requested environment differs from the systemd ordinary-egress environment"
  fi
}

load_policy_config() {
  require_command stat
  [[ -f "${policy_env_file}" && ! -L "${policy_env_file}" ]] ||
    die "runtime environment must be a regular non-symlink: ${policy_env_file}"
  [[ "$(stat -c '%a' -- "${policy_env_file}")" == 600 ]] ||
    die "runtime environment must have mode 0600"
  if [[ "${TOPOMARE_RUNTIME_TEST_DISPOSABLE:-0}" != 1 ]]; then
    [[ "$(stat -c '%u:%g' -- "${policy_env_file}")" == 0:0 ]] ||
      die "runtime environment must be root-owned"
  fi

  local line key value line_number=0
  local issuer='' address_a='' address_b=''
  declare -A seen=()
  while IFS= read -r line || [[ -n "${line}" ]]; do
    ((line_number += 1))
    [[ -z "${line}" || "${line}" == \#* ]] && continue
    [[ "${line}" == *=* ]] || die "invalid environment line ${line_number}"
    key="${line%%=*}"
    value="${line#*=}"
    [[ "${key}" =~ ^[A-Z][A-Z0-9_]*$ ]] ||
      die "invalid environment key on line ${line_number}"
    case "${key}" in
      TOPOMARE_OIDC_ISSUER|TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A|TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B)
        [[ -z "${seen[${key}]:-}" ]] || die "duplicate environment key: ${key}"
        [[ ! "${value}" =~ [[:space:]] && "${value}" != *'$('* \
           && "${value}" != *\`* && "${value}" != *'${'* ]] ||
          die "ordinary-egress value is not a literal scalar: ${key}"
        seen["${key}"]=1
        case "${key}" in
          TOPOMARE_OIDC_ISSUER) issuer="${value}" ;;
          TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_A) address_a="${value}" ;;
          TOPOMARE_ORDINARY_EGRESS_OIDC_IPV4_B) address_b="${value}" ;;
        esac
        ;;
      TOPOMARE_ORDINARY_EGRESS_*)
        die "unknown ordinary-egress environment key: ${key}"
        ;;
    esac
  done <"${policy_env_file}"

  [[ "${issuer}" == 'https://auth.topomare.de/realms/topomare' ]] ||
    die "ordinary-egress policy requires the exact production OIDC issuer"
  [[ -n "${address_a}" && -n "${address_b}" ]] ||
    die "both reviewed OIDC IPv4 addresses are required"
  oidc_ipv4_a="${address_a}"
  oidc_ipv4_b="${address_b}"
  export oidc_ipv4_a oidc_ipv4_b
}

render_policy() {
  load_policy_config
  require_command node
  node "${tracked_renderer}" \
    --template "${tracked_template}" \
    --table "${firewall_table}" \
    --bridge "${bridge_name}" \
    --api-ip "${api_ipv4}" \
    --oidc-ip-a "${oidc_ipv4_a}" \
    --oidc-ip-b "${oidc_ipv4_b}"
}

validate_config() {
  render_policy >/dev/null
}

validate_firewall() {
  local rules_json
  load_policy_config
  require_command nft
  require_command node
  rules_json="$(nft --json list table "${firewall_family}" "${firewall_table}")" ||
    die "ordinary-egress firewall table is absent"
  printf '%s' "${rules_json}" | node "${tracked_validator}" \
    "${firewall_table}" "${bridge_name}" "${api_ipv4}" \
    "${oidc_ipv4_a}" "${oidc_ipv4_b}"
}

apply_firewall() {
  local rendered_policy status=0
  require_root
  require_command mktemp
  require_command nft
  rendered_policy="$(mktemp /tmp/topomare-ordinary-egress-policy.XXXXXX.nft)"
  render_policy >"${rendered_policy}" || status=$?
  if [[ "${status}" -eq 0 ]]; then
    nft --check --file "${rendered_policy}" || status=$?
  fi
  # Destroy and recreation are one nftables transaction. A refresh therefore
  # never creates an unguarded interval and stale destination addresses vanish.
  if [[ "${status}" -eq 0 ]]; then
    nft --file "${rendered_policy}" || status=$?
  fi
  if [[ "${status}" -eq 0 ]]; then
    validate_firewall >/dev/null || status=$?
  fi
  rm -f -- "${rendered_policy}"
  [[ "${status}" -eq 0 ]] || return "${status}"
}

validate_installed_files() {
  require_command cmp
  require_command stat
  local source_file installed_file expected_mode
  while read -r source_file installed_file expected_mode; do
    [[ -f "${installed_file}" && ! -L "${installed_file}" ]] ||
      die "installed ordinary-egress guard is unavailable: ${installed_file}"
    cmp --silent -- "${source_file}" "${installed_file}" ||
      die "installed ordinary-egress guard is stale: ${installed_file}"
    [[ "$(stat -c '%u:%g:%a' -- "${installed_file}")" == "0:0:${expected_mode}" \
       || -n "${layout_test_root}" ]] ||
      die "installed ordinary-egress guard ownership or mode drifted: ${installed_file}"
  done <<EOF
${BASH_SOURCE[0]} ${installed_script} 755
${tracked_renderer} ${installed_renderer} 755
${tracked_validator} ${installed_validator} 755
${tracked_dns_reviewer} ${installed_dns_reviewer} 755
${tracked_template} ${installed_template} 644
${tracked_unit} ${installed_unit} 644
${tracked_docker_dropin} ${installed_docker_dropin} 644
EOF
}

validate_systemd_ordering() {
  local docker_requires docker_after guard_fragment
  docker_requires="$(systemctl show --property Requires --value docker.service)"
  docker_after="$(systemctl show --property After --value docker.service)"
  guard_fragment="$(systemctl show --property FragmentPath --value \
    topomare-ordinary-egress-firewall.service)"
  [[ " ${docker_requires} " == *' topomare-ordinary-egress-firewall.service '* \
     && " ${docker_after} " == *' topomare-ordinary-egress-firewall.service '* ]] ||
    die "Docker has not loaded the required ordinary-egress guard ordering"
  [[ "${guard_fragment}" == "${installed_unit}" ]] ||
    die "effective ordinary-egress firewall unit drifted"
}

validate_network() {
  local network_json
  require_command docker
  require_command node
  network_json="$(docker network inspect "${network_name}")" ||
    die "external ordinary-egress network is absent"
  printf '%s' "${network_json}" | node --input-type=module --eval '
    const [expectedSubnet, expectedGateway] = process.argv.slice(1);
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const networks = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    const network = networks[0];
    const expectedOptions = {
      "com.docker.network.bridge.enable_icc": "false",
      "com.docker.network.bridge.enable_ip_masquerade": "true",
      "com.docker.network.bridge.host_binding_ipv4": "127.0.0.1",
      "com.docker.network.bridge.name": "topomare-eg0",
    };
    const fail = (message) => {
      process.stderr.write(`error: ordinary-egress network drifted: ${message}\n`);
      process.exit(1);
    };
    if (networks.length !== 1 || network.Name !== "topomare-ordinary-egress"
      || network.Driver !== "bridge" || network.Scope !== "local"
      || network.Internal !== false || network.EnableIPv6 !== false
      || network.Attachable !== false || network.Ingress !== false) fail("network boundary");
    if (JSON.stringify(Object.fromEntries(Object.entries(network.Options).sort()))
      !== JSON.stringify(Object.fromEntries(Object.entries(expectedOptions).sort()))) fail("driver options");
    if (network.Labels?.["de.topomare.boundary"] !== "ordinary-egress-v1") fail("ownership label");
    const configs = network.IPAM?.Config;
    if (!Array.isArray(configs) || configs.length !== 1
      || configs[0].Subnet !== expectedSubnet || configs[0].Gateway !== expectedGateway
      || Object.keys(configs[0]).some((key) => !["Subnet", "Gateway"].includes(key))) {
      fail("IPv4 allocation contract");
    }
  ' "${network_subnet}" "${network_gateway}"
  [[ -d "/sys/class/net/${bridge_name}" ]] ||
    die "ordinary-egress bridge interface is absent"
}

validate_installation() {
  require_root
  require_command systemctl
  validate_config
  validate_installed_files
  systemctl is-enabled --quiet topomare-ordinary-egress-firewall.service ||
    die "ordinary-egress firewall service is not enabled"
  systemctl is-active --quiet topomare-ordinary-egress-firewall.service ||
    die "ordinary-egress firewall service is not active"
  validate_systemd_ordering
  validate_firewall >/dev/null
  validate_network
}

prepare_network() {
  require_root
  require_command docker
  require_command systemctl
  validate_config
  validate_installed_files
  systemctl is-enabled --quiet topomare-ordinary-egress-firewall.service ||
    die "ordinary-egress firewall service is not enabled"
  systemctl is-active --quiet topomare-ordinary-egress-firewall.service ||
    die "ordinary-egress firewall service is not active"
  validate_systemd_ordering
  export TOPOMARE_PLATFORM_ENV_FILE="${policy_env_file}"
  "${installed_script}" apply
  if ! docker network inspect "${network_name}" >/dev/null 2>&1; then
    docker network create \
      --driver bridge \
      --subnet "${network_subnet}" \
      --gateway "${network_gateway}" \
      --label "de.topomare.boundary=${network_label}" \
      --opt "com.docker.network.bridge.name=${bridge_name}" \
      --opt com.docker.network.bridge.enable_ip_masquerade=true \
      --opt com.docker.network.bridge.enable_icc=false \
      --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 \
      "${network_name}" >/dev/null
  fi
  validate_firewall >/dev/null
  validate_network
  printf 'ordinary-egress network and fail-closed destination guard prepared\n'
}

install_guard() {
  require_root
  require_command install
  require_command systemctl
  validate_config
  for path in "${tracked_renderer}" "${tracked_validator}" "${tracked_dns_reviewer}" \
    "${tracked_template}" \
    "${tracked_unit}" "${tracked_docker_dropin}"; do
    [[ -f "${path}" && ! -L "${path}" ]] ||
      die "tracked installation input is invalid: ${path}"
  done
  install -d -o root -g root -m 0755 "${installed_root}/scripts"
  install -o root -g root -m 0755 -- "${BASH_SOURCE[0]}" "${installed_script}"
  install -o root -g root -m 0755 -- "${tracked_renderer}" "${installed_renderer}"
  install -o root -g root -m 0755 -- "${tracked_validator}" "${installed_validator}"
  install -o root -g root -m 0755 -- "${tracked_dns_reviewer}" "${installed_dns_reviewer}"
  install -o root -g root -m 0644 -- "${tracked_template}" "${installed_template}"
  install -D -o root -g root -m 0644 -- "${tracked_unit}" "${installed_reference_unit}"
  install -D -o root -g root -m 0644 -- \
    "${tracked_docker_dropin}" "${installed_reference_docker_dropin}"
  install -o root -g root -m 0644 -- "${tracked_unit}" "${installed_unit}"
  install -D -o root -g root -m 0644 -- "${tracked_docker_dropin}" "${installed_docker_dropin}"
  systemctl daemon-reload
  systemctl enable topomare-ordinary-egress-firewall.service >/dev/null
  # Do not restart the guard: after Docker loads the Requires= drop-in, a
  # guard restart could propagate a stop to an already-running daemon.
  systemctl start topomare-ordinary-egress-firewall.service
  apply_firewall
  prepare_network
  printf 'persistent ordinary-egress guard installed; Docker was not restarted\n'
}

case "${1:-}" in
  apply)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot apply firewall state"
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh apply"
    require_live_policy_env
    apply_firewall
    ;;
  install)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot install host state"
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh install"
    require_live_policy_env
    install_guard
    ;;
  prepare)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot prepare Docker state"
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh prepare"
    require_live_policy_env
    prepare_network
    ;;
  validate)
    [[ -z "${layout_test_root}" ]] || die "disposable layout controls cannot validate live host state"
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh validate"
    require_live_policy_env
    validate_installation
    printf 'ordinary-egress network and fail-closed destination guard validated\n'
    ;;
  validate-config)
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh validate-config"
    validate_config
    printf 'ordinary-egress literal destination configuration validated\n'
    ;;
  review-dns)
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh review-dns"
    require_live_policy_env
    load_policy_config
    require_command node
    node "${tracked_dns_reviewer}" "${oidc_ipv4_a}" "${oidc_ipv4_b}"
    ;;
  render)
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh render"
    render_policy
    ;;
  validate-files)
    [[ "$#" -eq 1 ]] || die "usage: ordinary-egress.sh validate-files"
    [[ -n "${layout_test_root}" ]] ||
      die "validate-files is available only to the disposable layout test"
    validate_installed_files
    printf 'installed ordinary-egress file layout validated\n'
    ;;
  *)
    die "usage: ordinary-egress.sh {apply|install|prepare|validate|validate-config|review-dns|render}"
    ;;
esac
