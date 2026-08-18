#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

TARGET_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_DIR="$(mktemp -d "${TMPDIR:-/tmp}/topomare-drawpile-test.XXXXXXXX")"

cleanup_test() {
  local status=$?
  trap - EXIT
  rm -rf -- "${TEST_DIR}"
  exit "${status}"
}
trap cleanup_test EXIT

fail() {
  printf 'test failure: %s\n' "$*" >&2
  exit 1
}

TEST_DOMAIN='rockdev.unit.internal'
TEST_ORIGIN="https://${TEST_DOMAIN}"
TEST_CLIENT_URL="${TEST_ORIGIN}/drawpile/"
TEST_MANIFEST_URL="${TEST_ORIGIN}/drawpile/deployment-manifest.json"
TEST_PAGE_URL="${TEST_ORIGIN}/drawpile-auth/"
TEST_API_URL="${TEST_ORIGIN}/api/v1/drawpile/auth"
TEST_CONTRACT_URL="${TEST_API_URL}/contract"
TEST_PUBLIC_WS_URL="wss://${TEST_DOMAIN}/drawpile-web/ws"
TEST_PUBLIC_KEY='PUi/Xp04e2C7bk0BNFyAp0IPAiHG8nEkMKEcXo44qnY='
TEST_PUBLIC_KEY_SHA256="$(printf '%s' "${TEST_PUBLIC_KEY}" | base64 --decode | sha256sum | awk '{print $1}')"
TEST_KEY_ID='drawpile-test-key-1'
TEST_ADMIN_PASSWORD='0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
TEST_STATE_DIR="${TEST_DIR}/state/drawpile"
mkdir -p "${TEST_STATE_DIR}"
chmod 0700 "${TEST_STATE_DIR}"

TEST_CLIENT_SCRIPT_URL="${TEST_ORIGIN}/drawpile/init.topomare.js"
TEST_CLIENT_WASM_URL="${TEST_ORIGIN}/drawpile/drawpile.wasm"
MOCK_CLIENT_ENTRY='<!doctype html><title>Topomare Drawpile</title>'
MOCK_AUTH_PAGE='<!doctype html><title>Topomare Drawpile authentication</title>'
MOCK_CLIENT_SCRIPT='globalThis.topomareDrawpile = true;'
MOCK_CLIENT_WASM='topomare-drawpile-wasm-fixture'
export MOCK_CLIENT_ENTRY MOCK_AUTH_PAGE MOCK_CLIENT_SCRIPT MOCK_CLIENT_WASM
export TEST_CLIENT_SCRIPT_URL TEST_CLIENT_WASM_URL

artifact_bytes() {
  printf '%s' "$1" | wc -c | tr -d '[:space:]'
}

artifact_sha256() {
  printf '%s' "$1" | sha256sum | awk '{print $1}'
}

CLIENT_ENTRY_BYTES="$(artifact_bytes "${MOCK_CLIENT_ENTRY}")"
AUTH_PAGE_BYTES="$(artifact_bytes "${MOCK_AUTH_PAGE}")"
CLIENT_SCRIPT_BYTES="$(artifact_bytes "${MOCK_CLIENT_SCRIPT}")"
CLIENT_WASM_BYTES="$(artifact_bytes "${MOCK_CLIENT_WASM}")"
CLIENT_ENTRY_SHA256="$(artifact_sha256 "${MOCK_CLIENT_ENTRY}")"
AUTH_PAGE_SHA256="$(artifact_sha256 "${MOCK_AUTH_PAGE}")"
CLIENT_SCRIPT_SHA256="$(artifact_sha256 "${MOCK_CLIENT_SCRIPT}")"
CLIENT_WASM_SHA256="$(artifact_sha256 "${MOCK_CLIENT_WASM}")"

