#!/usr/bin/env bash
set -euo pipefail

SPICETIFY_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/spicetify"
CUSTOM_APP_DST="$SPICETIFY_DIR/CustomApps/cratelab"
EXT_DST="$SPICETIFY_DIR/Extensions/cratelab-ext.js"
SYSTEMD_USER_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
NODE_BIN="$(command -v node)"
SPICETIFY_BIN="$(command -v spicetify || echo "$HOME/.spicetify/spicetify")"

echo "[CrateLab] Building all bundles..."
npm run build

echo "[CrateLab] Installing self-contained Custom App + bundled servers..."
mkdir -p "$CUSTOM_APP_DST/server" "$CUSTOM_APP_DST/app" "$SPICETIFY_DIR/Extensions"
cp -f dist/cratelab/index.js "$CUSTOM_APP_DST/index.js"
cp -f dist/cratelab/manifest.json "$CUSTOM_APP_DST/manifest.json"
cp -f dist/cratelab/app/index.html "$CUSTOM_APP_DST/app/index.html"
cp -f dist/cratelab/app/dev-bundle.js "$CUSTOM_APP_DST/app/dev-bundle.js"
cp -f dist/cratelab/server/audio-capture-server.mjs "$CUSTOM_APP_DST/server/audio-capture-server.mjs"
cp -f dist/cratelab/server/session-store.mjs "$CUSTOM_APP_DST/server/session-store.mjs"
cp -f dist/cratelab/server/render-cache-store.mjs "$CUSTOM_APP_DST/server/render-cache-store.mjs"
cp -f dist/cratelab/server/cratelab-mcp-server.mjs "$CUSTOM_APP_DST/server/cratelab-mcp-server.mjs"
chmod +x "$CUSTOM_APP_DST/server/audio-capture-server.mjs" "$CUSTOM_APP_DST/server/cratelab-mcp-server.mjs"
cp -f dist/extensions/cratelab-ext.js "$EXT_DST"

# Verify the installed UI and MCP server are byte-identical to the fresh build
# (prevents stale CustomApp JS/server mismatches after a build).
cmp -s dist/cratelab/server/cratelab-mcp-server.mjs "$CUSTOM_APP_DST/server/cratelab-mcp-server.mjs" || {
  echo "[CrateLab] ERROR: installed MCP server differs from dist build." >&2
  exit 1
}
cmp -s dist/cratelab/server/session-store.mjs "$CUSTOM_APP_DST/server/session-store.mjs" || {
  echo "[CrateLab] ERROR: installed session store differs from dist build." >&2
  exit 1
}
for needle in export_project_json save_named_session load_project_json select_track update_fx_node; do
  grep -q "$needle" "$CUSTOM_APP_DST/index.js" || {
    echo "[CrateLab] ERROR: installed index.js is missing handler '$needle' (stale build)." >&2
    exit 1
  }
  grep -q "$needle" "$CUSTOM_APP_DST/server/cratelab-mcp-server.mjs" || {
    echo "[CrateLab] ERROR: installed MCP server is missing tool '$needle' (stale build)." >&2
    exit 1
  }
done

# Stop any manually started standalone bridge so the systemd service owns port 47891 cleanly
pkill -f "audio-capture-server.mjs" 2>/dev/null || true
# Wait for the old listener to release the port. Without this, the fallback
# `nohup` start can race the previous hub and die with EADDRINUSE.
for _ in $(seq 1 40); do
  if ! ss -ltn 2>/dev/null | grep -q '127.0.0.1:47891'; then
    break
  fi
  sleep 0.25
done

# Install & enable auto-starting background systemd user service for CrateLab Hub
if command -v systemctl >/dev/null 2>&1 && systemctl --user is-system-running >/dev/null 2>&1; then
  mkdir -p "$SYSTEMD_USER_DIR"
  cat > "$SYSTEMD_USER_DIR/cratelab-hub.service" <<EOF
[Unit]
Description=CrateLab Spotify Audio Capture, Live FX & MCP Hub
After=pipewire.service pulseaudio.service graphical-session.target

[Service]
Type=simple
ExecStart=$NODE_BIN $CUSTOM_APP_DST/server/audio-capture-server.mjs
Restart=on-failure
RestartSec=2
Environment=CRATELAB_PORT=47891

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now cratelab-hub.service
  systemctl --user restart cratelab-hub.service
  echo "[CrateLab] Background service 'cratelab-hub.service' enabled & running automatically!"
else
  # Fallback for non-systemd environments: launch detached
  nohup "$NODE_BIN" "$CUSTOM_APP_DST/server/audio-capture-server.mjs" >/tmp/cratelab-hub.log 2>&1 &
  echo "[CrateLab] Started background hub (log: /tmp/cratelab-hub.log)"
  for _ in $(seq 1 40); do
    if curl -fsS --max-time 1 http://127.0.0.1:47891/health >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
fi

if [ -x "$SPICETIFY_BIN" ]; then
  "$SPICETIFY_BIN" config custom_apps cratelab
  "$SPICETIFY_BIN" config extensions cratelab-ext.js
  "$SPICETIFY_BIN" apply
  echo ""
  echo "[CrateLab] Installed & running! No need to run any server manually."
  echo "  • Custom App: $CUSTOM_APP_DST"
  echo "  • MCP Server: $CUSTOM_APP_DST/server/cratelab-mcp-server.mjs"
else
  echo "[CrateLab] Files copied & hub started. Run 'spicetify config custom_apps cratelab && spicetify config extensions cratelab-ext.js && spicetify apply'."
fi
