#!/bin/sh
# Included in the built marketplace. Keep the directory in place after registering.
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ ! -x "$root/plugins/issue-finder/bin/issue-finder" ] || [ ! -f "$root/.agents/plugins/marketplace.json" ]; then
    echo "Use install.sh from source, or register.sh inside the built marketplace." >&2
    exit 1
fi

codex_bin=${CODEX_BIN:-}
if [ -z "$codex_bin" ]; then
    for candidate in codex \
        /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex \
        /Applications/Codex.app/Contents/Resources/codex \
        /Applications/ChatGPT.app/Contents/Resources/codex; do
        if command -v "$candidate" >/dev/null 2>&1; then
            codex_bin=$candidate
            break
        fi
    done
fi
if [ -z "$codex_bin" ]; then
    echo "Codex CLI not found. Set CODEX_BIN to its executable." >&2
    exit 1
fi
"$codex_bin" plugin marketplace add "$root" --json
"$codex_bin" plugin add issue-finder@issue-finder-local --json
"$codex_bin" plugin list -m issue-finder-local --json