MOCK_CLIENT_MANIFEST="$(jq -n \
  --arg origin "${TEST_ORIGIN}" \
  --arg client_url "${TEST_CLIENT_URL}" \
  --arg websocket_url "${TEST_PUBLIC_WS_URL}" \
  --arg page_url "${TEST_PAGE_URL}" \
  --arg api_url "${TEST_API_URL}" \
  --arg key_id "${TEST_KEY_ID}" \
  --arg public_key "${TEST_PUBLIC_KEY}" \
  --arg public_key_sha256 "${TEST_PUBLIC_KEY_SHA256}" \
  --arg client_script_url "${TEST_CLIENT_SCRIPT_URL}" \
  --arg client_wasm_url "${TEST_CLIENT_WASM_URL}" \
  --argjson client_entry_bytes "${CLIENT_ENTRY_BYTES}" \
  --argjson auth_page_bytes "${AUTH_PAGE_BYTES}" \
  --argjson client_script_bytes "${CLIENT_SCRIPT_BYTES}" \
  --argjson client_wasm_bytes "${CLIENT_WASM_BYTES}" \
  --arg client_entry_sha256 "${CLIENT_ENTRY_SHA256}" \
  --arg auth_page_sha256 "${AUTH_PAGE_SHA256}" \
  --arg client_script_sha256 "${CLIENT_SCRIPT_SHA256}" \
  --arg client_wasm_sha256 "${CLIENT_WASM_SHA256}" '
    {
      schemaVersion: 1,
      application: "topomare-drawpile-web",
      drawpileVersion: "2.3.0",
      protocolVersion: "25.1",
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
        pageUrl: $page_url,
        apiUrl: $api_url,
        group: "topomare-rockdev",
        keyId: $key_id,
        publicKey: $public_key,
        publicKeySha256: $public_key_sha256,
        tokenFlags: ["WEB"],
        requestFields: ["username", "nonce", "group"],
        credentialMode: "same-origin-session",
        csrfProtected: true,
        passwordField: false,
        avatarField: false,
        messageOrigin: $origin,
        messageSourceBound: true,
        wildcardPostMessage: false,
        internalLogin: false,
        guestLogin: false
      },
      artifacts: [
        {
          role: "client-entry",
          url: $client_url,
          bytes: $client_entry_bytes,
          sha256: $client_entry_sha256
        },
        {
          role: "client-script",
          url: $client_script_url,
          bytes: $client_script_bytes,
          sha256: $client_script_sha256
        },
        {
          role: "client-wasm",
          url: $client_wasm_url,
          bytes: $client_wasm_bytes,
          sha256: $client_wasm_sha256
        },
        {
          role: "auth-page",
          url: $page_url,
          bytes: $auth_page_bytes,
          sha256: $auth_page_sha256
        }
      ]
    }
  ')"
TEST_MANIFEST_SHA256="$(printf '%s' "${MOCK_CLIENT_MANIFEST}" | sha256sum | awk '{print $1}')"
MOCK_SIGNER_CONTRACT="$(jq -n \
  --arg origin "${TEST_ORIGIN}" \
  --arg key_id "${TEST_KEY_ID}" \
  --arg public_key_sha256 "${TEST_PUBLIC_KEY_SHA256}" '
    {
      schemaVersion: 1,
      service: "topomare-drawpile-extauth",
      route: "/v1/drawpile/auth",
      origin: $origin,
      group: "topomare-rockdev",
      keyId: $key_id,
      publicKeySha256: $public_key_sha256,
      credentialMode: "same-origin-session",
      csrfProtected: true,
      tokenVersion: 1,
      tokenFlags: ["WEB"],
      requestFields: ["username", "nonce", "group"]
    }
  ')"
export MOCK_CLIENT_MANIFEST MOCK_SIGNER_CONTRACT

value_or_override() {
  local name="$1"
  local default_value="$2"
  local override_name="$3"
  local override_value="$4"
  if [[ "${name}" == "${override_name}" ]]; then
    printf '%s' "${override_value}"
  else
    printf '%s' "${default_value}"
  fi
}

