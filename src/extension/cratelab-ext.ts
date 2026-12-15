/**
 * CrateLab Spicetify Companion Extension
 * Adds a Playbar quick-launch button and right-click Track Context Menu item
 * ("Sample in CrateLab") inside Spotify Desktop.
 */

(function initCrateLabExtension() {
  const sp = window.Spicetify;
  if (!sp?.Platform?.History || !sp?.Playbar || !sp?.ContextMenu) {
    setTimeout(initCrateLabExtension, 300);
    return;
  }

  const ICON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M3 10h2v4H3v-4zm4-4h2v12H7V6zm4-3h2v18h-2V3zm4 5h2v8h-2V8zm4 2h2v4h-2v-4z"/></svg>`;

  const openCrateLab = () => {
    const item = sp.Player?.data?.item;
    if (item) {
      window.__CRATELAB_LAUNCH_TRACK__ = {
        uri: item.uri,
        name: item.name,
        artist: item.artists?.map((a) => a.name).join(", ") || "",
        coverUrl: item.album?.images?.[0]?.url,
        durationMs: item.duration?.milliseconds,
      };
    }
    sp.Platform.History.push("/cratelab");
  };

  // Playbar quick-launch button
  const playbarBtn = new sp.Playbar.Button(
    "Open in CrateLab Sampler",
    ICON_SVG,
    openCrateLab,
    false,
    false
  );
  playbarBtn.register();

  // Right-click track context menu item
  const ctxItem = new sp.ContextMenu.Item(
    "Sample in CrateLab",
    () => {
      openCrateLab();
      sp.showNotification?.("Opened track in CrateLab Sampler");
    },
    (uris) => uris.length === 1 && uris[0].startsWith("spotify:track:"),
    ICON_SVG
  );
  ctxItem.register();
})();
