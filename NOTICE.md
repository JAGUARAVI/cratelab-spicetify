# Notices and credits

DAWgify is MIT-licensed software. That licence covers the source code and the
original synthesized sample audio; third-party recordings keep their own
licences (CC0/public-domain or CC BY) and are **not** relicensed by MIT. It also
does **not** cover the third-party demo recording in `docs/demo/`.

## Built-in audio

DAWgify Core contains **120 WAV files**: **53 original synthesized assets** and
**67 accepted real recordings** (61 CC0, 6 CC BY). The remaining electronic
voices are intentionally synthetic: 808/909 and stadium kits, sub/808/sine/
reese/FM/acid/Moog/wobble basses, Juno and synth pads/leads/brass, and
inherently synthetic risers, sub drops, glitch, sparkle and tape-stop effects.
One asset (`core.fx.shutter-click`) remains blocked and synthesized because no
verifiable real recording was found.

Accepted real sources include:

- **Virtuosity Drums** — Versilian Studios and Karoryfer Samples, drummer Austin
  McMahon, recorded at Virtuosity Musical Instruments, Boston. CC0 1.0. Used for
  acoustic drum one-shots and performed drum loops.
- **VSCO 2 Community Edition** — Sam Gossner and Simon Dalzell, sample cutting
  Elan Hickler / Soundemote. CC0 1.0. Used for upright bass, pizzicato, harp,
  strings, brass and string pads.
- **VCSL** — Versilian Community Sample Library. CC0 1.0. Used for xylophone,
  marimba and harp.
- **FreePats** — Glass (water glasses), Spanish Classical Guitar and Kalimba.
  CC0 1.0.
- **Freesound CC0 contributors** — Hammond organ, celesta, music box, koto,
  acoustic guitar chord, palm-muted guitar, slide guitar, vinyl crackle/pop and
  other textures. Individual sound IDs and authors are in `LICENSES.md`.
- **GameSoundCon 2024 Walla** — Shane Vincent and the 60–70 volunteer voice
  cast. CC0 1.0. Used for crowd vowels and vocal stacks.
- **Producer Space** — Creative Nevada Limited. CC0 1.0. Used for vocal hooks,
  shouts, scat riffs and a vocal chop loop.
- **OpenGameArt CC0 contributors** — qubodup (bamboo swishes, dry-leaf rustles)
  and Thimras (park ambience).
- **jRhodes3d / jRhodes3c** — Jeffrey Learman. CC BY 4.0. Used for the Rhodes
  one-shot and Rhodes chord loop.
- **Greg Sullivan's E-Pianos** — Greg Sullivan, SFZ mapping by kinwie. CC BY
  3.0. Used for the Wurlitzer one-shot and Wurlitzer chord loop.
- **VocalSet** — Wilkins, Seetharaman, Wahl and Pardo. CC BY 4.0. Used for the
  breathy vocal one-shot.
- **el_mar / Wikimedia Commons** — TU Delft Library room ambience. CC BY 3.0.
  Used for the dark room-texture drone.

Per-file licence, author, source, attribution and source URL are recorded in
`src/library/packs/LICENSES.md`; accepted source hashes are in
`docs/core-sample-overrides.json`. CC0 requires no attribution and is credited
as a courtesy. The six CC BY assets require the following notices, which are
also shown in the Library's third-party credits panel.

### CC BY 4.0 — jRhodes3d (core.instruments.rhodes-c3)

"jRhodes3d — 1977 Rhodes Mark I Stage 73" samples by Jeffrey Learman,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://github.com/sfzinstruments/jlearman.jRhodes3d.
Changes: one D3 sample was trimmed, decoded to mono, high-pass filtered,
pitch-shifted down 2 semitones to C3, faded, peak-normalised and converted to
the bundled 44.1 kHz/16-bit format. No endorsement by Jeffrey Learman or
jRhodes3d is implied.

### CC BY 3.0 — Greg Sullivan's E-Pianos (core.instruments.wurlitzer-e3)

