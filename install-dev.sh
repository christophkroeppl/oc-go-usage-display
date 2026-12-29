#!/usr/bin/env bash
# Install oc-go-usage-display from the latest successful develop dev-build.
# Downloads the stable `dev-tgz` artifact, sanity-checks the tarball, snapshots
# every OpenCode config path the installer can write (v1, v2 and legacy flat
# layouts), installs it via bun, and registers the plugin
# (existing toggles are preserved).
#
# There is no auto-restore: the snapshot path and the restore command are
# printed at the end, and on install failure before exiting non-zero.
#
# Usage:
#   ./install-dev.sh [--branch develop] [--workflow FILE] [--run-id ID]
#                    [--dir ./tmp-dev] [--force|--clean] [--dry-run]
#                    [--config-dir PATH] [--backup-dir PATH]
#                    [--sidebar=0/1 --statusline=0/1]
#
# Restore after testing:
#   scripts/dev-config-snapshot.sh restore --backup-dir <snapshot path>
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SNAPSHOT_SCRIPT="$SCRIPT_DIR/scripts/dev-config-snapshot.sh"
BRANCH="develop"
WORKFLOW="dev-build.yml"
RUN_ID=""
DIR="./tmp-dev"
ART="dev-tgz"
FORCE=0
CLEAN=0
DRY_RUN=0
BACKUP_DIR=""
CONFIG_DIR_ARG=""
KILO_CONFIG_DIR_ARG=""
TARGET_ARG=""
INIT_ARGS=()

usage() {
  cat <<'EOF'
Usage: install-dev.sh [options]

  --branch <name>        workflow branch to query (default: develop)
  --workflow <file>      limit run lookup to a workflow file (default: dev-build.yml)
  --run-id <id>          use a specific run id (skips run lookup)
  --dir <path>           download dir (default: ./tmp-dev)
  --force, --clean       allow/replace a non-empty download dir
  --dry-run              stop after download + tarball sanity check
  --target <host>        passthrough to oc-go-usage-display-init: opencode|opencode-v2|kilo|all.
                         Skips the host prompt; without it an interactive terminal
                         is asked which host(s) to install into.
  --sidebar=0/1          passthrough to oc-go-usage-display-init
  --statusline=0/1       passthrough to oc-go-usage-display-init
  --config-dir <path>    opencode config dir (default: $OPENCODE_CONFIG_DIR or $XDG_CONFIG_HOME/opencode or ~/.config/opencode)
  --kilo-config-dir <path>
                         kilo config dir (default: $KILO_CONFIG_DIR or $XDG_CONFIG_HOME/kilo or ~/.config/kilo)
  --backup-dir <path>    snapshot root (default: tmp oc-go-usage-display-backup)
  -h, --help             show this help

Restore after testing:
  scripts/dev-config-snapshot.sh restore --backup-dir <snapshot path>
EOF
}

# A flag value must hold something other than blanks and must not be the next
# flag, matching what the CLI itself accepts.
need_value() {
  [[ "$2" =~ [^[:space:]] && "$2" != --* ]] || { echo "error: $1 requires a value" >&2; exit 1; }
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --branch=*) need_value --branch "${1#*=}"; BRANCH="${1#*=}"; shift ;;
    --branch) need_value "$1" "${2:-}"; BRANCH="$2"; shift 2 ;;
    --workflow=*) need_value --workflow "${1#*=}"; WORKFLOW="${1#*=}"; shift ;;
    --workflow) need_value "$1" "${2:-}"; WORKFLOW="$2"; shift 2 ;;
    --run-id=*) need_value --run-id "${1#*=}"; RUN_ID="${1#*=}"; shift ;;
    --run-id) need_value "$1" "${2:-}"; RUN_ID="$2"; shift 2 ;;
    --dir=*) need_value --dir "${1#*=}"; DIR="${1#*=}"; shift ;;
    --dir) need_value "$1" "${2:-}"; DIR="$2"; shift 2 ;;
    --force) FORCE=1; shift ;;
    --clean) CLEAN=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --backup-dir=*) need_value --backup-dir "${1#*=}"; BACKUP_DIR="${1#*=}"; shift ;;
    --backup-dir)
      need_value "$1" "${2:-}"
      BACKUP_DIR="$2"
      shift 2
      ;;
    --config-dir=*) need_value --config-dir "${1#*=}"; CONFIG_DIR_ARG="${1#*=}"; shift ;;
    --config-dir)
      need_value "$1" "${2:-}"
      CONFIG_DIR_ARG="$2"
      shift 2
      ;;
    --kilo-config-dir=*) need_value --kilo-config-dir "${1#*=}"; KILO_CONFIG_DIR_ARG="${1#*=}"; shift ;;
    --kilo-config-dir)
      need_value "$1" "${2:-}"
      KILO_CONFIG_DIR_ARG="$2"
      shift 2
      ;;
    --sidebar=*|--statusline=*)
      need_value "${1%%=*}" "${1#*=}"
      INIT_ARGS+=("$1"); shift ;;
    --sidebar|--statusline)
      need_value "$1" "${2:-}"
      INIT_ARGS+=("$1=$2")
      shift 2
      ;;
    --target=*) need_value --target "${1#*=}"; TARGET_ARG="${1#*=}"; shift ;;
    --target)
      need_value "$1" "${2:-}"
      TARGET_ARG="$2"
      shift 2
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "error: unknown flag $1 (see --help)" >&2; exit 1 ;;
  esac
