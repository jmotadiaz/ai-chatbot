#!/usr/bin/env bash
# Deploys (or redeploys) the Model Gateway as a hardened systemd unit.
#
# Minimal version: copy the artifact, dependencies, unit, restart and verify.
# No backups, no automatic rollback — going back is `--ref <previous-sha>`,
# and the previous sha is printed if the startup fails.
#
# Order (it matters):
#   1. Preconditions (credentials, `uv`, package tree). If the tree has
#      uncommitted changes, it WARNS and asks: with `y` it continues, with `n`
#      (or no answer) it cancels. `--allow-dirty` skips the warning and the
#      question (it deploys and stamps it as dirty=yes).
#   2. Source: current checkout or `--ref <commit|tag>` (`git archive`, without
#      touching the worktree). With `--ref` the worktree does not take part: the
#      deployed revision is the committed one, so there is no dirty-tree guard.
#   3. Only `pyproject.toml` to /opt and dependencies in the venv. If this fails,
#      the service keeps running the previous code intact.
#   4. Rest of the artifact + `DEPLOYED` stamp (commit, branch, date, dirty).
#   5. Unit + daemon-reload + restart (or enable --now the first time).
#   6. Health check: 401 without bearer = app alive and auth enforced; if
#      MODEL_GATEWAY_API_KEY is in the environment, it also requires models.
#
# Usage:
#   scripts/deploy.sh                    # deploys the current checkout
#   scripts/deploy.sh --ref HEAD~1       # deploys that revision (rollback by ref)
#   scripts/deploy.sh --allow-dirty      # deploys with uncommitted changes, without asking
#   scripts/deploy.sh --no-health-check  # without the post-start verification
#
# Why it copies to /opt: the unit runs with DynamicUser (transient UID) and
# ProtectHome=yes, so it cannot read /home/<operator>. /opt/model-gateway
# is the artifact the service runs; the repo remains the source.
set -euo pipefail

PKG_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PKG_REL="packages/model-gateway"
DEST="/opt/model-gateway"
UNIT="/etc/systemd/system/model-gateway.service"
SERVICE="model-gateway"
HEALTH_URL="http://127.0.0.1:4000/v1/models/catalog"
PYTHON_VERSION="${PYTHON_VERSION:-3.12}"
RUNTIME_FILES=(server.py catalog.py reasoning.py config.yaml CONTRACT.md README.md)

REF=""
ALLOW_DIRTY=0
HEALTH_CHECK=1

usage() { sed -n '2,27p' "$0" | sed 's/^# \{0,1\}//'; }
log() { printf '==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ref) [[ $# -ge 2 ]] || die "--ref requires a value"; REF="$2"; shift 2 ;;
    --ref=*) REF="${1#--ref=}"; shift ;;
    --allow-dirty) ALLOW_DIRTY=1; shift ;;
    --no-health-check) HEALTH_CHECK=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unexpected argument: $1 (did you mean --ref $1?)" ;;
  esac
done

if [[ $EUID -eq 0 ]]; then SUDO=(); else SUDO=(sudo); fi
command -v curl >/dev/null 2>&1 || die "curl is missing (health check)"

# 401 without bearer = FastAPI is up and auth enforced; 200 only with a valid key.
wait_http() {
  local code
  for _ in $(seq 1 30); do
    code="$(curl -s -o /dev/null -m 2 -w '%{http_code}' "$HEALTH_URL" || true)"
    case "$code" in 401|200) return 0 ;; esac
    sleep 1
  done
  return 1
}

health_check() {
  if [[ "$HEALTH_CHECK" -eq 0 ]]; then
    log "health check skipped (--no-health-check)"
    return 0
  fi
  wait_http || { echo "error: $SERVICE does not respond at $HEALTH_URL" >&2; return 1; }
  if [[ -n "${MODEL_GATEWAY_API_KEY:-}" ]]; then
    local body models
    body="$(curl -s -m 5 -H "Authorization: Bearer $MODEL_GATEWAY_API_KEY" "$HEALTH_URL")"
    models="$(printf '%s' "$body" | grep -o '"id"' | wc -l | tr -d ' ')"
    if [[ "$models" -lt 1 ]]; then
      echo "error: the authenticated catalog returned no models: ${body:0:200}" >&2
      return 1
    fi
    log "catalog OK: $models models"
  else
    log "no MODEL_GATEWAY_API_KEY in the environment: only checked 401 (liveness + auth)"
  fi
}

