#!/usr/bin/env bash
# Full verification gate: lint → typecheck → tests → web UI build.
# This is the local equivalent of the shipping checklist.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

log() { printf '\033[2m[verify]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[verify]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/run-full-test.sh [options]

  --no-lint        skip oxlint
  --no-typecheck   skip tsc (backend and web UI)
  --no-tests       skip the test suite
  --no-build       skip the production web UI build
  -h, --help       show this help

Every enabled step runs even when an earlier one fails, then the script
exits non-zero if any step failed.
EOF
}

RUN_LINT=1
RUN_TYPES=1
RUN_TESTS=1
RUN_BUILD=1
for arg in "$@"; do
  case "$arg" in
    --no-lint) RUN_LINT=0 ;;
    --no-typecheck) RUN_TYPES=0 ;;
    --no-tests) RUN_TESTS=0 ;;
    --no-build) RUN_BUILD=0 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $arg (try --help)" ;;
  esac
done

[ -d "$ROOT/node_modules" ] || die "backend dependencies missing — run ./scripts/setup.sh"
if { [ "$RUN_TYPES" -eq 1 ] || [ "$RUN_BUILD" -eq 1 ]; } && [ ! -d "$ROOT/webui/node_modules" ]; then
  die "web UI dependencies missing — run ./scripts/setup.sh"
fi

START=$SECONDS
TOTAL=0
FAILED=0

run_step() {
  local label="$1"
  shift
  local step_start=$SECONDS
  TOTAL=$((TOTAL + 1))
  log "▶ $label"
  if "$@"; then
    printf '\033[32m✔\033[0m %s (%ss)\n' "$label" "$((SECONDS - step_start))"
  else
    printf '\033[31m✘\033[0m %s (%ss)\n' "$label" "$((SECONDS - step_start))"
    FAILED=$((FAILED + 1))
  fi
}

build_ui() {
  (cd "$ROOT/webui" && npm run build)
}

[ "$RUN_LINT" -eq 1 ] && run_step "lint" npm run lint
[ "$RUN_TYPES" -eq 1 ] && run_step "typecheck" npm run typecheck
[ "$RUN_TESTS" -eq 1 ] && run_step "tests" npm test
[ "$RUN_BUILD" -eq 1 ] && run_step "UI build" build_ui

printf '\n'
if [ "$TOTAL" -eq 0 ]; then
  die "nothing to do — every step was disabled"
fi
if [ "$FAILED" -ne 0 ]; then
  die "$FAILED of $TOTAL checks failed in $((SECONDS - START))s"
fi
log "all $TOTAL checks passed in $((SECONDS - START))s"