done

for cmd in gh bun; do
  command -v "$cmd" >/dev/null 2>&1 || { echo "error: $cmd is required" >&2; exit 1; }
done
gh auth status >/dev/null 2>&1 || {
  echo "error: gh is not authenticated (run gh auth login)" >&2
  exit 1
}
[[ -x "$SNAPSHOT_SCRIPT" ]] || {
  echo "error: missing snapshot script: $SNAPSHOT_SCRIPT" >&2
  exit 1
}

# `realpath -m` is GNU-only: BusyBox and BSD/macOS ship a realpath without it, so
# the fallback keys on the call failing, not on the command being absent. It
# resolves symlinks in whatever part of the path exists, as `-m` does.
resolve_abs() {
  local resolved
  # Captured, not streamed: BusyBox takes `-m` for a file, prints the real one
  # and only then fails.
  if resolved="$(realpath -m "$1" 2>/dev/null)"; then
    printf '%s\n' "$resolved"
    return
  fi
  # Through the environment, because `node` may be bun, whose `-e` numbers its
  # arguments differently.
  RESOLVE_ABS_PATH="$1" node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    let head = path.resolve(process.env.RESOLVE_ABS_PATH);
    const tail = [];
    for (;;) {
      try {
        console.log(path.join(fs.realpathSync(head), ...tail));
        break;
      } catch (error) {
        const parent = path.dirname(head);
        if (parent === head) throw error;
        tail.unshift(path.basename(head));
        head = parent;
      }
    }
  '
}

# Last line of defense for --clean/--force: never `rm -rf` a shared or
# system root. Complements the argument guards below.
assert_safe_clean_target() {
  local resolved="$1"
  local refused=("" "/" "//" "/tmp" "$(resolve_abs "${TMPDIR:-${TMP:-/tmp}}")")
  if [[ -n "${HOME:-}" ]]; then
    refused+=("$(resolve_abs "$HOME")")
  fi
  refused+=("$(resolve_abs ".")")
  for target in "${refused[@]}"; do
    if [[ "$resolved" == "$target" ]]; then
      echo "error: refusing to remove unsafe directory '$resolved' (choose a dedicated subdir like ./tmp-dev)" >&2
      exit 1
    fi
  done
}

RESOLVED_DIR="$(resolve_abs "$DIR")"

# Refuse destructive targets for --force/--clean (rm -rf safety).
if [[ -z "$RESOLVED_DIR" || "$RESOLVED_DIR" == "/" || "$RESOLVED_DIR" == "//" ]]; then
  echo "error: refusing unsafe --dir '$DIR'" >&2
  exit 1
fi
if [[ -n "${HOME:-}" && "$RESOLVED_DIR" == "$HOME" ]]; then
  echo "error: refusing --dir that is HOME ($HOME)" >&2
  exit 1
fi
if [[ "$RESOLVED_DIR" == "$(resolve_abs ".")" ]]; then
  echo "error: refusing --dir that is the current directory (use a subdir like ./tmp-dev)" >&2
  exit 1
fi

if [[ -d "$DIR" && -n "$(ls -A "$DIR" 2>/dev/null || true)" ]]; then
  if [[ "$CLEAN" == "1" || "$FORCE" == "1" ]]; then
    assert_safe_clean_target "$RESOLVED_DIR"
    echo "cleaning existing dir $DIR"
    rm -rf "$DIR"
  else
    echo "error: $DIR is not empty (use --force or --clean)" >&2
    exit 1
  fi
fi
mkdir -p "$DIR"

