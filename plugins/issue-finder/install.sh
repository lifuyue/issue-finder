#!/bin/sh
# The package must stay in this directory after installation.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
prefix=${ISSUE_FINDER_PLUGIN_DIR:-"$HOME/.local/share/issue-finder/codex"}
for arg in "$@"; do
    case "$arg" in
        -h|--help)
            echo "Usage: install.sh [--debug] [--state-dir PATH]"
            echo "Set ISSUE_FINDER_PLUGIN_DIR, CODEX_BIN or CODEX_HOME to override local defaults."
            exit 0 ;;
    esac
done
python3 "$here/build.py" "$@" --dest "$prefix"
exec "$prefix/register.sh"
