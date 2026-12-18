# Drum sample sources and licences

This folder contains licence-cleared real drum/percussion one-shots for the
DAWgify Core drum kits. Only the files listed here are delivered as audio; the
rest of the 36-asset drum matrix is documented in `../manifest.json` as
`KEEP_SYNTHETIC` for the reasons given there.

## Primary source: Virtuosity Drums (CC0 1.0)

- **Collection:** Virtuosity Drums — KVRDC'21 entry
- **Authors:** Versilian Studios and Karoryfer Samples
- **Performer:** Austin McMahon (drums)
- **Recorded at:** Virtuosity Musical Instruments, Boston, MA
- **Repository:** <https://github.com/sfzinstruments/virtuosity_drums>
- **Pinned commit:** `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`
  (<https://github.com/sfzinstruments/virtuosity_drums/commit/9f04cf9a734527edfbb0a4eee1f674e45bbf71bc>)
- **Licence:** CC0 1.0 Universal (public domain dedication)
- **Licence URL:** <https://creativecommons.org/publicdomain/zero/1.0/>
- **Licence evidence in this folder:**
  - `virtuosity-drums-LICENSE-CC0-1.0.txt` — full CC0 legal code shipped by the repository
  - `cc0-1.0-deed.html` — Creative Commons CC0 1.0 deed snapshot
  - `virtuosity-drums-repo-page.html` — repository page showing the CC0-1.0 licence
  - `virtuosity-drums-README.md` — source README (authors, articulations, mic positions)
  - `virtuosity-drums-commit.json` — GitHub API commit record for the pinned commit
  - `virtuosity-drums-tree.json` — GitHub tree listing used to select the exact source files

### Why redistribution is allowed

CC0 1.0 dedicates the work to the public domain and waives copyright and related
rights worldwide. The CC0 deed states: *"You can copy, modify, distribute and
perform the work, even for commercial purposes, all without asking permission."*
The repository ships the complete CC0 legal code in its `LICENSE` file, and the
GitHub repository page identifies the licence as CC0-1.0. This permits:

- commercial use;
- redistribution of the raw sample files in an open-source repository;
- bundling the files in a distributed application;
- modification and processing.

Attribution is not required by CC0, but is recorded here and in the manifest as
a courtesy.

> **Auxiliary percussion note:** the Virtuosity Drums README credits its
> auxiliary percussion to VSCO 2 Pro (Versilian Studios) and Karoryfer Samples.
> The Virtuosity Drums repository distributes the complete library, including
> those percussion recordings, under CC0 1.0. The three `perc` selections below
> come from that CC0 distribution.

## Files used

All source paths are relative to the pinned commit. Source files are 48 kHz /
24-bit FLAC (drum kit) or 44.1 kHz / 16-bit WAV (auxiliary percussion).

| DAWgify asset | Source file | Mic / articulation | Selection |
| --- | --- | --- | --- |
| `core.drums.acoustic-room-kick` | `Samples/room/kick/room_kick_snoff_vl3_rr1.flac` | room mic, kick snares-off | vl3/4, rr1 |
| `core.drums.acoustic-room-snare` | `Samples/room/snare/room_snare_center_vl24.flac` | room mic, snare centre | vl24/36 |
| `core.drums.acoustic-room-hatClosed` | `Samples/room/hh/room_hh_closed_vl3_rr1.flac` | room mic, closed hi-hat | vl3/4, rr1 |
| `core.drums.acoustic-room-hatOpen` | `Samples/room/hh/room_hh_open_vl3_rr1.flac` | room mic, open hi-hat | vl3/4, rr1 |
| `core.drums.acoustic-room-perc` | `Samples/perc/close/cowbell/Cowbell1_Normal_v2_rr1_Close.wav` | close mic, cowbell | v2/3, rr1 |
| `core.drums.mpc60-boombap-kick` | `Samples/mid/kick/mid_kick_snon_vl3_rr1.flac` | mid mic, kick snares-on | vl3/4, rr1 |
| `core.drums.mpc60-boombap-snare` | `Samples/snaremic/snare/snaremic_snare_center_vl24.flac` | snare mic, snare centre | vl24/36 |
| `core.drums.mpc60-boombap-hatClosed` | `Samples/oh/hh/oh_hh_closed_vl3_rr1.flac` | overhead mic, closed hi-hat | vl3/4, rr1 |
| `core.drums.mpc60-boombap-hatOpen` | `Samples/oh/hh/oh_hh_open_vl3_rr1.flac` | overhead mic, open hi-hat | vl3/4, rr1 |
| `core.drums.mpc60-boombap-perc` | `Samples/perc/close/claves/Claves1_Hit_v2_rr1_Close.wav` | close mic, claves | v2/3, rr1 |
| `core.drums.lofi-tape-kick` | `Samples/lofi/kick/lofi_kick_snoff_vl3_rr1.flac` | lofi mic, kick snares-off | vl3/4, rr1 |
| `core.drums.lofi-tape-snare` | `Samples/lofi/snare/lofi_snare_center_vl24.flac` | lofi mic, snare centre | vl24/36 |
| `core.drums.lofi-tape-hatClosed` | `Samples/lofi/hh/lofi_hh_closed_vl3_rr1.flac` | lofi mic, closed hi-hat | vl3/4, rr1 |
| `core.drums.lofi-tape-hatOpen` | `Samples/lofi/hh/lofi_hh_open_vl3_rr1.flac` | lofi mic, open hi-hat | vl3/4, rr1 |
| `core.drums.lofi-tape-perc` | `Samples/perc/close/tambourine/Tamb1_Shake_rr1_Close.wav` | close mic, tambourine shake | rr1 |

## Processing

Every delivered file was produced from the source recording with this fixed
chain:

1. Decode with ffmpeg to 48 kHz mono float32 (stereo sources are downmixed;
   44.1 kHz percussion is resampled to 48 kHz).
2. Remove DC offset (subtract the mean).
3. Trim leading silence at an onset threshold of -60 dBFS and trailing silence
   at -66 dBFS + 100 ms.
4. Apply the kit-specific character pass, where applicable:
   - **Acoustic Room:** none. The natural room/close mic character is preserved.
   - **MPC60 Boom-Bap:** pre-normalise to 0 dBFS so the 12-bit grid is fully
     used; 12-bit quantisation (2,048 steps) with deterministic 1 LSB TPDF
     dither (fixed seed); 4th-order 18 kHz low-pass. This is an MPC60-style
     *character pass* on a real recording, not a claim that the source was
     recorded on an MPC60.
   - **Lo-Fi Tape:** 2nd-order 30 Hz high-pass (rumble removal), 2nd-order
     11 kHz low-pass (tape bandwidth limit), soft saturation
     `tanh(x * 1.6) / tanh(1.6)` (tape/console-style).
5. Cap the one-shot length at a lane-appropriate maximum: kick 2.0 s, snare
   1.5 s, closed hat 0.7 s, open hat 3.0 s, perc 1.5 s. If a natural tail is
   longer, an 80 ms fade-out is applied at the cap.
6. Apply a 1 ms fade-in and 10 ms fade-out.
7. Peak-normalise to -1.0 dBFS (0.891251 linear).
8. Write 24-bit PCM WAV at 48 kHz mono.

No pitch shifting, time stretching, sample replacement or synthetic layering was
applied. The source performance and mic character are preserved apart from the
documented processing.

## Validation

- `ffprobe` confirms every delivered file is `pcm_s24le`, 48,000 Hz, 1 channel,
  24-bit.
- Measured peak is -1.00 dBFS; no sample reaches full scale, so there is no
  clipping.
- Measured RMS is between -19.97 and -34.80 dBFS; every file is audible and
  non-silent.
- Durations are between 0.168 s and 3.000 s.
- SHA-256, ffprobe details, source URL, source SHA-256, licence and intended
  DAWgify asset id are recorded per file in `../manifest.json`.

## What remains synthetic

- **TR-808 Trap, TR-909 House and Stadium 808 (all 18 lanes):** these are
  electronic drum-machine/808-style kits. The authentic source is machine
  synthesis, and no redistribution-permitted TR-808/TR-909 sample set with
  verifiable provenance was selected in this pass.
- **All six `sub808` lanes, including Acoustic Room, MPC60 Boom-Bap and Lo-Fi
  Tape:** the 808 sub is an electronic bass-drum voice; the acoustic recordings
  do not contain an 808. The existing generated sub is retained so the lane
  stays usable.

These are documented as `KEEP_SYNTHETIC` in `../manifest.json`; no fabricated
"real" replacement was substituted.

## Attribution text

> Virtuosity Drums by Versilian Studios and Karoryfer Samples, performed by
> Austin McMahon at Virtuosity Musical Instruments, Boston, MA. Licensed CC0 1.0.
> Source: <https://github.com/sfzinstruments/virtuosity_drums> (commit
> `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`).
