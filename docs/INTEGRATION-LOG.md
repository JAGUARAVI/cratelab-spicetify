# Roadmap Integration Log

This file tracks the six parallel DAW workstreams, their worktrees, heads, and the merge order. Update it as branches land.

Baseline branch: `main` (post timeline zoom/pan + demo polish).
Integration branch: `integration/v1`.

| Order | Workstream | Worktree | Head | Status | Key integration risk |
|---|---|---|---|---|---|
| 1 | A — Sample Library & Asset Platform | `/tmp/opencode/wt-daw-library` | _running_ | in progress | new asset schema; AppShell tab wiring; pack files |
| 2 | B — Multi-Sample Clip Engine | `/tmp/opencode/wt-daw-multisample` | _running_ | in progress | types/DawTrack/asset model; conflicts with A |
| 3 | C — Arrangement, MIDI & Automation | `/tmp/opencode/wt-daw-arrangement` | _running_ | in progress | DawSequencer/types; automation persistence |
| 4 | D — Mixer, Mastering & Export | `/tmp/opencode/wt-daw-mixer` | `4b291f1` | complete | session schema v4; MCP tool list; AppShell tab |
| 5 | E — UX, Onboarding & Accessibility | `/tmp/opencode/wt-daw-ux` | `7a5eab4` | complete | AppShell command wiring; styles; overlay/key handling |
| 6 | F — Agent/MCP Expansion & QA | `/tmp/opencode/wt-daw-agentqa` | `8c90d2f` | complete | MCP tool/schema list; AppShell handlers; tests |

## Status notes

- **D (mixer)** — new `src/audio/MixerEngine.ts`, `mixUtils.ts`, `ZipWriter.ts`, `src/ui/Mixer.tsx`; session schema 4; 51 MCP tools on its branch; 23 unit + 10 render tests.
- **E (UX)** — command palette (63 actions), shortcut sheet, onboarding tour, help drawer, templates, toasts, resizable layout, accessibility pass; 21 UX tests.
- **F (agent/QA)** — 64 MCP tools (capability-gated where upstream features were absent), 81 tests, benchmarks, license audit, docs; shared timing/master-chain refactor.
- **A/B/C** — still running; do not merge anything until all three land, to avoid repeated `types.ts`/`AppShell.tsx`/`DawSequencer.tsx` conflict resolution.

## Merge order and rules

1. A → B → C → D → E → F.
2. Resolve shared files in this order:
   - `src/types.ts` and `src/audio/*` first (asset/clip/mixer/automation models).
   - `src/ui/DawSequencer.tsx` next.
   - `src/ui/AppShell.tsx` last (tab wiring, handlers, MCP switch).
   - `src/ui/styles.css` and docs after code is green.
3. After each merge: `npx tsc --noEmit`, `npm run build`, `npm test` (once the test branch is merged).
4. Keep the session schema monotonic; prefer the highest version and add migration fallbacks for older records.
5. Deduplicate MCP tools by name; merge handlers so each tool validates and returns structured errors.
6. Do not drop the timeline zoom/pan, stable slice ordinals, MOD curve editor, or demo/release work already on main.

## Final integration pass

- Install once from the integration branch into Spotify.
- Verify: library loads, two different samples on two tracks, MIDI round-trip, automation, mixer/stems, command palette, session delete, zoom/pan.
- Run the full test suite and the release-polish checklist (`docs/RELEASE-POLISH.md`).
- Refresh screenshots/demo and README, then ask before pushing.
