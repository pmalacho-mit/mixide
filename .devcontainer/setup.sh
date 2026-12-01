#!/usr/bin/env bash
# Runs once when the workspace's container is created (postCreateCommand).
#
# It must never fail: in desolate, a devcontainer that does not come up leaves
# the workspace as the bare VM. So every step reports and carries on, and the
# heavy, less certain installs (PyTorch and the models) live in
# install-models.sh, which is run by hand as part of the first brief.

log() { printf '\n==> %s\n' "$*"; }
warn() { printf '\n!!  %s\n' "$*" >&2; }

CACHE="${MIXIDE_CACHE:-$HOME/.cache/mixide}"

log "Cache volume"
# The volume is mounted at ~/.cache and starts out owned by root.
sudo chown -R "$(id -u):$(id -g)" "$HOME/.cache" || warn "could not take ownership of ~/.cache"
mkdir -p "$CACHE" || warn "could not create $CACHE"

log "System packages (ffmpeg, Rubber Band, libsndfile)"
sudo apt-get update -y || warn "apt-get update failed"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
  ffmpeg rubberband-cli libsndfile1 || warn "apt-get install failed"

log "Python environment at $CACHE/venv"
# Kept on the volume, not under /workspaces: that folder is a share and is slow
# for thousands of small files.
if [ ! -x "$CACHE/venv/bin/python" ]; then
  python3 -m venv "$CACHE/venv" || warn "could not create the Python environment"
fi
"$CACHE/venv/bin/pip" install --upgrade pip numpy scipy soundfile || warn "pip install of the base packages failed"

log "Node packages"
if [ -f package.json ]; then
  npm install || warn "npm install failed"
fi

log "What is installed"
printf 'arch      %s\n' "$(uname -m)"
printf 'node      %s\n' "$(node --version 2>&1)"
printf 'python    %s\n' "$("$CACHE/venv/bin/python" --version 2>&1)"
printf 'ffmpeg    %s\n' "$(ffmpeg -version 2>&1 | head -1)"
printf 'rubberband %s\n' "$(rubberband --version 2>&1 | head -1)"
printf 'address   http://%s:%s\n' "${DESOLATE_DEV_HOSTNAME:-localhost}" "${MIXIDE_PORT:-4747}"

log "Done. Models are not installed yet: see docs/briefs/01-spikes.md"
exit 0
