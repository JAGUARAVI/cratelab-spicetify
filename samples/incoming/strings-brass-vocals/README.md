# Strings, brass and vocals — incoming sample set

Real, licence-clear recordings for the DAWgify Core string/choir/brass/vocal
targets. Every delivered WAV is a real recording (no formant synthesis, no
Spotify/demo captures) edited to **48 kHz, mono, 24-bit PCM**, trimmed,
faded, peak-normalised to **−1.0 dBFS** and checked for clipping.

- `manifest.json` — one record per delivered file: source URL, author, licence
  and licence URL, attribution, commercial-use/redistribution basis, evidence
  paths, source SHA-256 and format, delivered SHA-256 and ffprobe details,
  measured root/key, exact pitch shift, and processing.
- `audio/` — 20 WAVs (17 core targets + 3 optional string-ensemble one-shots).
- `licenses/` — CC0/CC-BY legal-code snapshots, source licence pages and
  HTML/text captures, `EVIDENCE.md`, and `ATTRIBUTION.md`.

## Coverage

| Target | Status | Root / key | Notes |
| --- | --- | --- | --- |
| `core.instruments.choir-pad-f3` | READY | F3 | Two independent 60–70 voice crowd “ahh” takes on F, summed |
| `core.instruments.string-pad-a3` | READY | A3 | VSCO Violin Section sustain, one octave down |
| `core.instruments.brass-stab-c3` | READY | C3 | Real three-layer voicing: trombone + horn on C3, trumpet C4 |
| `core.instruments.trumpet-g3` | READY | G3 | VSCO Trumpet susvib, one octave down |
| `core.instruments.horn-swell-f2` | READY | F2 | VSCO F Horn sustain, one octave down, slow swell envelope |
| `core.instruments.pizzicato-g2` | COORDINATED_EXTERNAL | G2 | Keys/mallets workstream already delivered a real VSCO contrabass pizz G2; not duplicated here |
| `core.vocals.ooh-c3` | READY | C3 | Crowd “ooh” |
| `core.vocals.aah-c3` | READY | C3 | Crowd “aah” |
| `core.vocals.eh-c3` | READY | C3 | Crowd “eh” |
| `core.vocals.mm-c3` | READY | C3 | Crowd hum (“mmm”) |
| `core.vocals.hey-c3` | READY | C3 register | Real low shout; f0 glides ≈A2–D#3 |
| `core.vocals.yeah-c3` | READY | C3 register | Real low shout; f0 glides ≈A2–C#3 |
| `core.vocals.oh-c3` | READY | C3 | Crowd “oh” |
| `core.vocals.ooh-stack-c3` | READY | C3 | Two independent crowd “ooh” takes: root C3 + open fifth G3 |
| `core.vocals.aah-stack-c3` | READY | C3 | Two independent crowd “aah” takes: root C3 + open fifth G3 |
| `core.vocals.breathy-ah-c4` | READY | C4 | VocalSet female1 soft pianissimo “a”; **CC BY 4.0 attribution required** |
| `core.vocals.riff-fmin` | READY | F minor | Real sung scat phrase, untransposed |
| `core.vocals.riff-amin` | READY | A minor | Same real scat performance, +4 semitones to A minor |

Optional extras (not core target ids):

| Optional file | Root | Source |
| --- | --- | --- |
| `optional.strings.violin-ensemble-c4` | C4 | VSCO Violin Section sustain |
| `optional.strings.viola-ensemble-a3` | A3 | VSCO Viola Section sustain |
| `optional.strings.cello-ensemble-a2` | A2 | VSCO Cello Section sustain |

## Sources and licences

