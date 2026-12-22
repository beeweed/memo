#!/usr/bin/env bash
# Foreground development: backend watch + Vite in one terminal. Ctrl+C stops both.
# For a detached run that survives the terminal, use ./start.sh instead.
set -u

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

BACKEND_PORT="${BACKEND_PORT:-1000}"
WEB_PORT="${WEB_PORT:-2000}"

log() { printf '\033[2m[dev]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[dev]\033[0m %s\n' "$*" >&2; exit 1; }

[ -d "$ROOT/node_modules" ] || die "backend dependencies missing — run ./scripts/setup.sh"
[ -d "$ROOT/webui/node_modules" ] || die "web UI dependencies missing — run ./scripts/setup.sh"

kill_tree() {
  local pid="$1" child
  [ -z "$pid" ] && return 0
  if command -v pgrep >/dev/null 2>&1; then
    for child in $(pgrep -P "$pid" 2>/dev/null); do
      kill_tree "$child"
    done
  fi
  kill -TERM "$pid" 2>/dev/null
}

PIDS=()
cleanup() {
  trap - INT TERM EXIT
  local pid
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    kill_tree "$pid"
  done
  wait 2>/dev/null
}

trap cleanup INT TERM EXIT

log "backend http://localhost:$BACKEND_PORT (watch) · web UI http://localhost:$WEB_PORT"
PORT="$BACKEND_PORT" npm run dev &
PIDS+=("$!")
(cd "$ROOT/webui" && WEB_PORT="$WEB_PORT" API_TARGET="http://127.0.0.1:$BACKEND_PORT" npm run dev) &
PIDS+=("$!")

while kill -0 "${PIDS[0]}" 2>/dev/null && kill -0 "${PIDS[1]}" 2>/dev/null; do
  sleep 1
done

log "a process exited — stopping the other"