if [[ -z "$RUN_ID" ]]; then
  LIST_ARGS=(run list --branch "$BRANCH" --status success --limit 1 --json databaseId,headSha)
  if [[ -n "$WORKFLOW" ]]; then
    LIST_ARGS+=(--workflow "$WORKFLOW")
  fi
  RUN_JSON="$(gh "${LIST_ARGS[@]}")"
  PARSED="$(printf '%s' "$RUN_JSON" | node -e '
    let data = "";
    process.stdin.on("data", (chunk) => { data += chunk; });
    process.stdin.on("end", () => {
      try {
        const runs = JSON.parse(data);
        if (Array.isArray(runs) && runs.length > 0) {
          console.log(`${runs[0].databaseId} ${runs[0].headSha ?? ""}`);
        }
      } catch {
        console.error("error: cannot parse run list JSON");
        process.exit(1);
      }
    });
  ')"
  RUN_ID="${PARSED%% *}"
  HEAD_SHA="${PARSED#* }"
  if [[ -z "$RUN_ID" ]]; then
    echo "error: no successful run found on $BRANCH for $WORKFLOW" >&2
    echo "hint: the $BRANCH dev-build workflow must have completed successfully" >&2
    exit 1
  fi
  echo "using run $RUN_ID (branch $BRANCH, sha ${HEAD_SHA:-unknown})"
fi

if ! gh run download "$RUN_ID" -n "$ART" -D "$DIR"; then
  echo "error: artifact $ART is missing from run $RUN_ID" >&2
  echo "hint: the $BRANCH dev-build workflow must have completed successfully" >&2
  exit 1
fi

