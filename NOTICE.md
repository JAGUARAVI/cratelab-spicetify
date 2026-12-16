# Notices and credits

CrateLab is MIT-licensed software. That licence covers the source code and the
original built-in sample audio; it does **not** cover the third-party demo
recording in `docs/demo/`.

## Built-in audio

- **CrateLab Core packs** (`src/library/packs/core/audio/`): 120 WAV files,
  procedurally synthesized for CrateLab by `scripts/generate-library-audio.py`.
  License: `original`. No third-party recordings, commercial sample packs, or
  Spotify captures are bundled.
- **Test fixtures** (`tests/fixtures/`): generated sine tones used by the
  multi-sample test suite. License: `original`.
- Provenance is machine-readable in `docs/audio-manifest.json` and each pack's
  manifest, and is enforced by `npm run audit:licenses`.

## Demo audio

`docs/demo/les_fleurs_user_tweaked_demo.mp3` and
`docs/demo/user-tweaked-les-fleurs.wav` are CrateLab bounces of a user session
that samples **Minnie Riperton — “Les Fleurs”**. They are documentation demos
only:

- not covered by the MIT licence;
- not cleared for commercial distribution;
- not sample-pack content and not redistributable as such.

See `docs/demo/README.md` for details.

## Third-party software

CrateLab runs inside Spotify Desktop through [Spicetify](https://spicetify.app/).
The build uses React, React DOM, TypeScript and esbuild under their respective
licences. Spotify, Spicetify and the sampled recording are not affiliated with
this project.
