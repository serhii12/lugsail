#!/bin/sh
# Makes a project from this template. It asks for what you leave out: ./init.sh my-app
set -eu

major=$(node --version 2>/dev/null | sed 's/^v\([0-9]*\).*/\1/')

if [ "${major:-0}" -lt 26 ]; then
  echo "This needs Node.js 26.15.1 or newer: https://nodejs.org" >&2
  exit 1
fi

exec node "$(dirname "$0")/scripts/init.ts" "$@"
