#!/usr/bin/env bash
# Static checks only: oxlint plus TypeScript for the backend and the web UI.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

log() { printf '\033[2m[check]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[check]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/check.sh [options]

  --lint-only    run oxlint only
  --types-only   run tsc only
  -h, --help     show this help
EOF
}

LINT=1
TYPES=1
for arg in "$@"; do
  case "$arg" in
    --lint-only) TYPES=0 ;;
    --types-only) LINT=0 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $arg (try --help)" ;;
  esac
done

[ -d "$ROOT/node_modules" ] || die "backend dependencies missing — run ./scripts/setup.sh"
if [ "$TYPES" -eq 1 ] && [ ! -d "$ROOT/webui/node_modules" ]; then
  die "web UI dependencies missing — run ./scripts/setup.sh"
fi

START=$SECONDS

if [ "$LINT" -eq 1 ]; then
  log "linting…"
  npm run lint || die "lint failed"
fi

if [ "$TYPES" -eq 1 ]; then
  log "typechecking…"
  npm run typecheck || die "typecheck failed"
fi

log "passed in $((SECONDS - START))s"