shopt -s nullglob
TARBALLS=("$DIR"/*.tgz)
shopt -u nullglob
if [[ "${#TARBALLS[@]}" -ne 1 ]]; then
  echo "error: expected exactly one *.tgz in $DIR, found ${#TARBALLS[@]}" >&2
  exit 1
fi
# Absolute, because the install below runs from the script's own directory.
TARBALL="$(resolve_abs "${TARBALLS[0]}")"
echo "tarball: $TARBALL"

TARBALL_LIST="$(tar -tzf "$TARBALL")"
for entry in "package/dist/index.js" "package/bin/oc-go-usage-display-init.js"; do
  grep -Fxq "$entry" <<<"$TARBALL_LIST" || {
    echo "error: tarball missing $entry" >&2
    exit 1
  }
done
echo "tarball contents OK"

if [[ "$DRY_RUN" == "1" ]]; then
  echo "dry-run: stopping after download (run $RUN_ID -> $TARBALL)"
  exit 0
fi

# The snapshot runs in the caller's directory and the install in the script's, so
# a relative config dir would name two different places: the snapshot would not
# cover the files the install changes. Pin every one before either runs.
if [[ -n "$CONFIG_DIR_ARG" ]]; then CONFIG_DIR_ARG="$(resolve_abs "$CONFIG_DIR_ARG")"; fi
if [[ -n "$KILO_CONFIG_DIR_ARG" ]]; then KILO_CONFIG_DIR_ARG="$(resolve_abs "$KILO_CONFIG_DIR_ARG")"; fi
for var in OPENCODE_CONFIG_DIR KILO_CONFIG_DIR XDG_CONFIG_HOME; do
  if [[ -n "${!var:-}" ]]; then export "$var=$(resolve_abs "${!var}")"; fi
done

if [[ -n "$KILO_CONFIG_DIR_ARG" ]]; then
  RESOLVED_KILO_DIR="$KILO_CONFIG_DIR_ARG"
elif [[ -n "${KILO_CONFIG_DIR:-}" ]]; then
  RESOLVED_KILO_DIR="$KILO_CONFIG_DIR"
elif [[ -n "${XDG_CONFIG_HOME:-}" ]]; then
  RESOLVED_KILO_DIR="${XDG_CONFIG_HOME:-}/kilo"
else
  RESOLVED_KILO_DIR="${HOME:-}/.config/kilo"
fi

CONFIG_FORWARD=()
if [[ -n "$CONFIG_DIR_ARG" ]]; then
  CONFIG_FORWARD=(--config-dir "$CONFIG_DIR_ARG")
fi
KILO_CONFIG_FORWARD=()
if [[ -n "$KILO_CONFIG_DIR_ARG" ]]; then
  KILO_CONFIG_FORWARD=(--kilo-config-dir "$KILO_CONFIG_DIR_ARG")
fi
SNAPSHOT_KILO_FORWARD=(--kilo-config-dir "$RESOLVED_KILO_DIR")
TARGET_FORWARD=()
if [[ -n "$TARGET_ARG" ]]; then
  TARGET_FORWARD=(--target "$TARGET_ARG")
fi
BACKUP_FORWARD=()
if [[ -n "$BACKUP_DIR" ]]; then
  BACKUP_FORWARD=(--backup-dir "$BACKUP_DIR")
fi

# Fail closed: abort before any mutation if the snapshot cannot be taken.
SNAPSHOT_DIR=""
if ! SNAPSHOT_DIR="$("$SNAPSHOT_SCRIPT" save ${CONFIG_FORWARD[@]+"${CONFIG_FORWARD[@]}"} "${SNAPSHOT_KILO_FORWARD[@]}" ${BACKUP_FORWARD[@]+"${BACKUP_FORWARD[@]}"})"; then
  echo "error: config snapshot failed, refusing to install (nothing was changed)" >&2
  exit 1
fi
echo "config snapshot: $SNAPSHOT_DIR"

print_reminder() {
  # %q keeps the commands copy-pasteable when a path holds spaces.
  local restore_cmd fallback_cmd
  restore_cmd="$(printf '%q restore --backup-dir %q' "$SNAPSHOT_SCRIPT" "$SNAPSHOT_DIR")"
  fallback_cmd="bunx -p oc-go-usage-display@latest oc-go-usage-display-init --copy"
  if [[ -n "$CONFIG_DIR_ARG" ]]; then
    restore_cmd+="$(printf ' --config-dir %q' "$CONFIG_DIR_ARG")"
    fallback_cmd+="$(printf ' --config-dir %q' "$CONFIG_DIR_ARG")"
  fi
  restore_cmd+="$(printf ' --kilo-config-dir %q' "$RESOLVED_KILO_DIR")"
  if [[ -n "$KILO_CONFIG_DIR_ARG" ]]; then
    fallback_cmd+="$(printf ' --kilo-config-dir %q' "$KILO_CONFIG_DIR_ARG")"
  fi
  printf '\n%s\n' "----------------------------------------------------------------"
  echo "To restore your previous OpenCode config:"
  echo "  $restore_cmd"
  echo "To return to the published version instead:"
  echo "  $fallback_cmd"
  printf '%s\n\n' "----------------------------------------------------------------"
}

install_dev() {
  (
    cd "$SCRIPT_DIR" || exit 1
    # Peer resolution is irrelevant here: `bin/*` imports only node builtins and
    # this install exists solely to put the CLI on PATH. The flags are kept
    # because the conflict is real, not legacy: the package pins the `solid-js`
    # peer exactly (1.9.12) while this repo's devDependency resolves to a newer
    # 1.9.x, which aborts a strict install. `--no-save` keeps package.json and
    # bun.lock untouched, so a dev install leaves no trace in the checkout.
    bun install --no-save --legacy-peer-deps "file:$(resolve_abs "$TARBALL")" || exit 1

    # Invoke the installed CLI by path. `bunx --no-install <name>` resolves THIS
    # repo's bin of the same name (the root package.json declares it), so it
    # would install the local dist/ and silently ignore the downloaded artifact
    # -- exactly what a dev install must not do. Called by path, the CLI
    # derives its own package root and copies the tarball's bundles.
    local pkg_dir="$SCRIPT_DIR/node_modules/$(bun -e 'console.log(require("./package.json").name)')"
    local bin_dir="$pkg_dir/bin"
    if [[ ! -f "$bin_dir/oc-go-usage-display-init.js" ]]; then
      echo "error: dev package was not installed at $pkg_dir" >&2
      exit 1
    fi
    echo "installing from: $pkg_dir"
    node "$bin_dir/oc-go-usage-display-init.js" --copy ${TARGET_FORWARD[@]+"${TARGET_FORWARD[@]}"} ${INIT_ARGS[@]+"${INIT_ARGS[@]}"} ${CONFIG_FORWARD[@]+"${CONFIG_FORWARD[@]}"} ${KILO_CONFIG_FORWARD[@]+"${KILO_CONFIG_FORWARD[@]}"} || exit 1
    node "$bin_dir/oc-go-usage-display-show.js" --json ${CONFIG_FORWARD[@]+"${CONFIG_FORWARD[@]}"} ${KILO_CONFIG_FORWARD[@]+"${KILO_CONFIG_FORWARD[@]}"} \
      || echo "warning: show --json failed (best-effort)"
    node "$bin_dir/oc-go-usage-display-status.js" ${CONFIG_FORWARD[@]+"${CONFIG_FORWARD[@]}"} ${KILO_CONFIG_FORWARD[@]+"${KILO_CONFIG_FORWARD[@]}"} \
      || echo "warning: status failed (best-effort)"
  )
}

install_rc=0
install_dev || install_rc=$?
if [[ "$install_rc" -ne 0 ]]; then
  echo "error: dev install failed after the config snapshot was taken" >&2
  print_reminder >&2
  exit 1
fi

print_reminder
echo "restart opencode to pick up plugin changes"
