/**
 * Print a generated score SVG without navigating away from the studio.
 * Uses a hidden same-origin iframe so the app's DOM and audio stay alive.
 */
export function printScoreSvg(svg: string, title = "CrateLab Score"): void {
  if (typeof document === "undefined" || typeof window === "undefined") {
    throw new Error("Printing is only available in a browser document.");
  }
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.title = `Print ${title}`;
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none;";
  document.body.appendChild(iframe);
  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    throw new Error("Could not create the print frame.");
  }
  const escapedTitle = title.replace(/[<>&"]/g, (char) =>
    char === "<" ? "&lt;" : char === ">" ? "&gt;" : char === "&" ? "&amp;" : "&quot;"
  );
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapedTitle}</title>
<style>
  @page { size: A4 landscape; margin: 8mm; }
  html, body { margin: 0; padding: 0; background: #fff; }
  svg { width: 100%; height: auto; display: block; }
</style>
</head><body>${svg}</body></html>`);
  doc.close();
  const cleanup = () => {
    window.setTimeout(() => {
      try {
        iframe.remove();
      } catch {}
    }, 1200);
  };
  try {
    win.focus();
    win.print();
    cleanup();
  } catch (err) {
    cleanup();
    throw err;
  }
}
