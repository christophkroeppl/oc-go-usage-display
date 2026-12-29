#!/usr/bin/env bash
# Snapshot/restore the OpenCode config paths mutated by a dev install.
# save writes <backup-dir>/<timestamp>/{manifest,files/<rel>...} and prints
# the absolute snapshot dir (only stdout line); restore replays present (copy
# back with original type/mode) / absent (delete if created since).
# Default backup root: ${TMPDIR:-/tmp}/oc-go-usage-display-backup.
set -euo pipefail
RELS=(
  "opencode.jsonc" "opencode.json" "tui.json" "cli.json"
  "plugins/oc-go-usage-display.ts" "plugins/oc-go-usage-display.tsx"
  "plugins/oc-go-usage-display-v1/oc-go-usage-display.ts" "plugins/oc-go-usage-display-v1/oc-go-usage-display.tsx"
  "plugins/oc-go-usage-display.v2.ts" "plugins/oc-go-usage-display.v2.tui.ts"
  "plugins/oc-go-usage-display/index.ts" "plugins/oc-go-usage-display/tui.ts"
  "oc-go-usage-display.json" "oc-go-usage-display-cache.json"
)
KILO_RELS=(
  "kilo.json" "tui.json"
  "plugins/oc-go-usage-display.kilo.ts" "plugins/oc-go-usage-display.kilo.tsx"
  "oc-go-usage-display.json" "oc-go-usage-display-cache.json"
)
MODE="${1:-}"; shift || true
BACKUP_DIR=""; CONFIG_DIR_ARG=""; KILO_CONFIG_DIR_ARG=""
usage() {
  cat <<'EOF'
Usage:
  dev-config-snapshot.sh save    --config-dir <dir> [--backup-dir <dir>]
  dev-config-snapshot.sh restore --backup-dir <dir> [--config-dir <dir>]
  (--snapshot <dir> aliases --backup-dir in both modes)

  --config-dir <dir>  default: $OPENCODE_CONFIG_DIR or $XDG_CONFIG_HOME/opencode or ~/.config/opencode
  --kilo-config-dir <dir>
                      kilo config root; kilo paths are snapshotted when this is given
                      (default: $KILO_CONFIG_DIR when set, otherwise kilo paths are skipped)
  --backup-dir <dir>  save: snapshot root (default ${TMPDIR:-/tmp}/oc-go-usage-display-backup)
                      restore: the snapshot dir printed by save
EOF
}
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
log() { printf '[snapshot] %s\n' "$*" >&2; }