write_env() {
  local path="$1"
  local override_name="${2:-}"
  local override_value="${3:-}"
  {
    printf 'COMPOSE_PROJECT_NAME=%s\n' \
      "$(value_or_override COMPOSE_PROJECT_NAME topomare-drawpile-test "${override_name}" "${override_value}")"
    printf 'DRAWPILE_IMAGE=%s\n' \
      "$(value_or_override DRAWPILE_IMAGE 'drawpile/drawpile-srv@sha256:ee3311b70571c7777a6c8c9b4789397babb4f45f46ba0bcf1441edc2c959aa4e' "${override_name}" "${override_value}")"
    printf 'DRAWPILE_RELEASE=%s\n' \
      "$(value_or_override DRAWPILE_RELEASE 2.3.0 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_PROTOCOL_VERSION=%s\n' \
      "$(value_or_override DRAWPILE_PROTOCOL_VERSION 25.1 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_DOMAIN=%s\n' \
      "$(value_or_override DRAWPILE_DOMAIN "${TEST_DOMAIN}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_ANNOUNCE_PORT=%s\n' \
      "$(value_or_override DRAWPILE_ANNOUNCE_PORT 443 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_PUBLIC_WS_URL=%s\n' \
      "$(value_or_override DRAWPILE_PUBLIC_WS_URL "${TEST_PUBLIC_WS_URL}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_WEB_ORIGIN=%s\n' \
      "$(value_or_override DRAWPILE_WEB_ORIGIN "${TEST_ORIGIN}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_WEB_CLIENT_URL=%s\n' \
      "$(value_or_override DRAWPILE_WEB_CLIENT_URL "${TEST_CLIENT_URL}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_WEB_CLIENT_MANIFEST_URL=%s\n' \
      "$(value_or_override DRAWPILE_WEB_CLIENT_MANIFEST_URL "${TEST_MANIFEST_URL}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_WEB_CLIENT_MANIFEST_SHA256=%s\n' \
      "$(value_or_override DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 "${TEST_MANIFEST_SHA256}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_EXTAUTH_PAGE_URL=%s\n' \
      "$(value_or_override DRAWPILE_EXTAUTH_PAGE_URL "${TEST_PAGE_URL}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_EXTAUTH_API_URL=%s\n' \
      "$(value_or_override DRAWPILE_EXTAUTH_API_URL "${TEST_API_URL}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_EXTAUTH_GROUP=%s\n' \
      "$(value_or_override DRAWPILE_EXTAUTH_GROUP topomare-rockdev "${override_name}" "${override_value}")"
    printf 'DRAWPILE_EXTAUTH_KEY_ID=%s\n' \
      "$(value_or_override DRAWPILE_EXTAUTH_KEY_ID "${TEST_KEY_ID}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_EXTAUTH_PUBLIC_KEY=%s\n' \
      "$(value_or_override DRAWPILE_EXTAUTH_PUBLIC_KEY "${TEST_PUBLIC_KEY}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_ADMIN_USER=%s\n' \
      "$(value_or_override DRAWPILE_ADMIN_USER drawpile-api "${override_name}" "${override_value}")"
    printf 'DRAWPILE_ADMIN_PASSWORD=%s\n' \
      "$(value_or_override DRAWPILE_ADMIN_PASSWORD "${TEST_ADMIN_PASSWORD}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_STATE_DIR=%s\n' \
      "$(value_or_override DRAWPILE_STATE_DIR "${TEST_STATE_DIR}" "${override_name}" "${override_value}")"
    printf 'DRAWPILE_RUNTIME_UID=%s\n' \
      "$(value_or_override DRAWPILE_RUNTIME_UID 1000 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_RUNTIME_GID=%s\n' \
      "$(value_or_override DRAWPILE_RUNTIME_GID 1000 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_NATIVE_LISTEN_PORT=%s\n' \
      "$(value_or_override DRAWPILE_NATIVE_LISTEN_PORT 27750 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_WEBSOCKET_LISTEN_PORT=%s\n' \
      "$(value_or_override DRAWPILE_WEBSOCKET_LISTEN_PORT 27751 "${override_name}" "${override_value}")"
    printf 'DRAWPILE_ADMIN_LISTEN_PORT=%s\n' \
      "$(value_or_override DRAWPILE_ADMIN_LISTEN_PORT 27780 "${override_name}" "${override_value}")"
    printf '%s\n' \
      'DRAWPILE_INTERNAL_SUBNET=172.29.0.0/24' \
      'DRAWPILE_INTERNAL_GATEWAY=172.29.0.1' \
      'DRAWPILE_INTERNAL_IPV4=172.29.0.2' \
      'DRAWPILE_INTERNAL_BRIDGE_NAME=br-drawpile' \
      "DRAWPILE_SERVER_TITLE='Topomare test Drawpile'" \
      "DRAWPILE_WELCOME_MESSAGE='Test only assigned layers'" \
      "DRAWPILE_RULE_TEXT='One line per layer'" \
      'DRAWPILE_SESSION_COUNT_LIMIT=64' \
      'DRAWPILE_SESSION_USER_LIMIT=20' \
      'DRAWPILE_SESSION_SIZE_LIMIT=512mb' \
      'DRAWPILE_LOG_PURGE_DAYS=30'
    printf 'DRAWPILE_IDLE_TIME_LIMIT=%s\n' \
      "$(value_or_override DRAWPILE_IDLE_TIME_LIMIT 0 "${override_name}" "${override_value}")"
  } >"${path}"
  chmod 0600 "${path}"
}

VALID_ENV="${TEST_DIR}/valid.env"
write_env "${VALID_ENV}"

OFFLINE_OUTPUT="$(env DRAWPILE_ENV_FILE="${VALID_ENV}" \
  "${TARGET_DIR}/scripts/validate.sh" --offline)"
[[ "${OFFLINE_OUTPUT}" == *'OFFLINE ONLY'* && "${OFFLINE_OUTPUT}" == *'DO NOT DEPLOY'* ]] || \
  fail 'offline validation did not mark its result as non-deployable'

COMPOSE_JSON="$(docker compose --project-directory "${TARGET_DIR}" \
  --env-file "${VALID_ENV}" config --format json)"
jq -e \
  --arg page_url "${TEST_PAGE_URL}" \
  --arg api_url "${TEST_API_URL}" '
  .services["drawpile-srv"].command as $args |
  ($args | index("--extauth")) as $index |
  ($args | index("--port")) as $native_index |
  ($args | index("--announce-port")) as $announce_index |
  $index != null and $args[$index + 1] == $page_url and
  $native_index != null and $args[$native_index + 1] == "27750" and
  $announce_index != null and $args[$announce_index + 1] == "443" and
  ($args | index($api_url)) == null and
  .services["drawpile-srv"].user == "1000:1000" and
  (.services["drawpile-srv"].ports // []) == []
' <<<"${COMPOSE_JSON}" >/dev/null || \
  fail 'Compose did not preserve the handoff, runtime-user, native/announce-port, and zero-published-port contract'

expect_offline_failure() {
  local label="$1"
  local variable_name="$2"
  local value="$3"
  local candidate="${TEST_DIR}/${label}.env"
  write_env "${candidate}" "${variable_name}" "${value}"
  if env DRAWPILE_ENV_FILE="${candidate}" \
    "${TARGET_DIR}/scripts/validate.sh" --offline >/dev/null 2>&1; then
    fail "offline validator accepted ${label}"
  fi
}

expect_offline_failure image_tag DRAWPILE_IMAGE 'drawpile/drawpile-srv:2.3.0'
expect_offline_failure release_drift DRAWPILE_RELEASE '2.3.1'
expect_offline_failure protocol_drift DRAWPILE_PROTOCOL_VERSION '25.2'
expect_offline_failure origin_path DRAWPILE_WEB_ORIGIN "${TEST_ORIGIN}/wrong"
expect_offline_failure api_as_handoff DRAWPILE_EXTAUTH_PAGE_URL "${TEST_API_URL}"
expect_offline_failure handoff_as_api DRAWPILE_EXTAUTH_API_URL "${TEST_PAGE_URL}"
expect_offline_failure foreign_client_origin DRAWPILE_WEB_CLIENT_URL 'https://foreign.unit.internal/drawpile/'
expect_offline_failure weak_group DRAWPILE_EXTAUTH_GROUP 'Rock Dev'
expect_offline_failure weak_key_id DRAWPILE_EXTAUTH_KEY_ID 'key id with spaces'
expect_offline_failure short_public_key DRAWPILE_EXTAUTH_PUBLIC_KEY 'AAAA='
expect_offline_failure uppercase_manifest_digest DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 \
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
expect_offline_failure websocket_path DRAWPILE_PUBLIC_WS_URL \
  "wss://${TEST_DOMAIN}/wrong"
expect_offline_failure admin_placeholder DRAWPILE_ADMIN_PASSWORD \
  'CHANGE_ME_USE_OPENSSL_RAND_HEX_32'
expect_offline_failure root_state DRAWPILE_STATE_DIR '/'
expect_offline_failure home_state DRAWPILE_STATE_DIR '/home/operator/drawpile'
expect_offline_failure broad_tmp_state DRAWPILE_STATE_DIR '/tmp/drawpile'
expect_offline_failure arbitrary_tmp_state DRAWPILE_STATE_DIR '/tmp/operator/state/drawpile'
expect_offline_failure runtime_uid_drift DRAWPILE_RUNTIME_UID '0'
expect_offline_failure runtime_gid_drift DRAWPILE_RUNTIME_GID '0'
expect_offline_failure announce_port_drift DRAWPILE_ANNOUNCE_PORT '8443'
expect_offline_failure native_port_drift DRAWPILE_NATIVE_LISTEN_PORT '27752'
expect_offline_failure duplicate_ports DRAWPILE_ADMIN_LISTEN_PORT '27751'
expect_offline_failure idle_policy_drift DRAWPILE_IDLE_TIME_LIMIT '30d'

INSECURE_ENV="${TEST_DIR}/insecure-mode.env"
write_env "${INSECURE_ENV}"
chmod 0644 "${INSECURE_ENV}"
if env DRAWPILE_ENV_FILE="${INSECURE_ENV}" \
  "${TARGET_DIR}/scripts/validate.sh" --offline >/dev/null 2>&1; then
  fail 'offline validator accepted a world-readable environment file'
fi

MOCK_API_BODY_FILE="${TEST_DIR}/signer-request.json"
MOCK_SERVER_BODY_FILE="${TEST_DIR}/server-policy.json"
MOCK_WHITELIST_BODY_FILE="${TEST_DIR}/whitelist.json"
MOCK_CURL_ARGUMENT_LOG="${TEST_DIR}/curl-arguments.log"
MOCK_CURL_CONFIG_LOG="${TEST_DIR}/curl-config-files.log"
export MOCK_API_BODY_FILE MOCK_SERVER_BODY_FILE MOCK_WHITELIST_BODY_FILE
export MOCK_CURL_ARGUMENT_LOG MOCK_CURL_CONFIG_LOG
export MOCK_SIGNER_STATUS=401
export MOCK_ACCEPT_MISSING_ORIGIN=0
export MOCK_FAIL_AUTH_PAGE=0
export MOCK_FAIL_CLIENT=0
export MOCK_CONTRACT_MISMATCH=0
export MOCK_TAMPER_ARTIFACT=0
export MOCK_INTERNAL_USERS=0
export MOCK_PUBLIC_WS_STAGED=1
export MOCK_CLIENT_CSP="default-src 'self'; connect-src 'self'; object-src 'none'"
export MOCK_CLIENT_CSP_HEADER=1

curl() {
  local argument
  local option_value
  local url=''
  local output_file=''
  local header_file=''
  local write_out=''
  local method='GET'
  local data_source=''
  local config_file=''
  local origin=''
  local body=''
  local status='200'

  {
    printf 'curl'
    for argument in "$@"; do
      printf ' <%q>' "${argument}"
    done
    printf '\n'
  } >>"${MOCK_CURL_ARGUMENT_LOG}"

  while (( $# > 0 )); do
    case "$1" in
      --output|--dump-header|--write-out|--request|--data-binary|--config|--header|--proto|--connect-timeout|--max-time|--max-filesize)
        argument="$1"
        shift
        option_value="${1:-}"
        case "${argument}" in
          --output) output_file="${option_value}" ;;
          --dump-header) header_file="${option_value}" ;;
          --write-out) write_out="${option_value}" ;;
          --request) method="${option_value}" ;;
          --data-binary) data_source="${option_value}" ;;
          --config) config_file="${option_value}" ;;
          --header)
            if [[ "${option_value}" == 'Origin: '* ]]; then
              origin="${option_value#Origin: }"
            fi
            ;;
        esac
        ;;
      http://*|https://*) url="$1" ;;
    esac
    shift
  done

  if [[ -n "${config_file}" ]]; then
    [[ -f "${config_file}" && "$(stat -c '%a' "${config_file}")" == '600' ]] || return 91
    [[ "$(<"${config_file}")" == "user = \"${DRAWPILE_ADMIN_USER}:${DRAWPILE_ADMIN_PASSWORD}\"" ]] || \
      return 91
    printf '%s\n' "${config_file}" >>"${MOCK_CURL_CONFIG_LOG}"
  fi
  if [[ "${data_source}" == '@-' ]]; then
    body="$(command cat)"
  elif [[ -n "${data_source}" ]]; then
    return 92
  fi

  case "${url}" in
    "${DRAWPILE_EXTAUTH_API_URL}/contract")
      [[ "${method}" == 'GET' ]] || return 93
      if [[ "${MOCK_CONTRACT_MISMATCH:-0}" == '1' ]]; then
        jq '.keyId = "unexpected-key"' <<<"${MOCK_SIGNER_CONTRACT}" >"${output_file}"
      else
        printf '%s' "${MOCK_SIGNER_CONTRACT}" >"${output_file}"
      fi
      ;;
    "${DRAWPILE_EXTAUTH_API_URL}")
      [[ "${method}" == 'POST' ]] || return 93
      printf '%s' "${body}" >"${MOCK_API_BODY_FILE}"
      status="${MOCK_SIGNER_STATUS:-401}"
      if [[ "${status}" == '401' ]]; then
        printf '%s' '{"error":"authentication_required"}' >"${output_file}"
      else
        printf '%s' '{"status":"auth","token":"must-not-be-issued"}' >"${output_file}"
      fi
      ;;
    "${DRAWPILE_EXTAUTH_PAGE_URL}")
      [[ "${MOCK_FAIL_AUTH_PAGE:-0}" == '0' ]] || return 22
      printf '%s' "${MOCK_AUTH_PAGE}" >"${output_file}"
      ;;
    "${DRAWPILE_WEB_CLIENT_MANIFEST_URL}")
      printf '%s' "${MOCK_CLIENT_MANIFEST}" >"${output_file}"
      ;;
    "${DRAWPILE_WEB_CLIENT_URL}")
      [[ "${MOCK_FAIL_CLIENT:-0}" == '0' ]] || return 22
      printf '%s' "${MOCK_CLIENT_ENTRY}" >"${output_file}"
      ;;
    "${TEST_CLIENT_SCRIPT_URL}")
      if [[ "${MOCK_TAMPER_ARTIFACT:-0}" == '1' ]]; then
        printf '%s' 'tampered-client-script' >"${output_file}"
      else
        printf '%s' "${MOCK_CLIENT_SCRIPT}" >"${output_file}"
      fi
      ;;
    "${TEST_CLIENT_WASM_URL}")
      printf '%s' "${MOCK_CLIENT_WASM}" >"${output_file}"
      ;;
    http://172.29.0.2:27780/api/status)
      if [[ "${output_file}" != '/dev/null' ]]; then
        printf '%s' '{"started":"2026-08-16T00:00:00Z","sessions":1,"maxSessions":64,"users":2,"ext_host":"rockdev.unit.internal","ext_port":443}'
      fi
      ;;
    http://172.29.0.2:27780/api/server)
      if [[ "${method}" == 'PUT' ]]; then
        jq '
          .sessionSizeLimit = 536870912 |
          .autoResetThreshold = 0 |
          .minimumAutoResetThreshold = 0 |
          .idleTimeLimit = 0 |
          .emptySessionLingerTime = 600
        ' <<<"${body}" >"${MOCK_SERVER_BODY_FILE}"
      else
        command cat "${MOCK_SERVER_BODY_FILE}"
      fi
      ;;
    http://172.29.0.2:27780/api/users)
      if [[ "${MOCK_INTERNAL_USERS:-0}" == '1' ]]; then
        printf '%s' '[{"name":"forbidden-local-user"}]'
      else
        printf '%s' '[]'
      fi
      ;;
    http://172.29.0.2:27780/api/listserverwhitelist)
      if [[ "${method}" == 'PUT' ]]; then
        printf '%s' "${body}" >"${MOCK_WHITELIST_BODY_FILE}"
      else
        jq '{_locked: false} + .' "${MOCK_WHITELIST_BODY_FILE}"
      fi
      ;;
    http://172.29.0.2:27751/drawpile-web/ws)
      status='101'
      ;;
    https://rockdev.unit.internal/drawpile-web/ws)
      if [[ "${MOCK_PUBLIC_WS_STAGED:-0}" == '1' ]]; then
        status='503'
      elif [[ "${origin}" == "${DRAWPILE_WEB_ORIGIN}" ]]; then
        status='101'
      elif [[ -z "${origin}" && "${MOCK_ACCEPT_MISSING_ORIGIN:-0}" == '1' ]]; then
        status='101'
      else
        status='403'
      fi
      ;;
    *)
      printf 'mock curl: unexpected URL %s\n' "${url}" >&2
      return 94
      ;;
  esac

  if [[ -n "${header_file}" ]]; then
    {
      printf 'HTTP/1.1 %s OK\r\n' "${status}"
      if [[ "${url}" == "${DRAWPILE_WEB_CLIENT_URL}" && \
            "${MOCK_CLIENT_CSP_HEADER:-0}" == '1' ]]; then
        printf 'Content-Security-Policy: %s\r\n' "${MOCK_CLIENT_CSP}"
      fi
      printf '\r\n'
    } >"${header_file}"
  fi

  if [[ -n "${write_out}" ]]; then
    printf '%s' "${status}"
  fi
}
export -f curl

