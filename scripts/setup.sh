#!/usr/bin/env bash
# Prepare a checkout: verify Node, install backend + UI dependencies, install git hooks.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

log() { printf '\033[2m[setup]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[setup]\033[0m %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./scripts/setup.sh [options]

  --frozen     use `npm ci` when a lockfile exists (reproducible install)
  --force      reinstall dependencies even when node_modules already exists
  --no-hooks   skip `husky` (git hook) installation
  -h, --help   show this help
EOF
}

FROZEN=0
FORCE=0
HOOKS=1
for arg in "$@"; do
  case "$arg" in
    --frozen) FROZEN=1 ;;
    --force) FORCE=1 ;;
    --no-hooks) HOOKS=0 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $arg (try --help)" ;;
  esac
done

command -v node >/dev/null 2>&1 || die "Node.js is required (>= 22.5): https://nodejs.org"
command -v npm >/dev/null 2>&1 || die "npm is required (ships with Node.js)"

NODE_VERSION="$(node -p 'process.versions.node')"
NODE_MAJOR="${NODE_VERSION%%.*}"
NODE_MINOR="$(printf '%s' "$NODE_VERSION" | cut -d. -f2)"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 5 ]; }; then
  die "Node.js >= 22.5 is required for node:sqlite (found $NODE_VERSION)."
fi
log "node $NODE_VERSION"

install_deps() {
  local dir="$1" label="$2"
  if [ "$FORCE" -eq 0 ] && [ -d "$dir/node_modules" ]; then
    log "$label dependencies already installed (use --force to reinstall)"
    return 0
  fi
  log "installing $label dependencies…"
  if [ "$FROZEN" -eq 1 ] && [ -f "$dir/package-lock.json" ]; then
    (cd "$dir" && npm ci --no-fund --no-audit) || die "$label dependency install failed"
  else
    (cd "$dir" && npm install --no-fund --no-audit) || die "$label dependency install failed"
  fi
}

install_deps "$ROOT" "backend"
install_deps "$ROOT/webui" "web UI"

if [ "$HOOKS" -eq 1 ]; then
  if git rev-parse --git-dir >/dev/null 2>&1; then
    log "installing git hooks…"
    npm run prepare --silent || die "git hook installation failed"
  else
    log "not a git checkout, skipping git hooks"
  fi
fi

log "ready"
printf '  ./scripts/dev.sh              backend watch + web UI in one terminal\n'
printf '  ./scripts/check.sh            lint + typecheck\n'
printf '  ./scripts/test.sh <area>      one test area (./scripts/test.sh --list)\n'
printf '  ./scripts/run-full-test.sh    lint + typecheck + tests + UI build\n'
