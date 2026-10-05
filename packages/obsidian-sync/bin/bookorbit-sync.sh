#!/usr/bin/env bash
#
# Cron wrapper for BookOrbit → Obsidian sync.
#
# - Loads .env from the project root (exported vars win).
# - Runs the bundled, dependency-free script (dist/sync.mjs).
# - Guards against overlapping runs (flock, with a portable fallback).
# - Appends timestamped output to a log file; exit code 0 on success,
#   nonzero on failure so cron can email you / alert.
#
# Crontab (hourly):
#   0 * * * * /path/to/bookorbit/packages/obsidian-sync/bin/bookorbit-sync.sh
#
# Optional env overrides:
#   BOOKORBIT_SYNC_LOG   log file path          (default: <root>/logs/bookorbit-sync.log)
#   BOOKORBIT_SYNC_FLAGS extra flags for sync    (e.g. "--only=overview,heatmap")
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Load .env as data, not as shell code, so values with spaces work and nothing
# in the file executes. Already-exported variables win, matching the CLI.
load_env() {
  local file="$ROOT/.env" line key value
  [[ -f "$file" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    key="${line%%=*}"
    [[ "$key" == "$line" ]] && continue
    value="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    key="${key#export }"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    if [[ ${#value} -ge 2 && "${value:0:1}" == '"' && "${value: -1}" == '"' ]]; then
      value="${value:1:${#value}-2}"
    elif [[ ${#value} -ge 2 && "${value:0:1}" == "'" && "${value: -1}" == "'" ]]; then
      value="${value:1:${#value}-2}"
    fi
    if [[ ! "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      continue
    fi
    if [[ -z "${!key+x}" ]]; then
      export "$key=$value"
    fi
  done <"$file"
}
load_env

LOG="${BOOKORBIT_SYNC_LOG:-$ROOT/logs/bookorbit-sync.log}"
FLAGS="${BOOKORBIT_SYNC_FLAGS:-}"

# --- node -------------------------------------------------------------------
# Prefer an explicit NODE_BIN, then PATH, then a few common install locations.
if [[ -n "${NODE_BIN:-}" && -x "$NODE_BIN" ]]; then
  NODE="$NODE_BIN"
elif command -v node >/dev/null 2>&1; then
  NODE="$(command -v node)"
else
  for candidate in "$HOME/.local/node/bin/node" /usr/local/bin/node /usr/bin/node /opt/homebrew/bin/node; do
    if [[ -x "$candidate" ]]; then
      NODE="$candidate"
      break
    fi
  done
fi
if [[ -z "${NODE:-}" ]]; then
  echo "$(date -Is) ERROR: node not found - install Node.js >= 18 or set NODE_BIN=/path/to/node" >&2
  exit 1
fi

# --- log dir -----------------------------------------------------------------
mkdir -p "$(dirname "$LOG")"

# --- single-instance lock ------------------------------------------------
LOCK_DIR="$ROOT/.sync.lockdir"

cleanup_fallback_lock() {
  local owner
  owner="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$owner" == "$$" ]]; then
    rm -rf "$LOCK_DIR"
  fi
}

acquire_fallback_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" >"$LOCK_DIR/pid"
    trap cleanup_fallback_lock EXIT
    return 0
  fi

  local owner="" attempt
  for attempt in 1 2 3 4 5 6 7 8 9 10; do
    owner="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    [[ -n "$owner" ]] && break
    sleep 0.1
  done

  if [[ ! "$owner" =~ ^[0-9]+$ ]]; then
    # A missing or malformed PID does not prove the owner stopped. Only reclaim
    # a lock that has been sitting there long enough to be debris.
    if ! find "$LOCK_DIR" -maxdepth 0 -mmin +5 2>/dev/null | grep -q .; then
      return 1
    fi
  elif kill -0 "$owner" 2>/dev/null; then
    return 1
  fi

  rm -rf "$LOCK_DIR"
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" >"$LOCK_DIR/pid"
    trap cleanup_fallback_lock EXIT
    return 0
  fi
  return 1
}

if command -v flock >/dev/null 2>&1; then
  exec 9>"$ROOT/.sync.lock"
  if ! flock -n 9; then
    echo "$(date -Is) SKIPPED: another sync is already running" >>"$LOG"
    exit 0
  fi
elif ! acquire_fallback_lock; then
  echo "$(date -Is) SKIPPED: another sync is already running" >>"$LOG"
  exit 0
fi

# --- run ------------------------------------------------------------------
BIN="$ROOT/dist/sync.mjs"

if [[ ! -f "$BIN" ]]; then
  echo "$(date -Is) ERROR: $BIN missing - run 'pnpm --filter @bookorbit/obsidian-sync build' first" >>"$LOG"
  exit 1
fi

echo "== $(date -Is) start ==" >>"$LOG"
if (cd "$ROOT" && "$NODE" "$BIN" $FLAGS --quiet) >>"$LOG" 2>&1; then
  echo "== $(date -Is) done ok ==" >>"$LOG"
else
  code=$?
  echo "== $(date -Is) FAILED (exit $code) ==" >>"$LOG"
  exit "$code"
fi