env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null
jq -e '
  (keys | sort) == ["group", "nonce", "username"] and
  .username == "aaaaaaaaaaaaaaaaaaaaaa" and
  .nonce == "1" and .group == "topomare-rockdev" and
  (has("password") | not) and (has("avatar") | not)
' "${MOCK_API_BODY_FILE}" >/dev/null || \
  fail 'live signer probe did not use the exact passwordless request contract'

expect_live_manifest_contract_failure() {
  local label="$1"
  local mutation="$2"
  local original_manifest="${MOCK_CLIENT_MANIFEST}"
  local candidate_manifest
  local candidate_digest
  local candidate_env="${TEST_DIR}/manifest-${label}.env"

  candidate_manifest="$(jq "${mutation}" <<<"${original_manifest}")"
  candidate_digest="$(printf '%s' "${candidate_manifest}" | sha256sum | awk '{print $1}')"
  write_env "${candidate_env}" DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 "${candidate_digest}"
  MOCK_CLIENT_MANIFEST="${candidate_manifest}"
  export MOCK_CLIENT_MANIFEST
  if env DRAWPILE_ENV_FILE="${candidate_env}" \
    "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
    fail "live validator accepted ${label} client manifest drift"
  fi
  MOCK_CLIENT_MANIFEST="${original_manifest}"
  export MOCK_CLIENT_MANIFEST
}