| Source | Used for | Licence | Evidence |
| --- | --- | --- | --- |
| [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) | String sustains, brass, optional string one-shots | CC0 1.0 | `licenses/vsco-LICENSE-CC0.txt`, `licenses/vsco-README.md` |
| [GameSoundCon 2024 Walla](https://www.shanevincentsound.com/recordings/20241030) by Shane Vincent | Crowd choir/ooh/aah/eh/mm/oh | CC0 1.0 | `licenses/GameSoundCon2024-ShaneVincent-page.txt`, `licenses/Freesound-GameSoundCon2024-AKG214-pack.txt` |
| [Producer Space CC0 library](https://archive.org/details/producer-space-cc0-sample-library) | Hooks (“hey”, “yeah”) and scat riffs | CC0 1.0 | `licenses/ProducerSpace-license.txt`, `licenses/producerspace-archive-metadata.json` |
| [VocalSet v1.1](https://zenodo.org/records/1203819) (Wilkins et al., ISMIR 2018) | Breathy female “ah” | CC BY 4.0 | `licenses/vocalset-zenodo-record.json`, `licenses/CC-BY-4.0-legalcode.txt`, `licenses/ATTRIBUTION.md` |

All sources permit commercial use and raw-file redistribution in an
open-source repository/bundled app. No CC-NC, CC-ND or CC-SA-only material was
used. The rejected-source list (Sonatina SSO, Choral Singing Dataset NC,
AI-generated “choir” effects, synth choir patches, Freesound login-only
originals) is in `licenses/EVIDENCE.md`.

**Attribution requirement:** only `core.vocals.breathy-ah-c4.wav` is CC BY 4.0.
The required credit and modification notice are in `licenses/ATTRIBUTION.md`
and in the manifest. All other files are CC0; courtesy credits are listed but
are not legally required.

## Processing

Common path:

1. Decode the source to float (stereo sources are averaged equally to mono).
2. Resample to 48 kHz.
3. Optional pitch shift/tune with FFmpeg `rubberband` (`pitchq=quality`;
   formant preserved for small vocal shifts, shifted for octave-down
   instrument transpositions).
4. Onset trim; source-appropriate fades.
5. 30–35 Hz high-pass; peak-normalise to −1.0 dBFS (no limiting).
6. Write 24-bit PCM WAV, mono, 48 kHz.

Per-file details, including exact cent shifts, are in `manifest.json`.

### Why some VSCO files are transposed an octave

VSCO’s note labels are one octave below scientific pitch (their `A3` file
sounds A4 = 440 Hz). The DAWgify targets use standard scientific pitch
(C4 = 261.6 Hz), so the VSCO sources used here are transposed −12 semitones to
the asset’s actual root. The brass stab is a real section voicing: trombone and
horn at C3, trumpet doubling C4.

### Vocal pitch and shout caveats

- The crowd vowels are real multi-voice recordings. They retain the
  conference-room ambience of the source; this is audible as a natural hall
  sound on the pad. No denoiser or reverb was added.
- “Hey” and “Yeah” are real shouts with a downward pitch glide. Their f0 is not
  a stable equal-tempered note; the manifest reports the range and the C3
  register, not a false single-pitch claim.
- The two stacks are two-take crowd harmony stacks: one real take at the root
  (C3) and the second real take transposed to the open fifth (G3). The fifth is
  a transposition of a real recording, not a separately sung harmony part and
  not a synthetic oscillator/formant source; the manifest says so per file.
- `riff-fmin` and `riff-amin` are the same real scat performance, the second
  transposed +4 semitones. This keeps both key versions in a performed minor
  idiom; the phrase is chromatic by nature.

## Validation

Every file was checked with `ffprobe` and sample-level analysis:

- 20/20 files: `pcm_s24le`, 48 000 Hz, 1 channel, 24-bit.
- Peak exactly −1.0 dBFS; zero samples at/above full scale; no clipping.
- No NaNs, no DC offset beyond the high-pass, non-silent.
- Measured pitch for sustained files is within a few cents of the target
  (see manifest); riffs are reported by key and f0 range.
- SHA-256 and byte size are recorded for every delivered file.

## Coordination

`samples/incoming/keys-mallets/manifest.json` already contains
`core.instruments.pizzicato-g2` (status `REPLACED`, a real CC0 VSCO Solo
Contrabass pizz G2). This workstream did **not** duplicate that target id.
If the integration step needs a string-section pizz instead, the keys/mallets
file is the one to use.

## Integration notes

- Keep the asset ids unchanged; use the `file` paths and `rootNote`/`key`
  values from `manifest.json`.
- The pack is mono by design. If a stereo width stage is desired, do it in the
  sampler/FX, not by duplicating these files.
- The CC BY 4.0 attribution for `core.vocals.breathy-ah-c4` must ship with the
  app credits/notice.
