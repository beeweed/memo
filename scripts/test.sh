#!/usr/bin/env bash
# Run the test suite, or one area of it.
#   ./scripts/test.sh            full suite (same globs as `npm test`)
#   ./scripts/test.sh tools mcp  only those areas
#   ./scripts/test.sh --list     show the available areas
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

log() { printf '\033[2m[test]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[test]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/test.sh [options] [area…]

  area          src/<area>, webui/src/<area>, or a path/glob containing *.test.ts
  --list        list the areas that contain tests
  --watch       keep running and re-run on change
  -h, --help    show this help
EOF
}

WATCH=0
AREAS=()
for arg in "$@"; do
  case "$arg" in
    --list) LIST=1 ;;
    --watch) WATCH=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) die "unknown option: $arg (try --help)" ;;
    *) AREAS+=("$arg") ;;
  esac
done

has_tests() {
  [ -n "$(find "$1" -name '*.test.ts' -print -quit 2>/dev/null)" ]
}

if [ "${LIST:-0}" -eq 1 ]; then
  for dir in "$ROOT"/src/*/ "$ROOT"/webui/src/*/; do
    [ -d "$dir" ] || continue
    has_tests "$dir" || continue
    printf '  %s\n' "$(basename "$dir")"
  done
  printf '  webui\n'
  exit 0
fi

[ -d "$ROOT/node_modules" ] || die "dependencies missing — run ./scripts/setup.sh"

if [ "${#AREAS[@]}" -eq 0 ]; then
  log "running the full suite"
  exec npm test
fi

PATTERNS=()
for area in "${AREAS[@]}"; do
  case "$area" in
    *"*"*|*.ts) PATTERNS+=("$area") ;;
    webui) PATTERNS+=("webui/src/**/*.test.ts") ;;
    *)
      if [ -d "$ROOT/src/$area" ] && has_tests "$ROOT/src/$area"; then
        PATTERNS+=("src/$area/**/*.test.ts")
      elif [ -d "$ROOT/webui/src/$area" ] && has_tests "$ROOT/webui/src/$area"; then
        PATTERNS+=("webui/src/$area/**/*.test.ts")
      elif [ -d "$ROOT/$area" ] && has_tests "$ROOT/$area"; then
        PATTERNS+=("$area/**/*.test.ts")
      else
        die "no tests found for '$area' (try --list)"
      fi
      ;;
  esac
done

log "running ${PATTERNS[*]}"
if [ "$WATCH" -eq 1 ]; then
  exec npx tsx --test --watch "${PATTERNS[@]}"
fi
exec npx tsx --test "${PATTERNS[@]}"