expect_live_manifest_contract_failure query_overrides \
  '.connectionPolicy.queryParameters = ["session", "host", "scheme", "path", "standalone"]'
expect_live_manifest_contract_failure query_cardinality \
  '.connectionPolicy.queryCardinality = "one-or-more"'
expect_live_manifest_contract_failure duplicate_query \
  '.connectionPolicy.duplicateQueryParameters = true'
expect_live_manifest_contract_failure fragment \
  '.connectionPolicy.fragmentAllowed = true'
expect_live_manifest_contract_failure standalone \
  '.connectionPolicy.standaloneAllowed = true'
expect_live_manifest_contract_failure weak_session_pattern \
  '.connectionPolicy.sessionPattern = "^.+$"'
expect_live_manifest_contract_failure server_alias_as_native_session \
  '.connectionPolicy.sessionPattern = "^topo-[0-9a-f]{19}$"'
expect_live_manifest_contract_failure foreign_websocket_origin \
  '.connectionPolicy.websocketOrigin = "configurable"'
expect_live_manifest_contract_failure alternate_websocket_path \
  '.connectionPolicy.websocketPath = "/attacker-controlled"'
expect_live_manifest_contract_failure alternate_websocket_session_parameter \
  '.connectionPolicy.websocketSessionParameter = "token"'
