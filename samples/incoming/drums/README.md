# DAWgify Core drums — real sample intake

Licence-cleared real drum and percussion one-shots for the DAWgify Core drum
matrix. This folder is an **intake bundle only**: it does not modify app code,
generated pack files, live sessions, or installed plugins.

## What is here

| Path | Contents |
| --- | --- |
| `audio/` | 15 real 48 kHz mono 24-bit WAV one-shots |
| `manifest.json` | One row per core drum asset (36 total), including source URL, author, licence, attribution, SHA-256, ffprobe details, processing, validation and intended DAWgify asset id |
| `licenses/` | CC0 legal code, CC0 deed snapshot, source README, pinned commit/tree records, repository page snapshot and `SOURCES.md` |
| `README.md` | This file |

## Coverage

| Kit | Real replacements | Kept synthetic | Notes |
| --- | --- | --- | --- |
| Acoustic Room | 5/6 | `sub808` | Real room-mic kit; the 808 sub voice is electronic |
| MPC60 Boom-Bap | 5/6 | `sub808` | Real close/overhead-mic kit with a documented 12-bit character pass |
| Lo-Fi Tape | 5/6 | `sub808` | Real lofi-mic kit with documented tape-style processing |
| TR-808 Trap | 0/6 | all 6 | Authentic 808 machine sound is synthetic; no verified redistribution-permitted machine set selected |
| TR-909 House | 0/6 | all 6 | Authentic 909 machine sound is synthetic; no verified redistribution-permitted machine set selected |
| Stadium 808 | 0/6 | all 6 | Original electronic 808-style kit with no acoustic counterpart |

**Totals:** 15 real recordings, 21 `KEEP_SYNTHETIC`, 0 blocked.

Every delivered file maps to an existing asset id and existing source path:

- `core.drums.acoustic-room-{kick,snare,hatClosed,hatOpen,perc}`
- `core.drums.mpc60-boombap-{kick,snare,hatClosed,hatOpen,perc}`
- `core.drums.lofi-tape-{kick,snare,hatClosed,hatOpen,perc}`

The intended destination for integration is the matching
`src/library/packs/core/audio/drums/<kit>-<lane>.wav`. Keep the asset ids and
kit lane maps unchanged so saved sessions continue to resolve.

## Source and licence

All real files come from **Virtuosity Drums** by Versilian Studios and Karoryfer
Samples, performed by Austin McMahon at Virtuosity Musical Instruments, Boston,
MA.

- Repository: <https://github.com/sfzinstruments/virtuosity_drums>
- Pinned commit: `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`
- Licence: **CC0 1.0 Universal** (public domain dedication)
- Licence URL: <https://creativecommons.org/publicdomain/zero/1.0/>

CC0 permits commercial use, modification, redistribution of the raw files in an
open-source repository, and bundling in a distributed application. The full CC0
legal code shipped by the repository is saved in
`licenses/virtuosity-drums-LICENSE-CC0-1.0.txt`; the CC0 deed and repository
licence display are also saved. See `licenses/SOURCES.md` for the exact source
paths, per-file selection and attribution text.

Attribution (courtesy; not required by CC0):

> Virtuosity Drums by Versilian Studios and Karoryfer Samples, performed by
> Austin McMahon at Virtuosity Musical Instruments, Boston, MA. Licensed CC0 1.0.
> Source: <https://github.com/sfzinstruments/virtuosity_drums> (commit
> `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`).

Auxiliary percussion in Virtuosity Drums is credited to VSCO 2 Pro (Versilian
Studios) and Karoryfer Samples; the Virtuosity Drums repository distributes the
complete library under CC0 1.0.

## Processing

Every file was produced from the source recording with a fixed, documented
chain:

1. Decode with ffmpeg to 48 kHz mono float32 (stereo room/overhead sources are
   downmixed; 44.1 kHz percussion is resampled to 48 kHz).
2. Remove DC offset (mean subtraction).
3. Trim leading silence at -60 dBFS and trailing silence at -66 dBFS + 100 ms.
4. Kit-specific character pass:
   - **Acoustic Room:** none; preserves the natural room/close mic character.
   - **MPC60 Boom-Bap:** pre-normalise to 0 dBFS, 12-bit quantisation
     (2,048 steps) with deterministic 1 LSB TPDF dither, then 4th-order 18 kHz
     low-pass. This is an MPC60-style character pass on a real recording, not a
     claim that the source was recorded on an MPC60.
   - **Lo-Fi Tape:** 2nd-order 30 Hz high-pass, 2nd-order 11 kHz low-pass, soft
     saturation `tanh(x * 1.6) / tanh(1.6)`.
5. Cap one-shot length by lane: kick 2.0 s, snare 1.5 s, closed hat 0.7 s, open
   hat 3.0 s, perc 1.5 s. An 80 ms fade-out is applied where a natural tail is
   longer.
6. 1 ms fade-in and 10 ms fade-out.
7. Peak-normalise to -1.0 dBFS (0.891251 linear).
8. Write 24-bit PCM WAV at 48 kHz mono.

No pitch shifting, time stretching, synthetic layering or sample replacement was
used. The 808 sub lanes are not derived from these recordings.

## Validation

Each file was checked with `ffprobe` and an audible/non-silent analysis:

- `pcm_s24le`, 48,000 Hz, 1 channel, 24-bit — all 15 files.
- Measured peak: **-1.00 dBFS**; zero clipped samples.
- Measured RMS: **-19.97 to -34.80 dBFS**; every file is audible and non-silent.
- Duration: 0.168 s to 3.000 s; finite samples; no DC offset.
- SHA-256, source SHA-256, source URL, source probe and per-file validation are
  in `manifest.json`.

## Why some lanes stay synthetic

- **TR-808 Trap / TR-909 House / Stadium 808:** these are electronic
  drum-machine or 808-style kits. Their authentic source is synthesis. This pass
  did not verify a licence-clear TR-808/TR-909 recording set that explicitly
  permits raw-file redistribution, so the existing generated one-shots remain.
- **All `sub808` lanes:** an 808 sub-bass drum is an electronic voice. The
  acoustic kit recordings used for the other five lanes do not contain an 808.
  The generated sub is retained so every kit keeps a complete six-lane map.

These decisions are recorded per asset as `KEEP_SYNTHETIC` in `manifest.json`.
No synthetic stand-in is presented as a real recording.

## Existing instrument content

`src/instruments/content` was inspected for reusable CC0 material. It contains
melodic multisamples (upright piano, violin/cello sections, trumpet, French
horn, nylon guitar, kalimba, bagpipe) from FreePats and VSCO 2 CE, not drum-kit
one-shots. No file there matched the kick/snare/hat/perc lanes, so nothing was
reused from that folder. The drum sources above come from Virtuosity Drums,
which is the preferred CC0 drum library for this task.

## Integration note

To integrate later, replace only the audio bytes at the mapped
`src/library/packs/core/audio/drums/<kit>-<lane>.wav` path, then regenerate
`generated.ts`, waveform peaks, durations and the licence register as described
in `docs/SAMPLE-SOURCING-PLAN.md`. Do not change asset ids or `kitLanes` mappings.
This intake deliberately leaves those steps to the integration workstream.
