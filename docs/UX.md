# CrateLab UX / Onboarding / Accessibility

This document describes the discoverability, comfort and accessibility layer added in
Workstream E of `docs/DAW-ROADMAP.md`. It is written for the next agent or maintainer who
touches `src/ui/AppShell.tsx` or any of the `src/ui/` shell components.

## Feature map

| Surface | Entry point | Module |
|---|---|---|
| Command palette (62 actions) | `Ctrl/Cmd+K`, top-bar **Commands** | `commands.ts`, `CommandPalette.tsx` |
| Shortcut cheat-sheet | `?`, `Ctrl+/`, Help → Shortcuts | `shortcuts.ts`, `ShortcutSheet.tsx` |
| First-run tour (5 steps) | auto once, Help → Replay tour, palette | `OnboardingTour.tsx` |
| Contextual tips | one-line strip above tabs | `Tips.tsx` |
| Help drawer (Guide / Shortcuts / Templates / Settings) | top-bar **Help**, `Esc` closes, palette | `HelpPanel.tsx` |
| Templates & empty states | sampler pane when no audio, Help → Templates | `templates.ts`, `EmptyState.tsx` |
| Toasts with retry | all failure paths | `ToastCenter.tsx` |
| Resizable waveform | drag the handle under the canvas, `↑/↓` when focused, double-click resets | `layout.tsx` |
| Resizable help drawer | drag its left edge, `←/→`, double-click resets | `layout.tsx` |
| Collapsible control strip | **Controls** button in the tab bar (persisted) | `AppShell.tsx` |
| Accent themes | 5 accents in Help → Settings (Spotify follows the theme) | `uiPreferences.ts`, `styles.css` |
| Reduced motion / high contrast | Help → Settings | `uiPreferences.ts`, `styles.css` |
| Screen-reader status | automatic live region for every status/error | `a11y.ts` |
| Focus traps | palette, shortcut sheet, tour | `focusTrap.ts`, `overlayLock.ts` |

## Command palette

- 62 commands across Workspace, Transport, Capture, Sample, Slice, Library, FX, Mixer,
  Session, Export, View and Help.
- Fuzzy ranking: exact prefix > substring > scored subsequence over title, category and
  keywords (so "acapella" finds vocal isolation and "xport" finds export).
- Recently run commands float to the top and receive the initial selection.
- Fully keyboard driven: `↑/↓` (`Ctrl+N/P`), `Home/End`, `Enter`, `Esc`. The input keeps
  focus and points at the active option through `aria-activedescendant` (combobox pattern).
- Disabled commands stay visible with `aria-disabled` instead of disappearing, so the
  palette doubles as a map of what exists.

To add a command: extend `CommandContext` in `commands.ts`, add an entry in
`buildCommands`, then satisfy the new field in `AppShell.tsx` where the context is built.
No other file needs to change — the palette, tests and count derive from the catalogue.

## Keyboard model