expect_live_manifest_contract_failure websocket_overrides \
  '.connectionPolicy.websocketOverridesAllowed = true'
expect_live_manifest_contract_failure expanded_connect_src \
  ".contentSecurityPolicy.connectSrc = [\"'self'\", \"wss://attacker.unit.invalid\"]"

MOCK_CLIENT_CSP="default-src 'self'; connect-src 'self' wss://attacker.unit.invalid"
export MOCK_CLIENT_CSP
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted a client response whose CSP connect-src permits another endpoint'
fi
MOCK_CLIENT_CSP="default-src 'self'; connect-src 'self'; object-src 'none'"
export MOCK_CLIENT_CSP

MOCK_CLIENT_CSP_HEADER=0
export MOCK_CLIENT_CSP_HEADER
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted a client response without a CSP header'
fi
MOCK_CLIENT_CSP_HEADER=1
export MOCK_CLIENT_CSP_HEADER

MOCK_CONTRACT_MISMATCH=1
export MOCK_CONTRACT_MISMATCH
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted a mismatched public signer contract'
fi
MOCK_CONTRACT_MISMATCH=0
export MOCK_CONTRACT_MISMATCH

MOCK_TAMPER_ARTIFACT=1
export MOCK_TAMPER_ARTIFACT
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted artifact bytes that differ from the complete manifest inventory'
fi
MOCK_TAMPER_ARTIFACT=0
export MOCK_TAMPER_ARTIFACT

