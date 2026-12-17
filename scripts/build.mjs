#!/usr/bin/env node
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const watch = process.argv.includes("--watch");
const rootDir = process.cwd();
const distAppDir = path.join(rootDir, "dist", "cratelab");
const distExtDir = path.join(rootDir, "dist", "extensions");
const distDevDir = path.join(rootDir, "dist", "dev");

fs.mkdirSync(distAppDir, { recursive: true });
fs.mkdirSync(distExtDir, { recursive: true });
fs.mkdirSync(distDevDir, { recursive: true });

/**
 * Maps `react` and `react-dom` imports to Spicetify's built-in global React runtime
 * so hooks and rendering integrate natively inside Spotify Desktop.
 */
const spicetifyReactPlugin = {
  name: "spicetify-react-globals",
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({
      path: "react",
      namespace: "spicetify-global",
    }));
    build.onResolve({ filter: /^react-dom(\/client)?$/ }, () => ({
      path: "react-dom",
      namespace: "spicetify-global",
    }));
    build.onLoad({ filter: /^react$/, namespace: "spicetify-global" }, () => ({
      contents: "module.exports = Spicetify.React;",
      loader: "js",
    }));
    build.onLoad({ filter: /^react-dom$/, namespace: "spicetify-global" }, () => ({
      contents: "module.exports = Spicetify.ReactDOM;",
      loader: "js",
    }));
  },
};

const manifest = {
  name: "CrateLab",
  icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="M3 10h2v4H3v-4zm4-4h2v12H7V6zm4-3h2v18h-2V3zm4 5h2v8h-2V8zm4 2h2v4h-2v-4z"/></svg>`,
  "active-icon": `<svg width="24" height="24" viewBox="0 0 24 24" fill="#1db954" xmlns="http://www.w3.org/2000/svg"><path d="M3 10h2v4H3v-4zm4-4h2v12H7V6zm4-3h2v18h-2V3zm4 5h2v8h-2V8zm4 2h2v4h-2v-4z"/></svg>`,
  subfiles: [],
  subfiles_extension: [],
};

fs.writeFileSync(
  path.join(distAppDir, "manifest.json"),
  JSON.stringify(manifest, null, 2)
);

const builds = [
  // 1. Spicetify Custom App bundle
  {
    entryPoints: [path.join(rootDir, "src", "app.tsx")],
    bundle: true,
    format: "iife",
    target: ["chrome114"],
    outfile: path.join(distAppDir, "index.js"),
    loader: { ".css": "text", ".wav": "dataurl" },
    plugins: [spicetifyReactPlugin],
    minify: !watch,
    sourcemap: watch ? "inline" : false,
  },
  // 2. Spicetify Companion Extension bundle
  {
    entryPoints: [path.join(rootDir, "src", "extension", "cratelab-ext.ts")],
    bundle: true,
    format: "iife",
    target: ["chrome114"],
    outfile: path.join(distExtDir, "cratelab-ext.js"),
    loader: { ".wav": "dataurl" },
    minify: !watch,
  },
  // 3. Standalone browser dev preview bundle
  {
    entryPoints: [path.join(rootDir, "src", "dev-entry.tsx")],
    bundle: true,
    format: "esm",
    target: ["chrome114"],
    outfile: path.join(distDevDir, "dev-bundle.js"),
    loader: { ".css": "text", ".wav": "dataurl" },
    minify: false,
    sourcemap: true,
  },
];

async function run() {
  const distServerDir = path.join(distAppDir, "server");
  fs.mkdirSync(distServerDir, { recursive: true });
  fs.copyFileSync(
    path.join(rootDir, "src", "bridge", "audio-capture-server.mjs"),
    path.join(distServerDir, "audio-capture-server.mjs")
  );
  fs.copyFileSync(
    path.join(rootDir, "src", "bridge", "session-store.mjs"),
    path.join(distServerDir, "session-store.mjs")
  );
  fs.copyFileSync(
    path.join(rootDir, "src", "bridge", "render-cache-store.mjs"),
    path.join(distServerDir, "render-cache-store.mjs")
  );
  fs.copyFileSync(
    path.join(rootDir, "src", "mcp", "cratelab-mcp-server.mjs"),
    path.join(distServerDir, "cratelab-mcp-server.mjs")
  );

  if (watch) {
    const contexts = await Promise.all(builds.map((cfg) => esbuild.context(cfg)));
    await Promise.all(contexts.map((c) => c.watch()));
    console.log("[CrateLab] Watching for changes...");
  } else {
    await Promise.all(builds.map((cfg) => esbuild.build(cfg)));
    // Also bundle standalone popout web app into dist/cratelab/app/
    const distStandaloneDir = path.join(distAppDir, "app");
    fs.mkdirSync(distStandaloneDir, { recursive: true });
    fs.copyFileSync(
      path.join(distDevDir, "dev-bundle.js"),
      path.join(distStandaloneDir, "dev-bundle.js")
    );
    fs.writeFileSync(
      path.join(distStandaloneDir, "index.html"),
      `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>CrateLab Studio — Standalone DAW</title>
  <style>html,body,#root{margin:0;padding:0;width:100%;height:100%;background:#0b0c10;color:#e8eaf0;overflow:auto;}</style>
</head>
<body>
  <div id="root"></div>
  <script type="module" src="/app/dev-bundle.js"></script>
</body>
</html>`
    );
    console.log("[CrateLab] Build complete:");
    console.log("  • Spicetify Custom App + Bundled Servers -> dist/cratelab/");
    console.log("  • Standalone Popout Web App              -> dist/cratelab/app/");
    console.log("  • Spicetify Extension                    -> dist/extensions/cratelab-ext.js");
    console.log("  • Browser Dev Preview                    -> dist/dev/dev-bundle.js");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
