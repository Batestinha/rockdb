#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if (( $# != 0 )); then
  printf 'usage: TOPOMARE_NATIVE_INTEGRATION_SCRIPT=/absolute/path %s\n' \
    "${0##*/}" >&2
  exit 64
fi

runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
repository_root="$(cd -- "${runtime_dir}/../.." && pwd)"
native_integration_script="${TOPOMARE_NATIVE_INTEGRATION_SCRIPT:?set the real-native integration script path}"
known_answer_file="${repository_root}/services/drawpile-command-agent/test/fixtures/native-contract-known-answer.json"
known_answer_generator="${repository_root}/services/drawpile-command-agent/dist/write-native-known-answer.js"

[[ "${native_integration_script}" == /* && \
   -f "${native_integration_script}" && -x "${native_integration_script}" && \
   ! -L "${native_integration_script}" && \
   "${native_integration_script##*/}" == 'native-durability.integration.sh' ]] || {
  printf '%s\n' \
    'real-native integration script must be the absolute executable non-symlink native-durability.integration.sh' >&2
  exit 64
}

npm --prefix "${repository_root}" \
  run build --workspace @topomare/drawpile-command-agent >/dev/null
[[ -f "${known_answer_generator}" && ! -L "${known_answer_generator}" ]] || {
  printf 'outer known-answer generator was not built safely\n' >&2
  exit 70
}

checked_known_answer="$(<"${known_answer_file}")"
generated_known_answer="$(node "${known_answer_generator}")"
[[ "${generated_known_answer}" == "${checked_known_answer}" ]] || {
  printf 'checked native known answer differs from the outer generator\n' >&2
  exit 70
}

TOPOMARE_NATIVE_KNOWN_ANSWER_FILE="${known_answer_file}" \
TOPOMARE_NATIVE_KNOWN_ANSWER_GENERATOR="${known_answer_generator}" \
  "${native_integration_script}"

printf '%s\n' \
  'Outer generated probe/provision/route envelopes passed the real-native durability gate.'