Global handler lives in `AppShell.tsx` (capture phase, before Spotify's Mousetrap).

- `Ctrl/Cmd+K` toggles the palette even while an input has focus.
- `Ctrl+/` and `?` open the shortcut sheet; `?` is ignored while typing.
- `Esc` closes the top overlay; with only the help drawer open it closes the drawer;
  otherwise it panics all voices.
- `Space`/`Enter` on any focused `button`, `a`, `role=tab/option/switch/radio` are left to
  the browser so native activation and arrow-key navigation keep working. Arrow keys are
  not swallowed when the focused element is keyboard-operative.
- Spotify's shortcuts remain suspended while **Keys Locked** is on (unchanged behaviour).

## Persistence

| Key | Contents | Corruption behaviour |
|---|---|---|
| `cratelab.ui.prefs.v1` | accent, motion, contrast, onboarding-done, dismissed tips, recent commands, collapsed panels | `sanitizePreferences()` drops unknown keys and bad types, falls back to defaults |
| `cratelab.ui.panels.v1` | panel sizes in px | non-finite / non-number values ignored, clamped on mount |

Panel drags write sizes directly to CSS custom properties (`--cl-wave-h`, `--cl-help-w`) so
the large AppShell tree does not re-render per pointer move.

## Accessibility checklist

- **Landmarks/roles** — `tablist`/`tab`/`tabpanel` with `aria-selected`, `aria-controls`,
  `aria-labelledby`; track rows are `list`/`listitem` with `aria-current` (complex mixer
  controls inside a row stay valid); pads, piano keys, drum steps and bar clips are real
  buttons with `aria-pressed`/labels; FX nodes and cables are focusable groups/buttons.
- **Names** — every icon-only control has an `aria-label`; range inputs and selects have
  labels; the BPM field is explicitly labelled.
- **Keyboard** — tabs: `←/→/Home/End`; tracks: `↑/↓` move focus and selection, `Enter`
  selects; waveform: `←/→` selects a chop, `Enter` plays, `Home/End` jump; pads/piano:
  `Enter`/`Space` press and release; FX nodes: arrows move, Delete removes; cables:
  Enter/Delete removes; resize handles: arrows adjust, `Home`/double-click resets.
- **Focus** — visible 2px accent ring on `:focus-visible` (white 3px in high contrast).
  Modals trap Tab and restore focus on close. The help drawer takes focus on open and
  returns it to the Help button on close. A "Skip to workspace" button is the first tab stop.
- **Announcements** — every status message and error goes to a hidden polite/assertive live
  region; success toasts (save, bounce, export, session) are announced once, not twice.
- **Contrast** — high-contrast mode raises border/text alpha, hides the blurred artwork and
  uses opaque surfaces; accent themes keep white text on dark glass.
- **Motion** — reduced-motion pref plus `prefers-reduced-motion` disable transitions,
  shimmer animations and smooth scrolling.
- **Content** — all copy is plain text, no emoji-led UI.

## Testing

```bash
npx tsc --noEmit
npm run build
npm run test:ux
```

`test:ux` bundles three suites with esbuild and runs them under `node:test`:

1. `tests/ux.test.ts` — command catalogue integrity (62 unique ids, all categories),
   disabled-state logic, fuzzy ranking/synonyms, highlight alignment, shortcut data,
   template isolation, preference sanitisation, panel-size memory, tip selection.
2. `tests/render.test.tsx` — server-renders the whole shell in a new session and with a
   corrupt preference blob + query-string tab; asserts tablist/tabpanel, empty state,
   templates and labelled controls.
3. `tests/overlays.test.tsx` — renders palette (45+ options), shortcut sheet, tour, help
   drawer, empty state and toast centre; asserts ARIA wiring and copy.

## Integration notes and risks

- `AppShell.tsx` remains the owner of state. The UX layer only calls existing actions; it
  does not duplicate playback, capture or persistence logic. Template application goes
  through `pushUndoSnapshot()`, so `Ctrl+Z` restores the previous arrangement.
- The control strip is hidden with the `hidden` attribute; CSS explicitly forces
  `display:none` for `[hidden]`/`.is-collapsed` so the flex rule cannot override it.
- Overlays render inside `.cl-root` (absolute, not portal) because the app is mounted in a
  Spotify route container; z-index order is help 45 < palette 60 < shortcuts 65 < tour 70 <
  toasts 80.
- The palette is modal by design: `isOverlayOpen()` short-circuits the global key handler,
  so slice pads cannot fire while it is open.
- Command catalogues are built lazily on open (memo keyed by `paletteOpen`) to avoid 60
  closures per transport tick. If a command ever needs live state while the palette stays
  open, key the memo on that state or read from a ref.
- Template actions intentionally keep the loaded audio (only the arrangement is replaced)
  and say so in the toast; "Empty session" means empty arrangement, not empty sampler.
- The first-run tour auto-opens once at ~1.4 s, defers if a field or overlay has focus and
  retries once at 9 s. `onboardingDone` is set on both finish and skip.
