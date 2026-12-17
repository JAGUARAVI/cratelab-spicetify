# Auto-Tune workstream tracker

Started: 2026-12-18

## Shared contract already on main

- `src/autotune/types.ts` — params, clamping, key/scale/MIDI targeting
- `src/autotune/pitch.ts` — YIN pitch detection
- `tests/unit/autotune-core.test.ts`
- `docs/AUTOTUNE.md`

## Implementation workstreams

| ID | Worktree | Branch | Session |
|---|---|---|---|
| A1 | /mnt/shared/Production/Project0-autotune/live | feature/autotune-live | ses_d7a0b1a1affeJInGQ24BHTQ5Lk | ✅ c5898c2 |
| A2 | /mnt/shared/Production/Project0-autotune/studio | feature/autotune-studio | ses_d7a0b1a1affdmKM0kvNmvs64dW | ✅ d2c0075 |
| A3 | /mnt/shared/Production/Project0-autotune/target | feature/autotune-target | ses_d7a0b1a17ffe2mmJmFR37bLTjg | ✅ a88fc3b |
| A4 | /mnt/shared/Production/Project0-autotune/ui | feature/autotune-ui | ses_d7a0b1a15ffeKdYpxMCw4yOChk | ✅ c0a8594 |

## Status

A1–A4 integrated into `main`; full suite and headless Auto-Tune tests pass. Install/reload is deferred until the user is not actively producing.

## Neural phase

Neural research complete on `feature/autotune-neural`, merged feature-flagged:
SwiftF0 F0 (MIT), context-aware note targets, Chiaki Apache-2.0 offline vocoder
harness, PC-NSF research-only (non-commercial), measurements in
`docs/AUTOTUNE-NEURAL-RESULTS.md`. Not shipping; production bundle unchanged.

## Next phase

Neural Shipping/Production after A1–A4 and research evaluate:
- evaluate ONNX/WebGPU pitch-conditioned source-filter or diffusion/flow correction,
- offline first, no native audio backend,
- compare against the DSP baseline with measured pitch accuracy, formant shift,
  MOS-style listening and CPU/latency.

## Rules

No install:spicetify, no Spotify reload/restart, no live session writes while the
user is producing. Agents build/test only in worktrees.