MOCK_SIGNER_STATUS=200
export MOCK_SIGNER_STATUS
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted an unauthenticated signer response'
fi
MOCK_SIGNER_STATUS=401
export MOCK_SIGNER_STATUS

MOCK_FAIL_AUTH_PAGE=1
export MOCK_FAIL_AUTH_PAGE
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted a missing browser handoff page'
fi
MOCK_FAIL_AUTH_PAGE=0
export MOCK_FAIL_AUTH_PAGE

WRONG_DIGEST_ENV="${TEST_DIR}/wrong-digest.env"
write_env "${WRONG_DIGEST_ENV}" DRAWPILE_WEB_CLIENT_MANIFEST_SHA256 \
  '1111111111111111111111111111111111111111111111111111111111111111'
if env DRAWPILE_ENV_FILE="${WRONG_DIGEST_ENV}" "${TARGET_DIR}/scripts/validate.sh" >/dev/null 2>&1; then
  fail 'live validator accepted an unpinned client manifest'
fi

MOCK_PUBLIC_WS_STAGED=0
export MOCK_PUBLIC_WS_STAGED
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/configure-server.sh" >/dev/null 2>&1; then
  fail 'server configuration proceeded while the public WebSocket was reachable'
fi
MOCK_PUBLIC_WS_STAGED=1
export MOCK_PUBLIC_WS_STAGED

env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/configure-server.sh" >/dev/null
jq -e --arg key "${TEST_PUBLIC_KEY}" '
  .extauth == true and .extauthkey == $key and .extauthgroup == "topomare-rockdev" and
  .extauthfallback == false and .extauthmod == false and
  .extauthhost == false and .extauthbanexempt == false and
  .extauthghosts == false and .extauthweb == true and
  .extauthwebsession == false and .extauthwebhost == false and
  .extauthpersist == false and .extAuthAvatars == false and
  .allowGuests == false and .allowGuestHosts == false and
  .allowGuestWeb == false and .allowGuestWebSession == false and
  .allowGuestWebHosts == false and .customAvatars == false and
  .enableGhosts == false and .invites == false and .forceNsfm == false and
  .minimumProtocolVersion == "25.1" and
  .autoResetThreshold == 0 and .minimumAutoResetThreshold == 0 and
  (has("minimumAutoresetThreshold") | not) and
  .sessionSizeLimit == 536870912 and .idleTimeLimit == 0 and
  .allowIdleOverride == false and .unlistedHostPolicy == "" and
  .emptySessionLingerTime == 600 and .logpurgedays == 30
' "${MOCK_SERVER_BODY_FILE}" >/dev/null || \
  fail 'server configuration did not explicitly apply the complete normalized Drawpile 2.3.0 policy'