install_dependencies() {
  command -v uv >/dev/null 2>&1 || die "'uv' is missing (pipx install uv): it is used for the venv with Python $PYTHON_VERSION"
  local uv_bin; uv_bin="$(command -v uv)"
  "${SUDO[@]}" install -d -m 0755 "$DEST"
  # Only the manifest: if the deps fail, the previous artifact stays intact.
  "${SUDO[@]}" install -m 0644 "$SRC/pyproject.toml" "$DEST/pyproject.toml"
  if [[ ! -x "$DEST/.venv/bin/uvicorn" ]]; then
    log "creating venv ($DEST/.venv, Python $PYTHON_VERSION)"
    "${SUDO[@]}" env "PATH=$PATH" UV_PYTHON_INSTALL_DIR="$DEST/.python" \
      "$uv_bin" venv --python "$PYTHON_VERSION" "$DEST/.venv"
  fi
  log "installing dependencies"
  "${SUDO[@]}" env "PATH=$PATH" UV_CACHE_DIR=/var/cache/uv \
    "$uv_bin" pip install --quiet --python "$DEST/.venv/bin/python" "$DEST"
  # The venv outlives deploys, so an old LiteLLM would otherwise survive every
  # upgrade: `>=` constraints stay satisfied forever. Fail loudly instead of
  # running a version nobody validated.
  local pinned installed
  pinned="$(sed -n 's/.*"litellm\[proxy\]==\([^"]*\)".*/\1/p' "$DEST/pyproject.toml")"
  installed="$("$DEST/.venv/bin/python" -c 'import importlib.metadata as m; print(m.version("litellm"))' 2>/dev/null || echo unknown)"
  if [[ -n "$pinned" && "$pinned" != "$installed" ]]; then
    die "litellm mismatch: pyproject pins $pinned but $DEST/.venv runs $installed"
  fi
  log "litellm $installed"
}

publish_artifact() {
  local f
  "${SUDO[@]}" install -d -m 0755 "$DEST" "$DEST/scripts"
  for f in "${RUNTIME_FILES[@]}"; do
    if [[ -f "$SRC/$f" ]]; then
      "${SUDO[@]}" install -m 0644 "$SRC/$f" "$DEST/$f"
    fi
  done
  "${SUDO[@]}" install -m 0755 "$SRC/scripts/run-gateway.sh" "$DEST/scripts/run-gateway.sh"
  printf '%s\n' "$STAMP" | "${SUDO[@]}" tee "$DEST/DEPLOYED" >/dev/null
  "${SUDO[@]}" chmod 0644 "$DEST/DEPLOYED"
}

install_unit() {
  "${SUDO[@]}" install -m 0644 "$PKG_DIR/systemd/model-gateway.service" "$UNIT"
  "${SUDO[@]}" systemctl daemon-reload
}

restart_service() {
  if systemctl is-enabled --quiet "$SERVICE" 2>/dev/null; then
    log "restarting $SERVICE"
    "${SUDO[@]}" systemctl restart "$SERVICE"
  else
    log "enabling and starting $SERVICE"
    "${SUDO[@]}" systemctl enable --now "$SERVICE"
  fi
}

# --------------------------------------------------------------- prechecks ----
compgen -G "/etc/model-gateway/creds/*.cred" >/dev/null 2>&1 \
  || die "missing credentials in /etc/model-gateway/creds (bash $PKG_DIR/scripts/manage-creds.sh)"

DIRTY="no"
if [[ -z "$REF" ]]; then
  # With `--ref` the artifact comes from `git archive` of a committed revision:
  # the worktree does not take part, so the dirty-tree guard does not apply.
  # shellcheck source=scripts/lib/dirty-guard.sh
  source "$SCRIPT_DIR/lib/dirty-guard.sh"
  if ! dirty_guard_confirm "$PKG_DIR" "$PKG_REL" "$ALLOW_DIRTY"; then
    die "deploy cancelled: there are uncommitted changes in $PKG_REL (commit, use --allow-dirty or answer 'y' to deploy anyway)"
  fi
  DIRTY="${DIRTY_GUARD_DIRTY:-no}"
fi

SHA="$(git -C "$PKG_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown)"
BRANCH="$(git -C "$PKG_DIR" rev-parse --abbrev-ref HEAD 2>/dev/null || echo unknown)"
UTC_NOW="$(date -u +%FT%TZ)"
PREV_DEPLOYED="$(cat "$DEST/DEPLOYED" 2>/dev/null || true)"

# Materializes the source: current checkout or a specific revision.
TMP_DIR=""
cleanup() { if [[ -n "$TMP_DIR" && -d "$TMP_DIR" ]]; then rm -rf "$TMP_DIR"; fi; }
trap cleanup EXIT

if [[ -n "$REF" ]]; then
  git -C "$PKG_DIR" rev-parse --verify --quiet "$REF^{commit}" >/dev/null || die "unknown ref: $REF"
  TMP_DIR="$(mktemp -d)"
  git -C "$PKG_DIR" archive "$REF" -- "$PKG_REL" | tar -x -C "$TMP_DIR" || die "$REF could not be materialized"
  SRC="$TMP_DIR/$PKG_REL"
  REF_SHA="$(git -C "$PKG_DIR" rev-parse --short "$REF")"
  STAMP="$(printf 'commit=%s\nref=%s\ndeployed_at=%s\ndirty=no\n' "$REF_SHA" "$REF" "$UTC_NOW")"
  log "deploying revision $REF ($REF_SHA)"
else
  SRC="$PKG_DIR"
  STAMP="$(printf 'commit=%s\nbranch=%s\ndeployed_at=%s\ndirty=%s\n' "$SHA" "$BRANCH" "$UTC_NOW" "$DIRTY")"
  log "deploying the current checkout ($SHA on $BRANCH, dirty=$DIRTY)"
fi

# ------------------------------------------------------------------ deploy ----
install_dependencies
publish_artifact
install_unit
restart_service

if health_check; then
  echo
  log "deployed: $(printf '%s' "$STAMP" | tr '\n' ' ')"
  "${SUDO[@]}" systemctl --no-pager --lines=0 status "$SERVICE" 2>/dev/null | head -6 || true
  exit 0
fi

echo "--- journal of the failed attempt ---" >&2
"${SUDO[@]}" journalctl -u "$SERVICE" -n 40 --no-pager >&2 || true
echo "-----------------------------------" >&2
if [[ -n "$PREV_DEPLOYED" ]]; then
  echo "previous artifact:" >&2
  printf '%s\n' "$PREV_DEPLOYED" >&2
  PREV_SHA="$(printf '%s\n' "$PREV_DEPLOYED" | sed -n 's/^commit=//p' | head -1)"
  [[ -n "$PREV_SHA" ]] && echo "to roll back: pnpm run deploy -- --ref $PREV_SHA && sudo systemctl restart $SERVICE" >&2
else
  echo "there was no previous artifact: first deployment failed" >&2
fi
die "deploy completed but $SERVICE is not healthy"