"Greg Sullivan's E-Pianos — Wurlitzer EP200" samples by Greg Sullivan
(http://www.sullivang.net/), SFZ mapping by kinwie, licensed under Creative
Commons Attribution 3.0 Unported (CC BY 3.0),
https://creativecommons.org/licenses/by/3.0/.
Source: https://github.com/sfzinstruments/GregSullivan.E-Pianos.
Changes: one E3 sample was trimmed, decoded to mono, high-pass filtered, faded,
peak-normalised and converted to the bundled 44.1 kHz/16-bit format. No
endorsement by Greg Sullivan or kinwie is implied.

### CC BY 4.0 — VocalSet (core.vocals.breathy-ah-c4)

"VocalSet: A Singing Voice Dataset" by Julia Wilkins, Prem Seetharaman,
Alison Wahl, and Bryan Pardo (ISMIR 2018), DOI 10.5281/zenodo.1203819,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://zenodo.org/records/1203819.
Changes: the recording FULL/female1/long_tones/pp/f1_long_pp_a.wav was edited
for DAWgify — one continuous take was selected, resampled, pitch-tuned to C4,
given a +2 dB high shelf at 6 kHz, trimmed, faded, peak-normalised and converted
to the bundled 44.1 kHz/16-bit format. No endorsement by the authors is implied.

### CC BY 4.0 — jRhodes3c (core.loops.chord-loop-rhodes-fmin-90)

"jRhodes3c — 1977 Rhodes Mark I Stage 73" samples by Jeffrey Learman,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://github.com/sfzinstruments/jlearman.jRhodes3c.
Changes: individual Rhodes notes were selected, transposed by up to +3
semitones, layered into the Fm9/Dbmaj9 chord loop at 90 BPM, filtered,
gain-staged, rendered to stereo and converted to the bundled 44.1 kHz/16-bit
format. No endorsement by Jeffrey Learman or jRhodes3c is implied.

### CC BY 3.0 — Greg Sullivan's E-Pianos (core.loops.chord-loop-wurli-dmin-84)

"Greg Sullivan's E-Pianos — Wurlitzer EP200" samples by Greg Sullivan,
SFZ mapping by kinwie, licensed under Creative Commons Attribution 3.0
Unported (CC BY 3.0), https://creativecommons.org/licenses/by/3.0/.
Source: https://github.com/sfzinstruments/GregSullivan.E-Pianos.
Changes: individual Wurlitzer notes were selected, transposed by up to one
octave + 2 semitones, layered into the Dm9/Gm9 chord loop at 84 BPM, filtered,
gain-staged, rendered to stereo and converted to the bundled 44.1 kHz/16-bit
format. No endorsement by Greg Sullivan or kinwie is implied.

### CC BY 3.0 — el_mar, TU Delft Library room ambience (core.fx.dark-drone)

"20121112 TU Delft Library, quiet study room - general ambience" by el_mar,
licensed under Creative Commons Attribution 3.0 Unported (CC BY 3.0),
https://creativecommons.org/licenses/by/3.0/.
Source: https://commons.wikimedia.org/wiki/File:20121112_TU_Delft_Library,_quiet_study_room_-_general_ambience_-_SoundCloud_-_el_mar.ogg.
Changes: a 2.8 s section was low-pass filtered, soft-limited, given a slow
swell, rendered as a stereo room-texture drone and converted to the bundled
44.1 kHz/16-bit format. No endorsement by el_mar is implied.

- **Instrument library** (`src/instruments/content/audio/`): 65 WAV files cut
  from real, CC0 1.0 recordings — FreePats Upright Piano KW, FreePats Spanish
  Classical Guitar, FreePats Kalimba, FreePats Bagpipe and VSCO 2 Community
  Edition (violin section, cello section, trumpet, French horn). Recordists and
  processing are listed in `src/instruments/content/README.md` and
  `src/instruments/content/provenance.json`. License: `CC0-1.0`.
- **Test fixtures** (`tests/fixtures/`): generated sine tones used by the
  multi-sample test suite. License: `original`.
- Provenance is machine-readable in `docs/audio-manifest.json`, each pack's
  manifest, `docs/core-sample-overrides.json` and the per-asset catalogue, and
  is enforced by `npm run audit:licenses -- --strict`.

## Demo audio

`docs/demo/les_fleurs_user_tweaked_demo.mp3` and
`docs/demo/user-tweaked-les-fleurs.wav` are DAWgify bounces of a user session
that samples **Minnie Riperton — “Les Fleurs”**. They are documentation demos
only:

- not covered by the MIT licence;
- not cleared for commercial distribution;
- not sample-pack content and not redistributable as such.

See `docs/demo/README.md` for details.

## Third-party software

DAWgify runs inside Spotify Desktop through [Spicetify](https://spicetify.app/).
The build uses React, React DOM, TypeScript and esbuild under their respective
licences. Spotify, Spicetify and the sampled recording are not affiliated with
this project.
