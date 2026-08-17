#!/usr/bin/env bash

export LC_ALL=C

media_retention_runtime_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

media_retention_die() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

media_retention_require_command() {
  command -v "$1" >/dev/null 2>&1 ||
    media_retention_die "required command is unavailable: $1"
}
