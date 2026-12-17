# Bundled audio and sample licences

CrateLab only bundles audio with explicit provenance. The machine-readable
source of truth is:

- `src/library/packs/*/manifest.ts` for bundled sample packs;
- [`audio-manifest.json`](audio-manifest.json) for documentation demos and test
  fixtures.

`npm run audit:licenses` checks both and fails on any undeclared audio file.

## Built-in packs

| Pack | Licence | Contents | Redistributable |
|---|---|---|---|
| CrateLab Core — Drum Kits | `original` | 6 kits × 6 lanes (36 one-shots + 6 kit definitions) | Yes |
| CrateLab Core — Instruments | `original` | 42 bass, keys, pad, pluck, brass and lead one-shots | Yes |
| CrateLab Core — Loops | `original` | 12 tempo-tagged drum, chord, bass and vocal loops | Yes |
| CrateLab Core — FX | `original` | 18 risers, impacts, textures and transitions | Yes |
| CrateLab Core — Vocal Chops | `original` | 12 synthesized vocal chops | Yes |

All 120 WAV files were generated for CrateLab by
`scripts/generate-library-audio.py`. They contain no third-party recordings,
commercial pack content or Spotify captures. Every asset records `license`,
`source`, `author`, tags and (where relevant) BPM/key.

User-imported packs stay in IndexedDB on the local machine and are marked
`user-import`. They are never bundled or redistributed.

## Documentation audio

| File | Licence | Redistributable | Notes |
|---|---|---|---|
| `docs/demo/les_fleurs_user_tweaked_demo.mp3` | `documentation-demo` | No | Demo bounce sampling Minnie Riperton — “Les Fleurs” |
| `docs/demo/user-tweaked-les-fleurs.wav` | `documentation-demo` | No | 48 kHz master of the same demo session; local export, not committed |

The demo recording is provided for demonstration only. It is not covered by
the MIT licence and must not be redistributed commercially or included in a
sample pack. See [`demo/README.md`](demo/README.md).

## Test fixtures

`tests/fixtures/multisample-220hz.wav` and
`tests/fixtures/multisample-660hz.wav` are generated sine tones used by the
multi-sample test suite. Licence: `original`. They are committed so a clean
checkout can run the audit before generating fixtures.

`research/neural-autotune/fixtures/` contains the neural Auto-Tune research
fixtures: owned CrateLab vocals shifted +40 cents, and a CC0 recording by
Dcoetzee (Wikimedia Commons). They are declared in `audio-manifest.json` and
`research/neural-autotune/fixtures/manifest.json`.

## Rules for new content

1. Add the pack/asset to its manifest, or add a non-pack file to
   `docs/audio-manifest.json`, before committing audio.
2. Prefer CC0, public-domain or original generated content. Do not bundle
   Spotify-captured audio, commercial packs, or “free” packs whose licence
   forbids redistribution.
3. User-imported packs stay local and are marked `user-import`.
4. Run `npm run audit:licenses -- --strict` before release.
