#!/bin/sh
# Run from a source checkout. No plugin registration, user config or daemon.
set -eu
if [ -n "${PANEL_LAB_PACKAGE:-}" ]; then
    PANEL_LAB_PACKAGE=$(cd "$PANEL_LAB_PACKAGE" && pwd -P)
    export PANEL_LAB_PACKAGE
fi
cd "$(dirname "$0")/../.."
if [ -z "${PANEL_LAB_PACKAGE:-}" ]; then
    export CARGO_TARGET_DIR="$PWD/target"
    cargo build --locked --bin issue-finder
fi
cd plugins/issue-finder/app
if [ ! -x node_modules/.bin/vite ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
    npm ci --no-audit --no-fund
fi
if [ -z "${PANEL_LAB_PACKAGE:-}" ]; then
    npm run build
fi
exec npm run lab -- "$@"
