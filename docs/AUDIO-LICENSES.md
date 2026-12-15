# Bundled Audio & Sample Licences

CrateLab only bundles audio with explicit provenance. The machine-readable
source of truth is [`../src/agent/builtin-library.json`](../src/agent/builtin-library.json);
`npm run audit:licenses` enforces it (catalogue metadata + every audio file in
the repo).

## Catalogue packs

| Pack | Licence | Contents | Redistributable |
|---|---|---|---|
| CrateLab Originals (`cratelab-originals`) | `original` | Procedural "Lush Fm9 Vocal Soul Loop" generated in-app (`generateDemoSampleBuffer`) | Yes |
| CrateLab Drum Kits (`cratelab-drums`) | `user-import` | TR-808 Trap, Graduation Stadium, Boom-Bap MPC — served by the local Hub from the user's install (`~/.config/spicetify/CustomApps/cratelab/kits`) | No — never bundle these WAVs |

The drum-kit manifest describes 3 kits × 6 lanes (kick, 808 sub, snare, closed
hat, open hat, perc). Kit audio is intentionally **not** in this repository; the
Hub serves it from the local installation, so redistribution obligations stay
with the user's kit source.

## Documentation audio

| File | Licence | Redistributable | Notes |
|---|---|---|---|
| `docs/demo/les_fleurs_graduation_cratelab_demo.mp3` | `documentation-demo` | **No** | Produced in CrateLab from a captured Spotify track. It is a documentation demo only and must not be treated as a sample-pack asset or redistributed. |

## Rules for new content

1. Add the pack/asset (or `files[]` entry) to `src/agent/builtin-library.json`
   with `license`, `source`, `author` and `tags` before committing audio.
2. Prefer CC0/public-domain or generated content. Do not bundle Spotify-captured
   audio, commercial packs, or "free" packs whose licence forbids redistribution.
3. User-imported packs stay local and are marked `user-import`.
4. Run `npm run audit:licenses -- --strict` before release.
