# Release Polish & Professionalization Checklist

Run this phase **after** all six roadmap workstreams are merged and the integration pass is green. The goal is a repository that reads like a maintained product, not a generated prototype: real screenshots, real demo audio, consistent copy, no clutter, no fake assets.

---

## 1. Repository Professionalization

### README
- Rewrite the top section as a product page:
  - One-sentence positioning.
  - Real screenshot hero (actual Spotify window, not a mockup).
  - Primary demo audio player/link.
  - 60-second quickstart.
  - Feature matrix grouped by workflow (Sample → Arrange → Mix → Export → Agent).
  - Architecture diagram (Mermaid) and short module map.
  - Supported environment and known limitations.
  - Links: roadmap, changelog, contributing, security, license.
- Remove emojis, hype language, “vibecoded” phrasing, duplicated feature lists, and stale tool counts.
- Use consistent sentence case, code formatting, and screenshot captions.
- Keep the README under ~350 lines; move deep details into `docs/`.

### Repository files
- `LICENSE` (MIT for code), `NOTICE`/`CREDITS.md` for audio/sample provenance.
- `CHANGELOG.md` with a real `v1.0.0` (or current) entry.
- `CONTRIBUTING.md`: setup, coding standards, test/build commands, PR checklist.
- `SECURITY.md`: local hub threat model, loopback-only binding, reporting.
- `CODE_OF_CONDUCT.md` (short, standard).
- `.github/ISSUE_TEMPLATE/bug_report.yml`, `feature_request.yml`, PR template.
- `.github/workflows/ci.yml`: Node 20, `npm ci`, typecheck, build, tests.
- `.github/workflows/pages.yml` only if a demo page is actually built.
- Clean `.gitignore`: no models, venvs, caches, session artifacts, `.wav` bundles, secrets.
- Remove stray files: old mockups, debug renders, internal handoff notes, duplicate screenshots.
- Verify no credentials, tokens, personal paths, or Spotify session data are committed.

### Community/metadata
- GitHub description: “Professional sampler, multi-track DAW, and AI-agent studio inside Spotify (Spicetify).”
- Topics: `spicetify`, `spotify`, `daw`, `sampler`, `web-audio`, `music-production`, `mcp`.
- Social preview image (1280×640) using a real screenshot + wordmark.
- Pin a roadmap issue and a “good first issue” set.

---

## 2. Demo Package

### Primary demo audio
- Use the latest user-tweaked export: **`Les_Fleurs_Grad_96_BbMaj_v13.wav`** (54 s, 96 BPM, B♭ major).
- Encode `docs/demo/user-tweaked-les-fleurs.mp3` at 320 kbps.
- Add a short 20–30 s edit for the README player if file size matters.
- Replace the old demo MP3 references in README and docs.
- Add a waveform/cover image (clean typography, no AI-generated sludge).

### Rights note (required)
- The track samples **Minnie Riperton – “Les Fleurs”**. It is a fan/demo derivative, not cleared for commercial distribution.
- State clearly in `README`/`docs/demo/README.md`:
  - Demo audio is provided for demonstration only.
  - It is **not** covered by the MIT license.
  - Do not redistribute commercially or upload it as a sample pack.
- If the repository must stay fully redistributable, keep the demo MP3 out of git and publish an original synthesized demo instead; keep the Les Fleurs version local/ignored. Decide before pushing.

### Video / motion demo
- 30–45 s, 1080p, no voiceover required:
  - 0–5 s: Spotify sidebar → CrateLab, album art.
  - 5–15 s: sample capture / slice / keyboard chop.
  - 15–25 s: arrangement + automation/mixer.
  - 25–35 s: FX graph / library.
  - 35–45 s: bounce + waveform.
- Record actual UI; do not use AI mockups.
- Export MP4 (H.264, AAC) into `docs/demo/`, embed a poster frame in README.

---

## 3. Screenshots (real Spotify window)

Capture at a consistent size (e.g., 1600×1000) with the Lucid theme, dark room background, no notifications, no personal data.

Required set:
1. **Sampler** — waveform, slices, slice list, pads.
2. **Sequencer** — arrangement, zoom controls, chop timeline, mixer strips.
3. **Fusion FX** — node graph with cables and scope.
4. **Library** — packs/search/preview (after library merge).
5. **Mixer** — channel strips, master meter (after mixer merge).
6. **Command palette** — Ctrl+K overlay (after UX merge).
7. **Sessions menu** — saved sessions with delete affordances.
8. **Spotify context** — full window showing CrateLab in the sidebar, for the hero.

Pipeline:
```bash
# find Spotify geometry
hyprctl clients -j | jq '.[] | select(.class=="Spotify") | {at,size}'
# capture that region
grim -g "X,Y WxH" docs/images/sequencer.png
```
Use `orca computer` / `ydotool` / `wtype` to switch tabs, open overlays, and reset scroll positions. Capture at 2× scale if the display supports it, then downscale for consistent sharpness.

Rules:
- No generated/mock UI images.
- No emojis or debug badges in frame.
- Consistent window size, theme, and zoom.
- Annotate only where it clarifies (thin callouts, no clutter).
- Optimize PNGs (`pngquant`/`oxipng`) and keep each under ~500 KB.

---

## 4. Copy & Visual System

- One accent color; one display/body type pairing already used by the app.
- Screenshot captions in sentence case; no exclamation marks.
- Feature names consistent across README, app, MCP, and skill:
  - “Fusion Node FX”, “NovaSynth”, “MOD Controllers”, “CrateLab Hub”.
- Remove the word “AI” where it is not the feature (keep “AI vocal isolation” and “agent control”).
- Replace badge walls with a small compatibility row (Spotify Desktop / Linux PipeWire / Node 20+).
- Demo cover: dark background, waveform crop, track title, BPM/key, “Recorded in CrateLab”.

---

## 5. QA & Release

- `npx tsc --noEmit`
- `npm run build`
- `npm test` (from the QA workstream)
- License audit for all bundled audio and screenshots.
- Link check, markdown lint, image size check.
- Fresh-clone install test in a clean directory.
- Verify the README demo player path and all screenshot paths.
- Verify the MCP tool count and feature matrix match the merged build.
- Tag release, write release notes, attach demo MP3/MP4 if rights allow.
- Push only after explicit approval.

---

## 6. Definition of Done

- README looks like a product page, not a changelog.
- Every image is a real screenshot from the final build.
- The primary demo is the user-tweaked Les Fleurs export (or an original track if rights require).
- Audio/video/screenshot assets are optimized, attributed, and correctly licensed.
- CI is green from a clean clone.
- No stale docs, no mockups, no debug artifacts, no vibecoded language.
