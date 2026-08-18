#!/usr/bin/env bash

DRAWPILE_TARGET_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
DRAWPILE_ENV_FILE="${DRAWPILE_ENV_FILE:-${DRAWPILE_TARGET_DIR}/.env}"

readonly DRAWPILE_TARGET_DIR DRAWPILE_ENV_FILE
readonly DRAWPILE_TARGET_VERSION_EXPECTED='1.0.0'
readonly DRAWPILE_RELEASE_EXPECTED='2.3.0'
readonly DRAWPILE_PROTOCOL_EXPECTED='25.1'
readonly DRAWPILE_IMAGE_EXPECTED='drawpile/drawpile-srv@sha256:ee3311b70571c7777a6c8c9b4789397babb4f45f46ba0bcf1441edc2c959aa4e'
readonly DRAWPILE_RUNTIME_UID_EXPECTED='1000'
readonly DRAWPILE_RUNTIME_GID_EXPECTED='1000'
readonly DRAWPILE_NATIVE_PORT_EXPECTED='27750'

drawpile_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

drawpile_require_command() {
  command -v "$1" >/dev/null 2>&1 || drawpile_die "required command not found: $1"
}

drawpile_require_var() {
  local variable_name="$1"
  [[ -n "${!variable_name:-}" ]] || \
    drawpile_die "${variable_name} must be set in ${DRAWPILE_ENV_FILE}"
}

drawpile_load_env() {
  [[ -f "${DRAWPILE_ENV_FILE}" && ! -L "${DRAWPILE_ENV_FILE}" ]] || \
    drawpile_die "${DRAWPILE_ENV_FILE} must be a regular, non-symlink environment file"

  set -a
  # shellcheck disable=SC1090
  source "${DRAWPILE_ENV_FILE}"
  set +a

  # Docker Compose reads the same file explicitly. The administrator password
  # remains available to this shell but is not inherited by curl, jq, node or
  # unrelated subprocesses.
  if [[ -v DRAWPILE_ADMIN_PASSWORD ]]; then
    export -n DRAWPILE_ADMIN_PASSWORD
  fi
}

drawpile_require_node22() {
  local major
  drawpile_require_command node
  major="$(node -p 'Number(process.versions.node.split(".")[0])')"
  [[ "${major}" =~ ^[0-9]+$ ]] && (( major >= 22 )) || \
    drawpile_die 'Node.js 22 or newer is required for URL validation'
}

drawpile_validate_https_value() {
  local variable_name="$1"
  local kind="$2"
  local value="${!variable_name:-}"

  node -e '
    const [name, kind, value] = process.argv.slice(1);
    let url;
    try {
      url = new URL(value);
    } catch {
      process.stderr.write(`${name} must be an absolute URL\n`);
      process.exit(1);
    }
    const canonical = kind === "origin" ? url.origin : url.href;
    const valid = url.protocol === "https:" &&
      url.username === "" && url.password === "" &&
      url.search === "" && url.hash === "" &&
      url.hostname !== "" && value === canonical &&
      (kind !== "origin" || url.pathname === "/");
    if (!valid) {
      process.stderr.write(`${name} must be one canonical HTTPS ${kind} without credentials, query, or fragment\n`);
      process.exit(1);
    }
  ' "${variable_name}" "${kind}" "${value}" || \
    drawpile_die "invalid ${variable_name}"
}

drawpile_url_origin() {
  node -e 'process.stdout.write(new URL(process.argv[1]).origin)' "$1"
}

drawpile_url_hostname() {
  node -e 'process.stdout.write(new URL(process.argv[1]).hostname)' "$1"
}

drawpile_validate_domain() {
  [[ "${DRAWPILE_DOMAIN}" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]] || \
    drawpile_die 'DRAWPILE_DOMAIN must be a lowercase fully-qualified hostname without scheme, port, or path'
}