abspath() {
  case "$1" in /*) printf '%s\n' "$1" ;; *) printf '%s/%s\n' "${PWD:-$(pwd)}" "$1" ;; esac
}
take_arg() { [[ $# -ge 2 && "$2" =~ [^[:space:]] && "$2" != -* ]] || die "$1 requires a value"; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --backup-dir=*|--snapshot=*) [[ "${1#*=}" =~ [^[:space:]] ]] || die "$1 requires a value"; BACKUP_DIR="${1#*=}"; shift ;;
    --backup-dir|--snapshot) take_arg "$1" "${2:-}"; BACKUP_DIR="$2"; shift 2 ;;
    --config-dir=*) [[ "${1#*=}" =~ [^[:space:]] ]] || die "$1 requires a value"; CONFIG_DIR_ARG="${1#*=}"; shift ;;
    --config-dir) take_arg "$1" "${2:-}"; CONFIG_DIR_ARG="$2"; shift 2 ;;
    --kilo-config-dir=*) [[ "${1#*=}" =~ [^[:space:]] ]] || die "$1 requires a value"; KILO_CONFIG_DIR_ARG="${1#*=}"; shift ;;
    --kilo-config-dir) take_arg "$1" "${2:-}"; KILO_CONFIG_DIR_ARG="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown flag '$1' (see --help)" ;;
  esac
done
[[ "$MODE" == "save" || "$MODE" == "restore" ]] || case "$MODE" in
  -h|--help) usage; exit 0 ;;
  *) die "expected mode 'save' or 'restore', got '${MODE:-none}' (see --help)" ;;
esac

if [[ -n "$CONFIG_DIR_ARG" ]]; then CONFIG_DIR="$CONFIG_DIR_ARG"
elif [[ -n "${OPENCODE_CONFIG_DIR:-}" ]]; then CONFIG_DIR="$OPENCODE_CONFIG_DIR"
elif [[ -n "${XDG_CONFIG_HOME:-}" ]]; then CONFIG_DIR="${XDG_CONFIG_HOME:-}/opencode"
else CONFIG_DIR="${HOME:-}/.config/opencode"; fi
CONFIG_ABS="$(abspath "$CONFIG_DIR")"
case "$CONFIG_ABS" in ""|/|//) die "refusing unsafe config dir '$CONFIG_DIR'" ;; esac

KILO_INCLUDED=0
KILO_CONFIG_ABS=""
if [[ -n "$KILO_CONFIG_DIR_ARG" ]]; then
  KILO_INCLUDED=1; KILO_CONFIG_ABS="$(abspath "$KILO_CONFIG_DIR_ARG")"
elif [[ -n "${KILO_CONFIG_DIR:-}" ]]; then
  KILO_INCLUDED=1; KILO_CONFIG_ABS="$(abspath "$KILO_CONFIG_DIR")"
fi
if [[ "$KILO_INCLUDED" == "1" ]]; then
  case "$KILO_CONFIG_ABS" in ""|/|//) die "refusing unsafe kilo config dir '$KILO_CONFIG_ABS'" ;; esac
  [[ "$KILO_CONFIG_ABS" != "$CONFIG_ABS" ]] || die "kilo config dir must differ from config dir"
fi

if [[ "$MODE" == "save" ]]; then
  BACKUP_DEFAULT=0
  if [[ -z "$BACKUP_DIR" ]]; then
    BACKUP_DEFAULT=1
    BACKUP_DIR="${TMPDIR:-/tmp}/oc-go-usage-display-backup"
  fi
  BACKUP_ABS="$(abspath "$BACKUP_DIR")"
  case "$BACKUP_ABS" in ""|/|//) die "refusing unsafe backup dir '$BACKUP_DIR'" ;; esac
  [[ "$BACKUP_ABS" != "$CONFIG_ABS" ]] || die "backup dir must differ from config dir"
  [[ "$BACKUP_ABS" != "$KILO_CONFIG_ABS" ]] || die "backup dir must differ from kilo config dir"
  # The snapshot can hold the credentials file, and the default root sits in a
  # shared /tmp under a fixed name: keep everything private to this user, and
  # never write through a root someone else planted there.
  umask 077
  mkdir -p "$BACKUP_ABS"
  [[ -O "$BACKUP_ABS" ]] || die "backup dir is not owned by you: $BACKUP_ABS"
  if [[ "$BACKUP_DEFAULT" == "1" ]]; then
    [[ ! -L "$BACKUP_ABS" ]] || die "refusing symlinked default backup dir: $BACKUP_ABS"
    chmod 700 "$BACKUP_ABS"
  fi
  SNAPSHOT="$BACKUP_ABS/$(date +%Y%m%d-%H%M%S)-$$"
  mkdir "$SNAPSHOT"
  mkdir "$SNAPSHOT/files"
  : > "$SNAPSHOT/manifest"
  ENTRIES=("${RELS[@]}")
  if [[ "$KILO_INCLUDED" == "1" ]]; then
    for krel in "${KILO_RELS[@]}"; do ENTRIES+=("kilo/$krel"); done
  fi
  present=0; absent=0
  for rel in "${ENTRIES[@]}"; do
    if [[ "$rel" == kilo/* ]]; then src="$KILO_CONFIG_ABS/${rel#kilo/}"
    else src="$CONFIG_ABS/$rel"; fi
    if [[ -L "$src" ]]; then kind=link
    elif [[ -f "$src" ]]; then kind=file
    else kind=missing; fi
    if [[ "$kind" == "missing" ]]; then
      printf 'absent\t%s\n' "$rel" >> "$SNAPSHOT/manifest"
      absent=$((absent + 1))
      continue
    fi
    mkdir -p "$SNAPSHOT/files/$(dirname "$rel")"
    if [[ "$kind" == "link" ]]; then cp -a "$src" "$SNAPSHOT/files/$rel"
    else cp -p "$src" "$SNAPSHOT/files/$rel"; fi
    printf 'present\t%s\n' "$rel" >> "$SNAPSHOT/manifest"
    present=$((present + 1))
  done
  log "config dir: $CONFIG_ABS"
  log "snapshot complete: $present present, $absent absent -> $SNAPSHOT"
  printf '%s\n' "$SNAPSHOT"
  exit 0
fi
[[ -n "$BACKUP_DIR" ]] || die "restore requires --backup-dir <snapshot dir>"
SNAPSHOT="$(abspath "$BACKUP_DIR")"
[[ -f "$SNAPSHOT/manifest" ]] || die "manifest not found: $SNAPSHOT/manifest"
replace_target() {
  if [[ -L "$1" || -f "$1" ]]; then rm -f "$1"
  elif [[ -e "$1" ]]; then die "refusing to replace non-file: $1"; fi
  mkdir -p "$(dirname "$1")"
}
restored=0; removed=0; noop=0
MANIFEST_RELS=()
while IFS=$'\t' read -r state mrel; do
  [[ -n "$mrel" ]] || continue
  MANIFEST_RELS+=("$mrel")
  case "$mrel" in /*|*..*) die "unsafe path in manifest: $mrel" ;; esac
  if [[ "$mrel" == kilo/* ]]; then
    [[ "$KILO_INCLUDED" == "1" ]] || die "snapshot contains kilo entries; pass --kilo-config-dir (or set KILO_CONFIG_DIR) to restore them"
    root_abs="$KILO_CONFIG_ABS"; rel="${mrel#kilo/}"
  else
    root_abs="$CONFIG_ABS"; rel="$mrel"
  fi
  case "$rel" in /*|*..*) die "unsafe path in manifest: $mrel" ;; esac
  target="$root_abs/$rel"
  if [[ "$state" == "present" ]]; then
    payload="$SNAPSHOT/files/$mrel"
    [[ -L "$payload" || -f "$payload" ]] || die "missing snapshot payload for $rel"
    replace_target "$target"
    if [[ -L "$payload" ]]; then
      cp -a "$payload" "$target"; log "restored symlink $mrel -> $(readlink "$target")"
    else
      cp -p "$payload" "$target"; log "restored file $mrel"
    fi
    restored=$((restored + 1))
  elif [[ "$state" == "absent" ]]; then
    if [[ -L "$target" || -f "$target" ]]; then
      rm -f "$target"
      [[ "$rel" == plugins/*/* ]] && rmdir -- "$root_abs/$(dirname "$rel")" 2>/dev/null || true
      [[ "$rel" == plugins/* ]] && rmdir -- "$root_abs/plugins" 2>/dev/null || true
      log "removed created path $mrel"
      removed=$((removed + 1))
    else
      noop=$((noop + 1))
    fi
  else
    die "unknown manifest state '$state' for $rel"
  fi
done < "$SNAPSHOT/manifest"
in_manifest() {
  local needle="$1" known
  for known in "${MANIFEST_RELS[@]}"; do
    [[ "$known" == "$needle" ]] && return 0
  done
  return 1
}
for known_rel in "${RELS[@]}"; do
  if ! in_manifest "$known_rel"; then
    if [[ -L "$CONFIG_ABS/$known_rel" || -f "$CONFIG_ABS/$known_rel" ]]; then
      log "warning: $known_rel exists but is not in the snapshot manifest; leaving it untouched"
    fi
  fi
done
if [[ "$KILO_INCLUDED" == "1" ]]; then
  for known_rel in "${KILO_RELS[@]}"; do
    if ! in_manifest "kilo/$known_rel"; then
      if [[ -L "$KILO_CONFIG_ABS/$known_rel" || -f "$KILO_CONFIG_ABS/$known_rel" ]]; then
        log "warning: kilo/$known_rel exists but is not in the snapshot manifest; leaving it untouched"
      fi
    fi
  done
fi
log "config dir: $CONFIG_ABS"
if [[ "$KILO_INCLUDED" == "1" ]]; then log "kilo config dir: $KILO_CONFIG_ABS"; fi
log "restore complete: $restored restored, $removed removed, $noop untouched"