jq -e '. == {enabled: true, whitelist: []}' "${MOCK_WHITELIST_BODY_FILE}" >/dev/null || \
  fail 'server configuration did not keep the listing whitelist enabled and empty'
if grep -Fq -- "${TEST_ADMIN_PASSWORD}" "${MOCK_CURL_ARGUMENT_LOG}"; then
  fail 'administrator password leaked into curl arguments'
fi
while IFS= read -r config_path; do
  [[ ! -e "${config_path}" ]] || fail 'temporary curl credential file was not removed'
done <"${MOCK_CURL_CONFIG_LOG}"

docker() {
  if [[ "${1:-}" == 'compose' ]]; then
    if [[ " $* " == *' config --format json '* ]]; then
      /usr/bin/docker "$@"
    elif [[ " $* " == *' ps --services --status running '* ]]; then
      printf '%s\n' 'drawpile-srv'
    elif [[ " $* " == *' ps -q drawpile-srv '* ]]; then
      printf '%s\n' 'mock-drawpile-container'
    else
      printf 'mock docker: unexpected Compose arguments %s\n' "$*" >&2
      return 95
    fi
    return 0
  fi
  if [[ "${1:-}" == 'inspect' ]]; then
    case "$*" in
      *'{{.Config.Image}}'*) printf '%s\n' "${DRAWPILE_IMAGE}" ;;
      *'{{.Config.User}}'*) printf '%s\n' "${DRAWPILE_RUNTIME_UID}:${DRAWPILE_RUNTIME_GID}" ;;
      *'.HostConfig.PortBindings'*) printf '%s\n' '{}' ;;
      *'.NetworkSettings.Ports'*) printf '%s\n' '{"27750/tcp":null,"27751/tcp":null,"27780/tcp":null}' ;;
      *'.NetworkSettings.Networks'*) printf '%s\n' '{"topomare-drawpile-test_drawpile-internal":{"IPAddress":"172.29.0.2","IPPrefixLen":24,"Gateway":"","NetworkID":"mock-drawpile-network"}}' ;;
      *'{{json .Mounts}}'*) printf '[{"Type":"bind","Source":"%s","Destination":"/home/drawpile","RW":true}]\n' "${DRAWPILE_STATE_DIR}" ;;
      *'.HostConfig.CapDrop'*) printf '%s\n' '["ALL"]' ;;
      *'.HostConfig.SecurityOpt'*) printf '%s\n' '["no-new-privileges:true"]' ;;
      *) printf 'mock docker: unexpected inspect arguments %s\n' "$*" >&2; return 96 ;;
    esac
    return 0
  fi
  if [[ "${1:-}" == 'network' && "${2:-}" == 'inspect' ]]; then
    printf '%s\n' '[{"Driver":"bridge","Internal":true,"EnableIPv6":false,"Options":{"com.docker.network.bridge.name":"br-drawpile"},"IPAM":{"Config":[{"Subnet":"172.29.0.0/24","Gateway":"172.29.0.1"}]}}]'
    return 0
  fi
  if [[ "${1:-}" == 'exec' ]]; then
    case "$*" in
      *'/proc/net/route')
        printf '%s\n' \
          $'Iface\tDestination\tGateway\tFlags\tRefCnt\tUse\tMetric\tMask\tMTU\tWindow\tIRTT' \
          $'eth0\t00001DAC\t00000000\t0001\t0\t0\t0\t00FFFFFF\t0\t0\t0'
        ;;
      *'/proc/net/if_inet6')
        printf '%s\n' '00000000000000000000000000000001 01 80 10 80 lo'
        ;;
      *) printf 'mock docker: unexpected exec arguments %s\n' "$*" >&2; return 97 ;;
    esac
    return 0
  fi
  printf 'mock docker: unexpected arguments %s\n' "$*" >&2
  return 98
}
export -f docker

MOCK_PUBLIC_WS_STAGED=0
export MOCK_PUBLIC_WS_STAGED
env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/healthcheck.sh" >/dev/null

MOCK_INTERNAL_USERS=1
export MOCK_INTERNAL_USERS
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/healthcheck.sh" >/dev/null 2>&1; then
  fail 'health check accepted a Drawpile internal user account'
fi
MOCK_INTERNAL_USERS=0
export MOCK_INTERNAL_USERS

MOCK_ACCEPT_MISSING_ORIGIN=1
export MOCK_ACCEPT_MISSING_ORIGIN
if env DRAWPILE_ENV_FILE="${VALID_ENV}" "${TARGET_DIR}/scripts/healthcheck.sh" >/dev/null 2>&1; then
  fail 'health check accepted a public gateway that permits missing Origin'
fi

printf '%s\n' 'Drawpile external-auth deployment policy tests passed.'
