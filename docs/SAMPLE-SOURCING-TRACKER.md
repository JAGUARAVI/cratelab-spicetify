# Real-sample sourcing tracker

Started: 2026-12-19

Plan: `docs/SAMPLE-SOURCING-PLAN.md`
Audit: `samples/incoming/AUDIT.md`

| Workstream | Session | Output | Status |
|---|---|---|---|
| Real drums | ses_d757397e4ffelEMKIpD5H14ZFP | `samples/incoming/drums` | delivered · audited 15/15 · **integrated** |
| Keys, mallets, guitar, upright | ses_d757397e3ffeD48dS3was95Kxp | `samples/incoming/keys-mallets` | delivered · audited 18/18 · **integrated** |
| Strings, brass, real vocals | ses_d757397e1ffelalGWq3jhrqXit | `samples/incoming/strings-brass-vocals` | delivered 20 · audited 20/20 · **17 core targets integrated** (3 optional extras retained) |
| Loops, organic FX, vocal loops | ses_d757397e0ffePFVkaphtXhAPGg | `samples/incoming/loops-fx` | delivered · audited 17/17 · **integrated** |

## Acceptance gates

1. Licence permits commercial use and redistribution of raw samples.
2. Source URL, author, licence URL, attribution and SHA-256 recorded.
3. File passes ffprobe, non-silence, peak/clipping checks.
4. Intended DAWgify asset id and root/BPM/lane metadata are mapped.
5. Independent licence audit completed before replacing pack audio.
6. Generated pack, manifest, NOTICE and licence audit updated.
7. Session compatibility preserved (stable asset ids where possible).

## Integration decisions

- Stable asset ids and file paths are preserved; only the audio bytes and
  per-asset metadata change.
- Accepted recordings are registered in `docs/core-sample-overrides.json` with
  the audited intake hash and the bundled-file hash. The generator verifies the
  hash before replacing bytes.
- The bundled pack keeps the 30 MB shipping budget. Accepted 48 kHz/24-bit
  masters are converted to 44.1 kHz/16-bit PCM with documented dithering at
  integration; the audited masters and hashes remain in the intake evidence.
- CC0 needs no attribution but is credited in `LICENSES.md`/`NOTICE.md`. CC BY
  3.0/4.0 assets carry `attribution` and `licenseUrl` in the catalogue and show
  them in the Library detail panel.
- Assets classified `KEEP_SYNTHETIC` stay generated; `BLOCKED` assets stay
  generated until a licensed real recording is found.

## Current status

- **Audit:** 70 accepted files, 0 rejected, 0 pending candidates, 33
  `KEEP_SYNTHETIC`, 1 `BLOCKED`. See `samples/incoming/AUDIT.md`.
- **Integrated:** 67 real core replacements — 15 drums, 18 keys/mallets, 17
  strings/brass/vocals and 17 loops/FX. The three optional string one-shots are
  accepted extras, not core assets.
- **Pack:** 120 audio files, 53 original synthesized assets + 67 real
  recordings (61 CC0, 6 CC BY), **23.36 MB** — under the 30 MB shipping budget.
- **Intentional synthesis:** 33 `KEEP_SYNTHETIC` assets (808/909/stadium kits,
  sub lanes, synth basses/pads/leads and synthetic FX) plus 19 synth-only
  instruments not in a workstream.
- **Blocked:** `core.fx.shutter-click` remains synthesized until a direct,
  verifiable CC0/CC BY shutter recording is found.
- **Synthetic sign-off:** `core.fx.heartbeat` stays a synthetic sub-rhythm
  effect, and `core.instruments.sine-bell-c6` stays a pure sine bell; both are
  recorded in the plan's keep-synthetic list.
- **Quality flags:** 7 keys Freesound HQ-preview MP3s and the el_mar OGG room
  tone are lossy sources; all are CC0/CC BY and flagged for lossless upgrades.
