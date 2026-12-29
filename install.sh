#!/usr/bin/env bash
# Install oc-go-usage-display from this repo (local, no network required).
# Copies dist/plugins/* (bundled, self-contained) into the opencode config
# dir ($OPENCODE_CONFIG_DIR / $XDG_CONFIG_HOME/opencode / ~/.config/opencode)
# and registers the opencode.jsonc + tui.json entries (toggles preserved).
# When any of the six bundles is missing, or older than src/ in a source
# checkout, the bundles are rebuilt automatically (`bun run build`); a
# tarball install without a buildable tree uses the shipped bundles as-is.
#
# Usage:
#   ./install.sh                  # copy (default, self-contained; preferred for prod)
#   ./install.sh --symlink        # symlink (dev-only; run `bun run build` after
#                                 # source edits so dist/plugins/* stays current)
#   ./install.sh --sidebar=0 --statusline=1
#   ./install.sh --target kilo    # skip the host question below
#
# Without --target/--config-dir an interactive terminal is asked which host(s)
# to install into (a host with no binary on PATH is struck through and left out
# of the default); piped or CI runs install every host without prompting. Any
# other argument is rejected by the CLI rather than forwarded.
#
# Secrets are never touched. Restart opencode afterwards.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "error: node is required" >&2
  exit 1
fi

for arg in "$@"; do
  if [[ "$arg" =~ ^[[:space:]]*$ ]]; then
    echo "error: empty value (arguments must not be empty)" >&2
    exit 1
  fi
  if [[ "$arg" == --*=* ]]; then
    value="${arg#*=}"
    if [[ "$value" =~ ^[[:space:]]*$ ]]; then
      echo "error: empty value for ${arg%%=*} (see --help)" >&2
      exit 1
    fi
  fi
done

BUNDLES=(
  "$REPO_DIR/dist/plugins/oc-go-usage-display.ts"
  "$REPO_DIR/dist/plugins/oc-go-usage-display.tsx"
  "$REPO_DIR/dist/plugins/oc-go-usage-display.kilo.ts"
  "$REPO_DIR/dist/plugins/oc-go-usage-display.kilo.tsx"
  "$REPO_DIR/dist/plugins/oc-go-usage-display.v2.ts"
  "$REPO_DIR/dist/plugins/oc-go-usage-display.v2.tui.ts"
)
NEED_BUILD=0
MISSING=0
for bundle in "${BUNDLES[@]}"; do
  if [[ ! -f "$bundle" ]]; then
    NEED_BUILD=1
    MISSING=1
  fi
done
if [[ -d "$REPO_DIR/src" && "$MISSING" == "0" ]]; then
  while IFS= read -r src_file; do
    for bundle in "${BUNDLES[@]}"; do
      if [[ "$src_file" -nt "$bundle" ]]; then
        NEED_BUILD=1
        break 2
      fi
    done
  done < <(find "$REPO_DIR/src" -type f -print)
fi
if [[ "$NEED_BUILD" == "1" ]]; then
  if [[ -f "$REPO_DIR/package.json" && -f "$REPO_DIR/tsconfig.json" && -f "$REPO_DIR/src/index.ts" ]]; then
    if ! command -v bun >/dev/null 2>&1; then
      echo "error: bun is required to build the bundles (https://bun.sh)" >&2
      exit 1
    fi
    echo "dist/plugins/* missing or stale; building local bundles (bun run build)" >&2
    if ! (cd "$REPO_DIR" && bun run build); then
      echo "error: bun run build failed; run 'bun install' in $REPO_DIR and retry" >&2
      exit 1
    fi
  elif [[ "$MISSING" == "1" ]]; then
    echo "error: dist/plugins/* missing and $REPO_DIR does not look like the source repo" >&2
    echo "hint: run 'bun run build' in the source repo first, or install the published package" >&2
    exit 1
  fi
fi

node "$REPO_DIR/bin/oc-go-usage-display-init.js" --repo "$REPO_DIR" "$@"

echo "restart opencode to pick up plugin changes"