drawpile_validate_group() {
  [[ "${DRAWPILE_EXTAUTH_GROUP}" =~ ^[a-z][a-z0-9_-]{0,31}$ ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_GROUP must match ^[a-z][a-z0-9_-]{0,31}$'
}

drawpile_validate_public_key() {
  local decoded_length
  [[ "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" =~ ^[A-Za-z0-9+/]{43}=$ ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_PUBLIC_KEY must be canonical padded standard Base64'
  decoded_length="$(printf '%s' "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" | base64 --decode 2>/dev/null | wc -c)" || \
    drawpile_die 'DRAWPILE_EXTAUTH_PUBLIC_KEY is not valid Base64'
  [[ "${decoded_length//[[:space:]]/}" == '32' ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_PUBLIC_KEY must decode to exactly 32 bytes'
  [[ "$(printf '%s' "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" | base64 --decode | base64 | tr -d '\n')" == \
      "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_PUBLIC_KEY is not canonical Base64'
}

drawpile_public_key_sha256() {
  printf '%s' "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" | base64 --decode 2>/dev/null | \
    sha256sum | awk '{print $1}'
}

drawpile_extauth_contract_url() {
  printf '%s/contract' "${DRAWPILE_EXTAUTH_API_URL}"
}

drawpile_validate_integer() {
  local variable_name="$1"
  local minimum="$2"
  local maximum="$3"
  local value="${!variable_name:-}"
  [[ "${value}" =~ ^(0|[1-9][0-9]*)$ ]] || \
    drawpile_die "${variable_name} must be a base-10 integer"
  (( value >= minimum && value <= maximum )) || \
    drawpile_die "${variable_name} must be between ${minimum} and ${maximum}"
}

drawpile_validate_state_path() {
  [[ "${DRAWPILE_STATE_DIR}" == /* && "${DRAWPILE_STATE_DIR}" != '/' ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must be an absolute path below the filesystem root'
  [[ "${DRAWPILE_STATE_DIR}" != *$'\n'* && "${DRAWPILE_STATE_DIR}" != *$'\r'* && \
     "${DRAWPILE_STATE_DIR}" != *'/../'* && "${DRAWPILE_STATE_DIR}" != */.. && \
     "${DRAWPILE_STATE_DIR}" != *'/./'* && "${DRAWPILE_STATE_DIR}" != */. ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must be normalized and contain no control characters or dot segments'
  [[ "${DRAWPILE_STATE_DIR}" =~ ^/(var/lib|srv|tmp)/[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/drawpile$ ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must be a narrowly scoped directory ending in /drawpile below /var/lib, /srv, or an isolated /tmp test root'
  if [[ "${DRAWPILE_STATE_DIR}" == /tmp/* ]]; then
    [[ "${COMPOSE_PROJECT_NAME:-}" == 'topomare-drawpile-test' && \
       "${DRAWPILE_STATE_DIR}" =~ ^/tmp/topomare-drawpile-test\.[A-Za-z0-9]{8}/state/drawpile$ ]] || \
      drawpile_die 'a /tmp state path is permitted only for the isolated policy-test environment'
  fi

  local repository_root
  repository_root="$(cd -- "${DRAWPILE_TARGET_DIR}/../.." && pwd)"
  [[ "${DRAWPILE_STATE_DIR}" != "${repository_root}" && \
     "${DRAWPILE_STATE_DIR}" != "${repository_root}/"* && \
     "${repository_root}" != "${DRAWPILE_STATE_DIR}/"* ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must not equal, contain, or be an ancestor of the repository'
}

drawpile_assert_non_placeholder_url() {
  local variable_name="$1"
  local hostname
  hostname="$(drawpile_url_hostname "${!variable_name}")"
  case "${hostname}" in
    *.invalid|*.example|*.test|example.invalid|example.com|example.net|example.org)
      drawpile_die "${variable_name} still uses a reserved example hostname"
      ;;
  esac
}

drawpile_validate_environment() {
  local variable_name
  local env_mode
  local auth_origin
  local client_origin
  local manifest_origin

  drawpile_require_command base64
  drawpile_require_command jq
  drawpile_require_command realpath
  drawpile_require_command sha256sum
  drawpile_require_command stat
  drawpile_require_node22

  for variable_name in \
    COMPOSE_PROJECT_NAME DRAWPILE_IMAGE DRAWPILE_RELEASE \
    DRAWPILE_PROTOCOL_VERSION DRAWPILE_DOMAIN DRAWPILE_ANNOUNCE_PORT \
    DRAWPILE_PUBLIC_WS_URL DRAWPILE_WEB_ORIGIN DRAWPILE_WEB_CLIENT_URL \
    DRAWPILE_WEB_CLIENT_MANIFEST_URL DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 \
    DRAWPILE_EXTAUTH_PAGE_URL DRAWPILE_EXTAUTH_API_URL \
    DRAWPILE_EXTAUTH_GROUP DRAWPILE_EXTAUTH_KEY_ID \
    DRAWPILE_EXTAUTH_PUBLIC_KEY \
    DRAWPILE_ADMIN_USER DRAWPILE_ADMIN_PASSWORD DRAWPILE_STATE_DIR \
    DRAWPILE_RUNTIME_UID DRAWPILE_RUNTIME_GID \
    DRAWPILE_INTERNAL_SUBNET DRAWPILE_INTERNAL_GATEWAY \
    DRAWPILE_INTERNAL_IPV4 DRAWPILE_INTERNAL_BRIDGE_NAME \
    DRAWPILE_WEBSOCKET_LISTEN_PORT DRAWPILE_ADMIN_LISTEN_PORT \
    DRAWPILE_NATIVE_LISTEN_PORT \
    DRAWPILE_SERVER_TITLE DRAWPILE_WELCOME_MESSAGE DRAWPILE_RULE_TEXT \
    DRAWPILE_SESSION_COUNT_LIMIT DRAWPILE_SESSION_USER_LIMIT \
    DRAWPILE_SESSION_SIZE_LIMIT DRAWPILE_IDLE_TIME_LIMIT \
    DRAWPILE_LOG_PURGE_DAYS; do
    drawpile_require_var "${variable_name}"
  done

  [[ "$(<"${DRAWPILE_TARGET_DIR}/VERSION")" == "${DRAWPILE_TARGET_VERSION_EXPECTED}" ]] || \
    drawpile_die 'deployment target VERSION does not match the validator'
  [[ "${DRAWPILE_IMAGE}" == "${DRAWPILE_IMAGE_EXPECTED}" ]] || \
    drawpile_die "DRAWPILE_IMAGE must remain pinned to the verified ${DRAWPILE_RELEASE_EXPECTED} digest"
  [[ "${DRAWPILE_RELEASE}" == "${DRAWPILE_RELEASE_EXPECTED}" ]] || \
    drawpile_die "DRAWPILE_RELEASE must remain ${DRAWPILE_RELEASE_EXPECTED}"
  [[ "${DRAWPILE_PROTOCOL_VERSION}" == "${DRAWPILE_PROTOCOL_EXPECTED}" ]] || \
    drawpile_die "DRAWPILE_PROTOCOL_VERSION must remain ${DRAWPILE_PROTOCOL_EXPECTED}"

  drawpile_validate_domain
  drawpile_validate_https_value DRAWPILE_WEB_ORIGIN origin
  drawpile_validate_https_value DRAWPILE_WEB_CLIENT_URL url
  drawpile_validate_https_value DRAWPILE_WEB_CLIENT_MANIFEST_URL url
  drawpile_validate_https_value DRAWPILE_EXTAUTH_PAGE_URL url
  drawpile_validate_https_value DRAWPILE_EXTAUTH_API_URL url

  [[ "${DRAWPILE_WEB_ORIGIN}" == "https://${DRAWPILE_DOMAIN}" ]] || \
    drawpile_die 'DRAWPILE_WEB_ORIGIN must be the exact HTTPS origin for DRAWPILE_DOMAIN'
  client_origin="$(drawpile_url_origin "${DRAWPILE_WEB_CLIENT_URL}")"
  manifest_origin="$(drawpile_url_origin "${DRAWPILE_WEB_CLIENT_MANIFEST_URL}")"
  [[ "${client_origin}" == "${DRAWPILE_WEB_ORIGIN}" && \
     "${manifest_origin}" == "${DRAWPILE_WEB_ORIGIN}" ]] || \
    drawpile_die 'the self-host client URL and manifest URL must use DRAWPILE_WEB_ORIGIN exactly'
  auth_origin="$(drawpile_url_origin "${DRAWPILE_EXTAUTH_PAGE_URL}")"
  [[ "${auth_origin}" == "${DRAWPILE_WEB_ORIGIN}" ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_PAGE_URL must use the exact self-host Rockdev origin'
  [[ "${DRAWPILE_EXTAUTH_PAGE_URL}" == "${DRAWPILE_WEB_ORIGIN}/drawpile-auth/" ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_PAGE_URL must use the exact /drawpile-auth/ handoff route'
  [[ "$(drawpile_url_origin "${DRAWPILE_EXTAUTH_API_URL}")" == "${DRAWPILE_WEB_ORIGIN}" && \
     "${DRAWPILE_EXTAUTH_API_URL}" == "${DRAWPILE_WEB_ORIGIN}/api/v1/drawpile/auth" ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_API_URL must use the exact same-origin /api/v1/drawpile/auth route'
  [[ "${DRAWPILE_PUBLIC_WS_URL}" == "wss://${DRAWPILE_DOMAIN}/drawpile-web/ws" ]] || \
    drawpile_die 'DRAWPILE_PUBLIC_WS_URL must be the exact public Drawpile WebSocket path for DRAWPILE_DOMAIN'

  drawpile_validate_group
  [[ "${DRAWPILE_EXTAUTH_KEY_ID}" =~ ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$ ]] || \
    drawpile_die 'DRAWPILE_EXTAUTH_KEY_ID has an invalid form'
  drawpile_validate_public_key
  [[ "${DRAWPILE_WEB_CLIENT_MANIFEST_SHA256}" =~ ^[0-9a-f]{64}$ ]] || \
    drawpile_die 'DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 must be 64 lowercase hexadecimal characters'
  [[ "${DRAWPILE_ADMIN_USER}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$ && \
     "${DRAWPILE_ADMIN_USER}" != *:* ]] || \
    drawpile_die 'DRAWPILE_ADMIN_USER has an invalid form'
  [[ "${DRAWPILE_ADMIN_PASSWORD}" =~ ^[0-9a-f]{64}$ ]] || \
    drawpile_die 'DRAWPILE_ADMIN_PASSWORD must be the 64-character lowercase hex output of openssl rand -hex 32'

  drawpile_validate_integer DRAWPILE_ANNOUNCE_PORT 1 65535
  drawpile_validate_integer DRAWPILE_WEBSOCKET_LISTEN_PORT 1 65535
  drawpile_validate_integer DRAWPILE_ADMIN_LISTEN_PORT 1 65535
  drawpile_validate_integer DRAWPILE_NATIVE_LISTEN_PORT 1 65535
  [[ "${DRAWPILE_ANNOUNCE_PORT}" == '443' ]] || \
    drawpile_die 'DRAWPILE_ANNOUNCE_PORT must be 443 because the canonical public URLs have no explicit port'
  [[ "${DRAWPILE_NATIVE_LISTEN_PORT}" == "${DRAWPILE_NATIVE_PORT_EXPECTED}" ]] || \
    drawpile_die "DRAWPILE_NATIVE_LISTEN_PORT must remain ${DRAWPILE_NATIVE_PORT_EXPECTED}"
  [[ "${DRAWPILE_WEBSOCKET_LISTEN_PORT}" != "${DRAWPILE_ADMIN_LISTEN_PORT}" && \
     "${DRAWPILE_WEBSOCKET_LISTEN_PORT}" != "${DRAWPILE_NATIVE_LISTEN_PORT}" && \
     "${DRAWPILE_ADMIN_LISTEN_PORT}" != "${DRAWPILE_NATIVE_LISTEN_PORT}" ]] || \
    drawpile_die 'Drawpile native, WebSocket, and administration ports must all differ'
  [[ "${DRAWPILE_RUNTIME_UID}" == "${DRAWPILE_RUNTIME_UID_EXPECTED}" && \
     "${DRAWPILE_RUNTIME_GID}" == "${DRAWPILE_RUNTIME_GID_EXPECTED}" ]] || \
    drawpile_die 'the pinned Drawpile image must run as numeric uid:gid 1000:1000'
  drawpile_validate_integer DRAWPILE_SESSION_COUNT_LIMIT 1 1024
  drawpile_validate_integer DRAWPILE_SESSION_USER_LIMIT 1 254
  drawpile_validate_integer DRAWPILE_LOG_PURGE_DAYS 1 3650
  [[ "${DRAWPILE_SESSION_SIZE_LIMIT}" =~ ^[1-9][0-9]*(kb|mb|gb)$ ]] || \
    drawpile_die 'DRAWPILE_SESSION_SIZE_LIMIT must be a positive kb, mb, or gb value'
  [[ "${DRAWPILE_IDLE_TIME_LIMIT}" == '0' ]] || \
    drawpile_die 'DRAWPILE_IDLE_TIME_LIMIT must remain zero for canonical sessions'
  [[ "${COMPOSE_PROJECT_NAME}" =~ ^[a-z0-9][a-z0-9_-]{0,62}$ ]] || \
    drawpile_die 'COMPOSE_PROJECT_NAME has an invalid form'
  [[ "${DRAWPILE_INTERNAL_BRIDGE_NAME}" =~ ^[a-zA-Z0-9_.-]{1,15}$ ]] || \
    drawpile_die 'DRAWPILE_INTERNAL_BRIDGE_NAME must be a valid Linux interface name'

  node -e '
    const {isIP} = require("node:net");
    const [subnet, gateway, address] = process.argv.slice(1);
    const [network, mask] = subnet.split("/");
    if (mask !== "24" || isIP(network) !== 4 || isIP(gateway) !== 4 ||
        isIP(address) !== 4) process.exit(1);
    const networkParts = network.split(".").map(Number);
    const gatewayParts = gateway.split(".").map(Number);
    const addressParts = address.split(".").map(Number);
    const samePrefix = [0, 1, 2].every((i) =>
      networkParts[i] === gatewayParts[i] && networkParts[i] === addressParts[i]);
    if (!samePrefix || networkParts[3] !== 0 ||
        gatewayParts[3] < 1 || gatewayParts[3] > 254 ||
        addressParts[3] < 1 || addressParts[3] > 254 || gateway === address) process.exit(1);
  ' "${DRAWPILE_INTERNAL_SUBNET}" "${DRAWPILE_INTERNAL_GATEWAY}" \
    "${DRAWPILE_INTERNAL_IPV4}" || \
    drawpile_die 'the private bridge must use one /24 with distinct IPv4 gateway and service addresses'

  drawpile_validate_state_path
  env_mode="$(stat -c '%a' "${DRAWPILE_ENV_FILE}")"
  [[ "${env_mode}" == '600' ]] || drawpile_die "${DRAWPILE_ENV_FILE} must have mode 0600"
}

drawpile_security_policy_json() {
  jq -n \
    --arg key "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" \
    --arg group "${DRAWPILE_EXTAUTH_GROUP}" \
    --arg protocol "${DRAWPILE_PROTOCOL_VERSION}" \
    '{
      extauth: true,
      extauthkey: $key,
      extauthgroup: $group,
      extauthfallback: false,
      extauthmod: false,
      extauthhost: false,
      extauthbanexempt: false,
      extauthghosts: false,
      extauthweb: true,
      extauthwebsession: false,
      extauthwebhost: false,
      extauthpersist: false,
      extAuthAvatars: false,
      allowGuests: false,
      allowGuestHosts: false,
      allowGuestWeb: false,
      allowGuestWebSession: false,
      allowGuestWebHosts: false,
      customAvatars: false,
      enableGhosts: false,
      invites: false,
      forceNsfm: false,
      minimumProtocolVersion: $protocol
    }'
}

drawpile_server_settings_json() {
  local security_policy
  security_policy="$(drawpile_security_policy_json)"
  jq -n \
    --argjson security "${security_policy}" \
    --arg server_title "${DRAWPILE_SERVER_TITLE}" \
    --arg welcome_message "${DRAWPILE_WELCOME_MESSAGE}" \
    --arg rule_text "${DRAWPILE_RULE_TEXT}" \
    --arg session_size "${DRAWPILE_SESSION_SIZE_LIMIT}" \
    --arg idle_limit "${DRAWPILE_IDLE_TIME_LIMIT}" \
    --argjson session_count "${DRAWPILE_SESSION_COUNT_LIMIT}" \
    --argjson user_count "${DRAWPILE_SESSION_USER_LIMIT}" \
    --argjson purge_days "${DRAWPILE_LOG_PURGE_DAYS}" \
    '$security + {
      serverTitle: $server_title,
      welcomeMessage: $welcome_message,
      ruleText: $rule_text,
      sessionSizeLimit: $session_size,
      autoResetThreshold: "0",
      minimumAutoResetThreshold: "0",
      sessionCountLimit: $session_count,
      sessionUserLimit: $user_count,
      persistence: true,
      archive: true,
      idleTimeLimit: $idle_limit,
      allowIdleOverride: false,
      emptySessionLingerTime: "10m",
      mandatoryLookup: true,
      passwordDependentWebSession: false,
      preferWebSockets: true,
      requireMatchingHost: true,
      unlistedHostPolicy: "",
      logpurgedays: $purge_days
    }'
}

drawpile_parse_scaled_integer() {
  local kind="$1"
  local value="$2"
  node -e '
    const [kind, value] = process.argv.slice(1);
    if (kind === "time" && value === "0") {
      process.stdout.write("0");
      process.exit(0);
    }
    const match = /^(\d+)(kb|mb|gb|m|h|d)$/.exec(value);
    if (!match) process.exit(1);
    const amount = Number(match[1]);
    const factors = kind === "size"
      ? {kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3}
      : {m: 60, h: 3600, d: 86400};
    const factor = factors[match[2]];
    const result = amount * factor;
    if (!Number.isSafeInteger(result) || result < 1) process.exit(1);
    process.stdout.write(String(result));
  ' "${kind}" "${value}" || drawpile_die "could not normalize Drawpile ${kind} value"
}

drawpile_expected_runtime_settings_json() {
  local security_policy
  local session_size_bytes
  local idle_time_seconds
  security_policy="$(drawpile_security_policy_json)"
  session_size_bytes="$(drawpile_parse_scaled_integer size "${DRAWPILE_SESSION_SIZE_LIMIT}")"
  idle_time_seconds="$(drawpile_parse_scaled_integer time "${DRAWPILE_IDLE_TIME_LIMIT}")"
  jq -n \
    --argjson security "${security_policy}" \
    --arg server_title "${DRAWPILE_SERVER_TITLE}" \
    --arg welcome_message "${DRAWPILE_WELCOME_MESSAGE}" \
    --arg rule_text "${DRAWPILE_RULE_TEXT}" \
    --argjson session_size "${session_size_bytes}" \
    --argjson idle_limit "${idle_time_seconds}" \
    --argjson session_count "${DRAWPILE_SESSION_COUNT_LIMIT}" \
    --argjson user_count "${DRAWPILE_SESSION_USER_LIMIT}" \
    --argjson purge_days "${DRAWPILE_LOG_PURGE_DAYS}" \
    '$security + {
      serverTitle: $server_title,
      welcomeMessage: $welcome_message,
      ruleText: $rule_text,
      sessionSizeLimit: $session_size,
      autoResetThreshold: 0,
      minimumAutoResetThreshold: 0,
      sessionCountLimit: $session_count,
      sessionUserLimit: $user_count,
      persistence: true,
      archive: true,
      idleTimeLimit: $idle_limit,
      allowIdleOverride: false,
      emptySessionLingerTime: 600,
      mandatoryLookup: true,
      passwordDependentWebSession: false,
      preferWebSockets: true,
      requireMatchingHost: true,
      unlistedHostPolicy: "",
      logpurgedays: $purge_days
    }'
}

drawpile_expected_client_manifest_json() {
  local message_origin
  local public_key_sha256
  message_origin="$(drawpile_url_origin "${DRAWPILE_EXTAUTH_PAGE_URL}")"
  public_key_sha256="$(drawpile_public_key_sha256)"
  jq -n \
    --arg release "${DRAWPILE_RELEASE}" \
    --arg protocol "${DRAWPILE_PROTOCOL_VERSION}" \
    --arg origin "${DRAWPILE_WEB_ORIGIN}" \
    --arg client_url "${DRAWPILE_WEB_CLIENT_URL}" \
    --arg websocket_url "${DRAWPILE_PUBLIC_WS_URL}" \
    --arg auth_page_url "${DRAWPILE_EXTAUTH_PAGE_URL}" \
    --arg auth_api_url "${DRAWPILE_EXTAUTH_API_URL}" \
    --arg auth_group "${DRAWPILE_EXTAUTH_GROUP}" \
    --arg key_id "${DRAWPILE_EXTAUTH_KEY_ID}" \
    --arg public_key "${DRAWPILE_EXTAUTH_PUBLIC_KEY}" \
    --arg public_key_sha256 "${public_key_sha256}" \
    --arg message_origin "${message_origin}" \
    '{
      schemaVersion: 1,
      application: "topomare-drawpile-web",
      drawpileVersion: $release,
      protocolVersion: $protocol,
      origin: $origin,
      clientUrl: $client_url,
      websocketUrl: $websocket_url,
      artifactsComplete: true,
      connectionPolicy: {
        queryParameters: ["session"],
        queryCardinality: "exactly-one",
        sessionPattern: "^[0-7][0-9a-hjkmnp-tv-z]{25}$",
        duplicateQueryParameters: false,
        fragmentAllowed: false,
        standaloneAllowed: false,
        websocketOrigin: "same-origin",
        websocketPath: "/drawpile-web/ws",
        websocketSessionParameter: "session",
        websocketOverridesAllowed: false
      },
      contentSecurityPolicy: {
        connectSrc: ["'self'"]
      },
      externalAuth: {
        pageUrl: $auth_page_url,
        apiUrl: $auth_api_url,
        group: $auth_group,
        keyId: $key_id,
        publicKey: $public_key,
        publicKeySha256: $public_key_sha256,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"],
        credentialMode: "same-origin-session",
        csrfProtected: true,
        passwordField: false,
        avatarField: false,
        messageOrigin: $message_origin,
        messageSourceBound: true,
        wildcardPostMessage: false,
        internalLogin: false,
        guestLogin: false
      }
    }'
}

drawpile_expected_signer_contract_json() {
  local public_key_sha256
  public_key_sha256="$(drawpile_public_key_sha256)"
  jq -n \
    --arg origin "${DRAWPILE_WEB_ORIGIN}" \
    --arg group "${DRAWPILE_EXTAUTH_GROUP}" \
    --arg key_id "${DRAWPILE_EXTAUTH_KEY_ID}" \
    --arg public_key_sha256 "${public_key_sha256}" '
      {
        schemaVersion: 1,
        service: "topomare-drawpile-extauth",
        route: "/v1/drawpile/auth",
        origin: $origin,
        group: $group,
        keyId: $key_id,
        publicKeySha256: $public_key_sha256,
        credentialMode: "same-origin-session",
        csrfProtected: true,
        tokenVersion: 1,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"]
      }'
}

drawpile_compose() {
  docker compose \
    --project-directory "${DRAWPILE_TARGET_DIR}" \
    --env-file "${DRAWPILE_ENV_FILE}" \
    "$@"
}

drawpile_validate_compose_model() {
  local compose_json="$1"
  jq -e \
    --arg image "${DRAWPILE_IMAGE}" \
    --arg state_dir "${DRAWPILE_STATE_DIR}" \
    --arg domain "${DRAWPILE_DOMAIN}" \
    --arg native_port "${DRAWPILE_NATIVE_LISTEN_PORT}" \
    --arg announce_port "${DRAWPILE_ANNOUNCE_PORT}" \
    --arg websocket_port "${DRAWPILE_WEBSOCKET_LISTEN_PORT}" \
    --arg admin_port "${DRAWPILE_ADMIN_LISTEN_PORT}" \
    --arg extauth_url "${DRAWPILE_EXTAUTH_PAGE_URL}" \
    --arg network 'drawpile-internal' \
    --arg bridge "${DRAWPILE_INTERNAL_BRIDGE_NAME}" \
    --arg subnet "${DRAWPILE_INTERNAL_SUBNET}" \
    --arg gateway "${DRAWPILE_INTERNAL_GATEWAY}" \
    --arg address "${DRAWPILE_INTERNAL_IPV4}" \
    --arg runtime_user "${DRAWPILE_RUNTIME_UID}:${DRAWPILE_RUNTIME_GID}" '
      def after($args; $flag):
        ($args | index($flag)) as $index |
        if $index == null then null else $args[$index + 1] end;
      (.services | keys) == ["drawpile-srv"] and
      (.services["drawpile-srv"] as $service |
        $service.image == $image and
        $service.user == $runtime_user and
        (($service.ports // []) | length) == 0 and
        (($service.expose // []) | length) == 0 and
        ($service.cap_drop // []) == ["ALL"] and
        (($service.security_opt // []) | index("no-new-privileges:true")) != null and
        ($service.command as $args |
          after($args; "--sessions") == "/home/drawpile/sessions" and
          after($args; "--database") == "/home/drawpile/config.db" and
          after($args; "--local-host") == $domain and
          after($args; "--listen") == "127.0.0.1" and
          after($args; "--port") == $native_port and
          after($args; "--announce-port") == $announce_port and
          after($args; "--websocket-port") == $websocket_port and
          after($args; "--websocket-listen") == "0.0.0.0" and
          after($args; "--web-admin-port") == $admin_port and
          after($args; "--web-admin-access") == "all" and
          after($args; "--extauth") == $extauth_url and
          ($args | index("--templates")) == null and
          ($args | index("--ssl-cert")) == null and
          ($args | index("--ssl-key")) == null) and
        (($service.volumes // []) | length) == 1 and
        $service.volumes[0].type == "bind" and
        $service.volumes[0].source == $state_dir and
        $service.volumes[0].target == "/home/drawpile" and
        ($service.networks | keys) == [$network] and
        $service.networks[$network].ipv4_address == $address) and
      (.networks[$network].driver == "bridge") and
      (.networks[$network].internal == true) and
      (.networks[$network].enable_ipv6 != true) and
      (.networks[$network].driver_opts["com.docker.network.bridge.name"] == $bridge) and
      ((.networks[$network].ipam.config // []) | length == 1) and
      (.networks[$network].ipam.config[0].subnet == $subnet) and
      (.networks[$network].ipam.config[0].gateway == $gateway)
    ' <<<"${compose_json}" >/dev/null || \
    drawpile_die 'rendered Compose model violates the pinned image, no-port, external-auth, state, or private-network contract'
}

drawpile_assert_security_policy() {
  local actual_json="$1"
  local expected_json
  expected_json="$(drawpile_security_policy_json)"
  jq -e --argjson expected "${expected_json}" '
    . as $actual |
    all($expected | to_entries[]; $actual[.key] == .value)
  ' <<<"${actual_json}" >/dev/null || \
    drawpile_die 'Drawpile runtime security policy differs from the external-auth-only target'
}

drawpile_assert_runtime_policy() {
  local actual_json="$1"
  local expected_json
  expected_json="$(drawpile_expected_runtime_settings_json)"
  jq -e --argjson expected "${expected_json}" '
    . as $actual |
    all($expected | to_entries[]; $actual[.key] == .value)
  ' <<<"${actual_json}" >/dev/null || \
    drawpile_die 'one or more managed Drawpile 2.3.0 server settings differ from target 1.0.0'
}

drawpile_assert_no_connected_users() {
  local actual_json="$1"
  jq -e 'type == "array" and length == 0' <<<"${actual_json}" >/dev/null || \
    drawpile_die 'Drawpile connected-user drain is not empty'
}

drawpile_assert_listing_policy() {
  local actual_json="$1"
  jq -e '
    type == "object" and
    (keys | sort) == ["_locked", "enabled", "whitelist"] and
    ._locked == false and .enabled == true and
    (.whitelist | type) == "array" and (.whitelist | length) == 0
  ' <<<"${actual_json}" >/dev/null || \
    drawpile_die 'Drawpile listing-server whitelist must remain unlocked, enabled, and empty'
}

drawpile_curl_config_escape() {
  local value="$1"
  [[ "${value}" != *$'\n'* && "${value}" != *$'\r'* && "${value}" != *$'\t'* ]] || \
    drawpile_die 'curl credentials must not contain control characters'
  value="${value//\\/\\\\}"
  value="${value//\"/\\\"}"
  printf '%s' "${value}"
}

drawpile_create_admin_curl_config() {
  local auth_file
  local escaped_username
  local escaped_password
  escaped_username="$(drawpile_curl_config_escape "${DRAWPILE_ADMIN_USER}")"
  escaped_password="$(drawpile_curl_config_escape "${DRAWPILE_ADMIN_PASSWORD}")"
  auth_file="$(mktemp "${TMPDIR:-/tmp}/topomare-drawpile-admin.XXXXXXXX")"
  chmod 0600 "${auth_file}" || {
    rm -f -- "${auth_file}"
    drawpile_die 'could not protect temporary administration credentials'
  }
  if ! printf 'user = "%s:%s"\n' "${escaped_username}" "${escaped_password}" >"${auth_file}"; then
    rm -f -- "${auth_file}"
    drawpile_die 'could not write temporary administration credentials'
  fi
  printf '%s\n' "${auth_file}"
}

drawpile_websocket_status() {
  local url="$1"
  local host_header="$2"
  local origin="${3:-}"
  local status
  local curl_status
  local headers=(
    --header "Host: ${host_header}"
    --header 'Connection: Upgrade'
    --header 'Upgrade: websocket'
    --header 'Sec-WebSocket-Version: 13'
    --header 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=='
  )
  if [[ -n "${origin}" ]]; then
    headers+=(--header "Origin: ${origin}")
  fi

  set +e
  status="$(curl --silent --output /dev/null --write-out '%{http_code}' \
    --http1.1 --connect-timeout 5 --max-time 3 \
    "${headers[@]}" "${url}" 2>/dev/null)"
  curl_status=$?
  set -e
  [[ "${status}" =~ ^[0-9]{3}$ && "${status}" != '000' ]] || \
    drawpile_die "WebSocket probe failed for ${url} (curl exit ${curl_status})"
  printf '%s' "${status}"
}

drawpile_assert_public_websocket_staged() {
  local public_http_url
  local probe_origin
  local status
  public_http_url="https://${DRAWPILE_PUBLIC_WS_URL#wss://}"
  for probe_origin in "${DRAWPILE_WEB_ORIGIN}" '' 'https://web.drawpile.net' \
    'https://origin-policy-probe.invalid'; do
    status="$(drawpile_websocket_status \
      "${public_http_url}" "${DRAWPILE_DOMAIN}" "${probe_origin}")"
    [[ "${status}" == '503' ]] || \
      drawpile_die "public WebSocket must remain staged at HTTP 503 before configuration; Origin '${probe_origin:-<absent>}' returned ${status}"
  done
}

drawpile_fetch_json() {
  local url="$1"
  local output_file="$2"
  local status
  if ! status="$(curl \
    --fail-with-body --silent --show-error \
    --proto '=https' --tlsv1.2 \
    --connect-timeout 5 --max-time 15 --max-filesize 1048576 \
    --header 'Accept: application/json' \
    --output "${output_file}" \
    --write-out '%{http_code}' \
    "${url}")"; then
    return 1
  fi
  [[ "${status}" == '200' ]] || return 1
  jq -e 'type == "object"' "${output_file}" >/dev/null
}

drawpile_validate_artifact_url() {
  local value="$1"
  node -e '
    const [expectedOrigin, value] = process.argv.slice(1);
    let url;
    try {
      url = new URL(value);
    } catch {
      process.exit(1);
    }
    if (url.protocol !== "https:" || url.origin !== expectedOrigin ||
        url.username !== "" || url.password !== "" || url.search !== "" ||
        url.hash !== "" || url.href !== value) process.exit(1);
  ' "${DRAWPILE_WEB_ORIGIN}" "${value}" || \
    drawpile_die "client artifact URL is not canonical same-origin HTTPS: ${value}"
}

drawpile_fetch_and_verify_artifact() {
  local role="$1"
  local url="$2"
  local expected_bytes="$3"
  local expected_sha256="$4"
  local output_file="$5"
  local actual_bytes
  local actual_sha256
  local header_file
  local status

  header_file="${output_file}.headers"

  if ! status="$(curl \
    --fail-with-body --silent --show-error \
    --proto '=https' --tlsv1.2 \
    --connect-timeout 5 --max-time 120 --max-filesize 1073741824 \
    --header 'Accept: */*' \
    --dump-header "${header_file}" \
    --output "${output_file}" \
    --write-out '%{http_code}' \
    "${url}")"; then
    drawpile_die "could not fetch pinned ${role} artifact"
  fi
  [[ "${status}" == '200' ]] || drawpile_die "pinned ${role} artifact did not return HTTP 200"
  actual_bytes="$(wc -c <"${output_file}")"
  actual_bytes="${actual_bytes//[[:space:]]/}"
  [[ "${actual_bytes}" == "${expected_bytes}" ]] || \
    drawpile_die "pinned ${role} artifact byte size differs from the complete inventory"
  actual_sha256="$(sha256sum "${output_file}" | awk '{print $1}')"
  [[ "${actual_sha256}" == "${expected_sha256}" ]] || \
    drawpile_die "pinned ${role} artifact SHA-256 differs from the complete inventory"
  if [[ "${role}" == 'client-entry' ]]; then
    drawpile_assert_client_csp "${header_file}"
  fi
}

drawpile_assert_client_csp() {
  local header_file="$1"
  node -e '
    const fs = require("node:fs");
    const lines = fs.readFileSync(process.argv[1], "utf8").split(/\r?\n/u);
    const indexes = lines
      .map((line, index) => ({line, index}))
      .filter(({line}) => /^content-security-policy\s*:/iu.test(line));
    if (indexes.some(({index}) => /^\s/u.test(lines[index + 1] ?? ""))) process.exit(1);
    const values = indexes.map(({line}) => line.slice(line.indexOf(":") + 1).trim());
    if (values.length !== 1) process.exit(1);
    const directives = values[0]
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => directive.split(/\s+/u));
    const connectSrc = directives.filter(
      (directive) => directive[0].toLowerCase() === "connect-src",
    );
    if (
      connectSrc.length !== 1 ||
      connectSrc[0].length !== 2 ||
      connectSrc[0][1] !== "\u0027self\u0027"
    ) process.exit(1);
  ' "${header_file}" || \
    drawpile_die "pinned client entry must send exactly one CSP connect-src directive containing only 'self'"
}

drawpile_validate_and_fetch_artifact_inventory() {
  local manifest_file="$1"
  local output_dir="$2"
  local role
  local url
  local expected_bytes
  local expected_sha256
  local artifact_index=0

  jq -e '
    (.artifacts | type) == "array" and
    (.artifacts | length) >= 4 and (.artifacts | length) <= 256 and
    all(.artifacts[];
      type == "object" and
      (keys | sort) == ["bytes", "role", "sha256", "url"] and
      (.role | IN("client-entry", "client-script", "client-wasm", "auth-page",
                  "style", "worker", "data", "static")) and
      (.url | type) == "string" and
      (.bytes | type) == "number" and (.bytes | floor) == .bytes and
      .bytes >= 1 and .bytes <= 1073741824 and
      (.sha256 | type) == "string" and (.sha256 | test("^[0-9a-f]{64}$"))) and
    ([.artifacts[].url] | length) == ([.artifacts[].url] | unique | length) and
    ([.artifacts[] | select(.role == "client-entry")] | length) == 1 and
    ([.artifacts[] | select(.role == "auth-page")] | length) == 1 and
    ([.artifacts[] | select(.role == "client-script")] | length) >= 1 and
    ([.artifacts[] | select(.role == "client-wasm")] | length) >= 1
  ' "${manifest_file}" >/dev/null || \
    drawpile_die 'self-host client manifest lacks a strict, complete hash-and-size artifact inventory'

  while IFS=$'\t' read -r role url expected_bytes expected_sha256; do
    drawpile_validate_artifact_url "${url}"
    case "${role}" in
      client-entry)
        [[ "${url}" == "${DRAWPILE_WEB_CLIENT_URL}" ]] || \
          drawpile_die 'client-entry artifact URL must equal DRAWPILE_WEB_CLIENT_URL'
        ;;
      auth-page)
        [[ "${url}" == "${DRAWPILE_EXTAUTH_PAGE_URL}" ]] || \
          drawpile_die 'auth-page artifact URL must equal DRAWPILE_EXTAUTH_PAGE_URL'
        ;;
    esac
    drawpile_fetch_and_verify_artifact \
      "${role}" "${url}" "${expected_bytes}" "${expected_sha256}" \
      "${output_dir}/artifact-${artifact_index}"
    artifact_index=$((artifact_index + 1))
  done < <(jq -r '.artifacts[] | [.role, .url, (.bytes | tostring), .sha256] | @tsv' "${manifest_file}")
}

drawpile_probe_prerequisites() {
  local probe_dir
  local signer_rejection
  local signer_contract
  local signer_contract_url
  local signer_status
  local signer_curl_status
  local client_manifest
  local expected_client
  local expected_signer_contract
  local actual_manifest_digest
  local probe_request

  drawpile_require_command curl
  probe_dir="$(mktemp -d "${TMPDIR:-/tmp}/topomare-drawpile-probe.XXXXXXXX")"
  signer_rejection="${probe_dir}/signer-rejection.json"
  signer_contract="${probe_dir}/signer-contract.json"
  client_manifest="${probe_dir}/client-manifest.json"

  signer_contract_url="$(drawpile_extauth_contract_url)"
  if ! drawpile_fetch_json "${signer_contract_url}" "${signer_contract}"; then
    rm -rf -- "${probe_dir}"
    drawpile_die 'the public Drawpile signer contract is absent or invalid'
  fi
  expected_signer_contract="$(drawpile_expected_signer_contract_json)"
  jq -e --argjson expected "${expected_signer_contract}" '. == $expected' \
    "${signer_contract}" >/dev/null || {
      rm -rf -- "${probe_dir}"
      drawpile_die 'the API signer origin, group, key identifier, public-key fingerprint, or browser security contract differs from this target'
    }

  # The route is registered only when the Topomare signer is configured. A
  # credential-free, schema-valid request must reach that route and be denied
  # before signing; 404 would mean the signer is absent and 2xx would mean the
  # endpoint is dangerously unauthenticated.
  probe_request="$(jq -nc \
    --arg username 'aaaaaaaaaaaaaaaaaaaaaa' \
    --arg nonce '1' \
    --arg group "${DRAWPILE_EXTAUTH_GROUP}" \
    '{username: $username, nonce: $nonce, group: $group}')"
  set +e
  signer_status="$(printf '%s' "${probe_request}" | curl \
    --silent --show-error \
    --proto '=https' --tlsv1.2 \
    --connect-timeout 5 --max-time 15 --max-filesize 1048576 \
    --header 'Accept: application/json' \
    --header 'Content-Type: application/json' \
    --header "Origin: ${DRAWPILE_WEB_ORIGIN}" \
    --request POST --data-binary @- \
    --output "${signer_rejection}" --write-out '%{http_code}' \
    "${DRAWPILE_EXTAUTH_API_URL}")"
  signer_curl_status=$?
  set -e
  if (( signer_curl_status != 0 )) || [[ "${signer_status}" != '401' ]] || \
     ! jq -e '. == {error: "authentication_required"}' "${signer_rejection}" >/dev/null 2>&1; then
    rm -rf -- "${probe_dir}"
    drawpile_die 'the session-authenticated /api/v1/drawpile/auth signer route is absent or does not fail closed'
  fi

  if ! drawpile_fetch_json "${DRAWPILE_WEB_CLIENT_MANIFEST_URL}" "${client_manifest}"; then
    rm -rf -- "${probe_dir}"
    drawpile_die 'the self-host browser client prerequisite is not ready'
  fi

  actual_manifest_digest="$(sha256sum "${client_manifest}" | awk '{print $1}')"
  [[ "${actual_manifest_digest}" == "${DRAWPILE_WEB_CLIENT_MANIFEST_SHA256}" ]] || {
    rm -rf -- "${probe_dir}"
    drawpile_die 'self-host client deployment manifest does not match its pinned SHA-256 digest'
  }
  expected_client="$(drawpile_expected_client_manifest_json)"
  jq -e --argjson expected "${expected_client}" 'del(.artifacts) == $expected' \
    "${client_manifest}" >/dev/null || {
      rm -rf -- "${probe_dir}"
      drawpile_die 'self-host client manifest does not match Drawpile 2.3.0, protocol 25.1, signer identity, exact-origin, fixed connection/CSP, and safe postMessage requirements'
    }
  drawpile_validate_and_fetch_artifact_inventory "${client_manifest}" "${probe_dir}"

  rm -rf -- "${probe_dir}"
}

drawpile_validate_live_prerequisites() {
  local variable_name
  local canonical_state_dir
  local state_gid
  local state_mode
  local state_uid

  for variable_name in DRAWPILE_WEB_ORIGIN DRAWPILE_WEB_CLIENT_URL \
    DRAWPILE_WEB_CLIENT_MANIFEST_URL DRAWPILE_EXTAUTH_PAGE_URL \
    DRAWPILE_EXTAUTH_API_URL; do
    drawpile_assert_non_placeholder_url "${variable_name}"
  done
  [[ "${DRAWPILE_WEB_CLIENT_MANIFEST_SHA256}" != "$(printf '0%.0s' {1..64})" ]] || \
    drawpile_die 'DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 is still a placeholder digest'
  [[ -d "${DRAWPILE_STATE_DIR}" && ! -L "${DRAWPILE_STATE_DIR}" ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must exist as a non-symlink directory before deployment'
  canonical_state_dir="$(realpath -e -- "${DRAWPILE_STATE_DIR}")" || \
    drawpile_die 'DRAWPILE_STATE_DIR could not be resolved canonically'
  [[ "${canonical_state_dir}" == "${DRAWPILE_STATE_DIR}" ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR and every parent must resolve to the configured canonical path'
  state_mode="$(stat -c '%a' "${DRAWPILE_STATE_DIR}")"
  [[ "${state_mode}" == '700' ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must have mode 0700'
  state_uid="$(stat -c '%u' "${DRAWPILE_STATE_DIR}")"
  state_gid="$(stat -c '%g' "${DRAWPILE_STATE_DIR}")"
  [[ "${state_uid}" == "${DRAWPILE_RUNTIME_UID_EXPECTED}" && \
     "${state_gid}" == "${DRAWPILE_RUNTIME_GID_EXPECTED}" ]] || \
    drawpile_die 'DRAWPILE_STATE_DIR must be owned by numeric uid:gid 1000:1000 for the pinned image'
  drawpile_probe_prerequisites
}
