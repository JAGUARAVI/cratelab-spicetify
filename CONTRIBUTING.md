# Contributing to CrateLab

Thanks for taking the time to improve CrateLab. This project runs inside
Spotify Desktop through Spicetify, so changes must work in Spotify's Chromium
runtime as well as in the standalone preview.

## Requirements

- Node.js 20 or newer
- Linux with PipeWire or PulseAudio (for Spotify capture)
- Spotify Desktop and Spicetify (for a real install)
- Firefox (for the headless render and browser test suites)

## Setup

```bash
npm ci
npm run typecheck
npm run build
```

To install into a local Spicetify setup:

```bash
npm run install:spicetify
```

The install script builds the custom app, extension, popout app and bundled
servers, copies them into the Spicetify config directory, and starts the local
hub service.

## Test commands

```bash
npm test              # Node unit/integration, library and multi-sample suites
npm run test:render   # OfflineAudioContext render checks (headless Firefox)
npm run test:ui       # Server-rendered UI smoke test
npm run test:ux       # UX/accessibility component tests
npm run test:qa       # MCP parity, build smoke, benchmark and licence tests
npm run audit:licenses
npm run bench -- --quick --json
```

Run `npm run test:all` before opening a pull request. If you cannot run the
browser suites locally, say so in the PR and list which checks you did run.

## Coding standards

- TypeScript, strict mode. No new runtime dependencies without a clear reason.
- Keep Web Audio work deterministic: live playback and offline bounces should
  share scheduling helpers rather than duplicating envelope code.
- Put pure scheduling, timing and validation logic in modules that Node can
  test without an `AudioContext`.
- Match the existing visual language: Lucid-style glass panels, one accent
  colour, sentence-case labels.
- Do not commit captured Spotify audio, commercial sample packs, models,
  virtual environments, session files or credentials.
- New bundled audio must include `license`, `source` and `author` metadata and
  pass `npm run audit:licenses`.

## Pull request checklist

- [ ] `npx tsc --noEmit` passes.
- [ ] `npm run build` produces app, extension, popout and server bundles.
- [ ] `npm run test:all` passes (or the untested suites are listed).
- [ ] New UI is keyboard reachable and has an accessible name.
- [ ] New audio is original/CC0/public domain and declared in the licence audit.
- [ ] User-facing copy and docs are updated.
- [ ] The demo audio rights note is preserved if demo assets change.

## Reporting issues

Use the issue templates in `.github/ISSUE_TEMPLATE/`. For security-sensitive
reports, follow [`SECURITY.md`](SECURITY.md) instead of opening a public issue.
