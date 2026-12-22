#!/usr/bin/env bash
# Remove local build output and logs. Never touches source, git hooks or .mythopus data.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

log() { printf '\033[2m[clean]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[clean]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/clean.sh [options]

  --dry-run    list what would be removed, remove nothing
  --all        also remove node_modules and webui/node_modules
  -h, --help   show this help
EOF
}

DRY=0
ALL=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY=1 ;;
    --all) ALL=1 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $arg (try --help)" ;;
  esac
done

[ -n "$ROOT" ] || die "could not resolve the repository root"

TARGETS=("$ROOT/webui/dist" "$ROOT/.run")
for file in "$ROOT"/*.log; do
  [ -e "$file" ] && TARGETS+=("$file")
done
if [ "$ALL" -eq 1 ]; then
  TARGETS+=("$ROOT/node_modules" "$ROOT/webui/node_modules")
fi

TOTAL_KB=0
for path in ${TARGETS[@]+"${TARGETS[@]}"}; do
  [ -e "$path" ] || continue
  case "$path" in
    "$ROOT"/*) ;;
    *) die "refusing to remove $path" ;;
  esac
  KB="$(du -sk "$path" 2>/dev/null | awk '{print $1}')"
  KB="${KB:-0}"
  TOTAL_KB=$((TOTAL_KB + KB))
  REL="${path#"$ROOT"/}"
  if [ "$DRY" -eq 1 ]; then
    log "would remove $REL"
  else
    rm -rf -- "$path" || die "could not remove $REL"
    log "removed $REL"
  fi
done

HUMAN="$(awk -v k="$TOTAL_KB" 'BEGIN {
  if (k >= 1048576) printf "%.1f GB", k / 1048576;
  else if (k >= 1024) printf "%.1f MB", k / 1024;
  else printf "%d KB", k
}')"

if [ "$TOTAL_KB" -eq 0 ]; then
  log "nothing to clean"
elif [ "$DRY" -eq 1 ]; then
  log "$HUMAN would be freed"
else
  log "$HUMAN freed"
fi
