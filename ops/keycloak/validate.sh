#!/usr/bin/env bash
set -euo pipefail

keycloak_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

node "${keycloak_dir}/validate-realm.mjs"
node "${keycloak_dir}/test/keycloak-config.test.mjs"
