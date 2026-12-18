# Keys, mallets, plucked and guitar one-shots — incoming real-sample set

This folder contains **18 real recordings** proposed as replacements for the
synthetic Core instrument one-shots listed in `docs/SAMPLE-SOURCING-PLAN.md`.
Every file is a real acoustic, electromechanical or performed recording; nothing
here is synthesised. All sources are CC0 1.0 / public domain or CC BY 3.0/4.0,
with explicit commercial-use and raw-file redistribution rights.

- Workstream: `keys-mallets`
- Assets replaced: **18 of 18** requested
- Audit status: **18 ACCEPTED, 0 PENDING, 0 BLOCKED**
- Kept synthetic: **0** — no requested keys/mallet/pluck target was left synthetic
- Output: 48 kHz, mono, 24-bit PCM WAV, trimmed, peak-normalised to −1.0 dBFS
- Validation: all 18 files pass `ffprobe` format checks and a non-silence/clipping
  check; see `manifest.json` → `validation`.

## Audit follow-up (2026-12-19)

1. **Celesta licence conflict resolved.** The previous SSO Celeste depended on a
   folder README claiming CC0 while the repository top-level licence is Sampling
   Plus 1.0. That source and all SSO evidence files were removed. `celesta-a4` is
   now a direct **Freesound Macsat-Rd** celesta sound whose individual sound page
   is CC0 1.0 — no conflicting top-level library licence. Status: **ACCEPTED**.
2. **Greg Sullivan evidence added.** `licenses/GregSullivan-E-Pianos-README.md`
   (the CC BY 3.0 grant and attribution request) is saved and is now the Wurli's
   `licenseEvidenceFile`; the full `LICENSE` is retained as supporting evidence.
3. **All 18 outputs re-measured** with an independent harmonic-median method.
   Assets more than 10 cents from target were pitch-corrected with Rubber Band 3
   formant-preserving shifts and re-hashed: **celesta** (was +10.8 → 0.0),
   **mallet** (was +12.8 → 0.0), **muted** (replaced, was ambiguous → 0.0).
   Every other asset is within ±8.7 cents; exact residuals are in the manifest.
4. **Lossy previews:** original Freesound WAV downloads still return
   `302 → /home/login/` without an account, so no upgrade was possible. Seven
   preview-sourced assets remain explicitly flagged as lossy.
5. **Changed assets:** `celesta-a4`, `mallet-f4`, `muted-pluck-e2` (audio and
   hashes) and `wurlitzer-e3` (evidence reference only).

## Replacement table

| DAWgify asset id | Output file | Real source | Licence | Source → target | Source quality |
| --- | --- | --- | --- | --- | --- |
| `core.instruments.upright-c2` | `audio/bass/upright-c2.wav` | VSCO 2 CE — Solo Contrabass pizzicato, C1 (sounding C2) | CC0-1.0 | C2 → C2, 0 st | lossless |
| `core.instruments.rhodes-c3` | `audio/keys/rhodes-c3.wav` | jRhodes3d — 1977 Rhodes Mark I Stage 73, D3 | CC-BY-4.0 | D3 → C3, −2 st | lossless |
| `core.instruments.wurlitzer-e3` | `audio/keys/wurlitzer-e3.wav` | Greg Sullivan E-Pianos — Wurlitzer EP200, E3 | CC-BY-3.0 | E3 → E3, 0 st | lossless |
| `core.instruments.vintage-organ-g3` | `audio/keys/vintage-organ-g3.wav` | Freesound `hammondman` — Hammond tonewheel organ, g3 | CC0-1.0 | G3 → G3, 0 st | lossy preview* |
| `core.instruments.glass-bell-c5` | `audio/keys/glass-bell-c5.wav` | FreePats Glass — tuned water glass, C5 | CC0-1.0 | C5 → C5, 0 st | lossless |
| `core.instruments.celesta-a4` | `audio/keys/celesta-a4.wav` | Freesound `Macsat-Rd` — Celesta, Medium A | CC0-1.0 | A4 +10.8¢ → A4, −0.11 st | lossy preview* |
| `core.instruments.mallet-f4` | `audio/keys/mallet-f4.wav` | VCSL Xylophone — medium mallets, G3 (sounding G4) | CC0-1.0 | G4 → F4, −2.13 st | lossless |
| `core.instruments.music-box-c5` | `audio/keys/music-box-c5.wav` | Freesound `folkman` — mechanical music box, D 3 (sounding D5) | CC0-1.0 | D5 → C5, −2 st | lossy preview* |
| `core.instruments.nylon-g3` | `audio/pluck/nylon-g3.wav` | FreePats Spanish Classical Guitar — G3 | CC0-1.0 | G3 → G3, 0 st | lossless |
| `core.instruments.koto-a3` | `audio/pluck/koto-a3.wav` | Freesound `--DeletedUser--` — Koto C4 | CC0-1.0 | C4 → A3, −3 st | lossy preview* |
| `core.instruments.harp-c4` | `audio/pluck/harp-c4.wav` | VCSL Folk Harp (Etherealwinds) — C3 (sounding C4) | CC0-1.0 | C4 → C4, 0 st | lossless |
| `core.instruments.kalimba-e4` | `audio/pluck/kalimba-e4.wav` | FreePats Kalimba — tine 3 | CC0-1.0 | E4 → E4, −0.42 st | lossless |
| `core.instruments.marimba-c4` | `audio/pluck/marimba-c4.wav` | VCSL Marimba — outrigger loud, G2 (sounding G3) | CC0-1.0 | G3 → C4, +5 st | lossless |
| `core.instruments.pizzicato-g2` | `audio/pluck/pizzicato-g2.wav` | VSCO 2 CE — Solo Contrabass pizzicato, G#1 (sounding G#2) | CC0-1.0 | G#2 → G2, −1 st | lossless |
| `core.instruments.clean-chord-g` | `audio/pluck/clean-chord-g.wav` | Freesound `Black_River_Phonogram` — Acoustic Japan Guitar FG-151, G chord | CC0-1.0 | G2/G major → G2/G major, 0 st | lossy preview* |
| `core.instruments.muted-pluck-e2` | `audio/pluck/muted-pluck-e2.wav` | Freesound `SpeedY` — distorted palm-muted low E | CC0-1.0 | E2 +13.7¢ → E2, −0.09 st | lossy preview* |
| `core.instruments.slide-a3` | `audio/pluck/slide-a3.wav` | Freesound `oso79` — Guitar glissando D3 to A3 | CC0-1.0 | D3→A3 gesture, root A3, 0 st | lossy preview* |
| `core.instruments.reverse-guitar-c4` | `audio/pluck/reverse-guitar-c4.wav` | FreePats Spanish Classical Guitar — C4, reversed | CC0-1.0 | C4 → C4, 0 st | lossless |

\* **Lossy-preview flag — seven assets.** Freesound's original-WAV download
requires an account login (`302` to `/home/login/`), so these are the public HQ
preview MP3s (186–192 kbps; organ 32 kHz, celesta 48 kHz stereo, others 44.1 kHz),
re-encoded to 48 kHz/24-bit. They are licence-clear CC0 and sound in tune at the
root, but they are **lossy sources**. They are flagged in `manifest.json` under
`lossyPreviewAssets`; the CC0 licence permits upgrading to the original WAV later
without re-clearance.

## Notes on specific substitutions

- **`celesta-a4`** now comes from a direct Freesound CC0 sound page
  (`Macsat-Rd`, sound 420489), not from SSO. The old SSO Celeste and its
  conflicting top-level Sampling Plus 1.0 evidence were removed. The source is a
  lossy HQ preview and was pitch-corrected from +10.8 cents to exact A4.
- **`muted-pluck-e2`** is now a real distorted palm-muted low-E guitar note
  (`SpeedY`, sound 12037). The previous `E Note_mute` take had internally
  inconsistent partials; it was removed from the accepted set. The replacement is
  pitch-corrected from +13.7 cents to exact E2.
- **`mallet-f4`** uses a real **xylophone** bar (medium mallets), pitch-corrected
  to exact F4. The initial −2 st pass measured +12.8 cents sharp and was replaced
  with a −2.13 st formant-preserving pass.
- **`glass-bell-c5`** is the closest licence-clear real glass recording found:
  FreePats' tuned **glasses of water**, not a struck glass bell. It has a genuine
  glass resonance and is pitched at C5. If a true struck glass bell is required,
  this should stay flagged for a dedicated recording rather than be relabelled.
- **`vintage-organ-g3`** is a real **Hammond tonewheel** organ note, not the
  setBfree/FreePats organ emulation. The source preview is 32 kHz MP3.
- **`clean-chord-g`** is a single strummed acoustic **G-major** chord; the first
  strum is trimmed. The asset's root remains G2 / G major.
- **`slide-a3`** is a complete slide gesture from D3 up to A3; the sustained root
  is A3. It is not a static A3 note with a fake pitch envelope.
- **`reverse-guitar-c4`** is a real C4 nylon-guitar recording reversed after
  trimming. The reversal is processing of a real recording, not synthesis.
- **`kalimba-e4`** was measured at 337.6 Hz (+42 cents) and retuned by −0.42
  semitone to equal-tempered E4 (329.63 Hz).

## Attribution

CC0 sources need no attribution; the credits below are courtesy credits. **CC BY
sources require the credit lines below to be shown in DAWgify's about/credits
surface and retained in the licence register.**

### Required CC BY attribution

- **Rhodes (`core.instruments.rhodes-c3`)** — *jRhodes3d*, 1977 Rhodes Mark I
  Stage 73 samples by **Jeffrey Learman**, <https://github.com/sfzinstruments/jlearman.jRhodes3d>,
  licensed **CC BY 4.0**, <https://creativecommons.org/licenses/by/4.0/>.
- **Wurlitzer (`core.instruments.wurlitzer-e3`)** — *Greg Sullivan's E-Pianos*
  (Wurlitzer EP200), samples by **Greg Sullivan** (<http://www.sullivang.net/>),
  SFZ mapping by **kinwie**, licensed **CC BY 3.0 Unported**,
  <https://creativecommons.org/licenses/by/3.0/>. Licence evidence:
  `licenses/GregSullivan-E-Pianos-README.md` and
  `licenses/GregSullivan-E-Pianos-LICENSE.txt`.

### CC0 courtesy credits

- VSCO 2 Community Edition — Sam Gossner, Simon Dalzell; sample cutting Elan
  Hickler. <https://github.com/sgossner/VSCO-2-CE>
- VCSL (Versilian Community Sample Library) — Versilian Studios LLC and
  contributors. <https://github.com/sgossner/VCSL>
- FreePats Glass — Roberto. <https://freepats.zenvoid.org/ChromaticPercussion/glass.html>
- FreePats Spanish Classical Guitar — Roberto.
  <https://freepats.zenvoid.org/Guitar/acoustic-guitar.html>
- FreePats Kalimba — Xavimart, Gonzalo, Roberto.
  <https://freepats.zenvoid.org/Ethnic/kalimba.html>
- Freesound: **hammondman** (333759), **Macsat-Rd** (420489), **folkman**
  (70183), **--DeletedUser--** (223958), **Black_River_Phonogram** (420954),
  **SpeedY** (12037), **oso79** (328880). All CC0 1.0.

## Processing

Common chain (applied to all 18 outputs):

1. decode the source to mono 48 kHz float;
2. 2nd-order Butterworth high-pass at 25 Hz (removes DC/rumble, preserves C2);
3. onset trim at −55 dBFS with 6 ms pre-roll; tail trim at −68 dBFS;
4. 3 ms fade-in and 20 ms fade-out;
5. pitch shift where needed with **Rubber Band 3** in formant-preserving mode;
6. peak-normalise to **−1.0 dBFS** (no limiter, no clipping);
7. write **24-bit PCM WAV, 48 kHz, mono**.

`reverse-guitar-c4` is trimmed and normalised, reversed, given a 3 ms fade-in and
15 ms fade-out at the reversed ends, then re-normalised. Exact per-file
transpositions and source pitches are in `manifest.json`.

## Tuning

Every output was re-measured after processing with an independent harmonic-median
method: the strongest spectral peak near each of harmonics 1–6 of the target is
interpolated, `f0 = peak/k`, and the median of the retained harmonics is taken.
This resolves the room-mode/sideband ambiguity that a single FFT peak can show on
bass and guitar notes.

Assets more than 10 cents from target were pitch-corrected to exact equal
temperament and re-hashed: **celesta** (0.0¢), **mallet** (0.0¢), **muted** (0.0¢).
The remaining residuals are documented in `manifest.json` and are all within
±8.7 cents:

| Asset | Residual | Asset | Residual |
| --- | ---: | --- | ---: |
| upright-c2 | +0.5¢ | harp-c4 | −2.8¢ |
| rhodes-c3 | +7.2¢ | kalimba-e4 | −1.2¢ |
| wurlitzer-e3 | +4.6¢ | marimba-c4 | −0.8¢ |
| vintage-organ-g3 | +1.9¢ | pizzicato-g2 | +8.6¢ |
| glass-bell-c5 | −0.9¢ | clean-chord-g | −2.1¢ |
| music-box-c5 | −1.8¢ | slide-a3 | −8.4¢ |
| nylon-g3 | +4.4¢ | reverse-guitar-c4 | +8.7¢ |
| koto-a3 | 0.0¢ | | |

Because the app does not apply a per-asset tune offset, these are the pitches the
files will have when loaded. All are within ±9 cents; the three outliers above
were corrected to 0.

## Validation

Every output was checked with `ffprobe` and a sample-level scan:

- codec `pcm_s24le`, 48 000 Hz, 1 channel, 24-bit;
- peak exactly −1.0 dBFS (no sample ≥ 0 dBFS, no clipping);
- RMS between −30.8 and −8.9 dBFS (non-silent; the quietest is the short music-box
  tine, which is peak-normalised by design);
- finite samples only, no NaN/Inf; negligible DC offset;
- SHA-256 recorded per file in `manifest.json`.

## Integration

The incoming audio mirrors the Core pack's relative paths
(`bass/`, `keys/`, `pluck/`) so accepted files can be copied over the matching
`src/library/packs/core/audio/...` assets without changing asset ids. After copying:

1. set each asset's `rootNote` to the target note in the table (the files are
   already at that pitch);
2. refresh `durationSec`, `channels`, `sampleRate`, `sizeBytes` and
   `waveformPeaks` from the new WAVs;
3. update `src/library/packs/LICENSES.md` and `NOTICE.md` with the CC BY lines
   above, and change `license`/`author`/`source` away from `original`;
4. keep `glass-bell-c5` flagged as a tuned-glass substitute and the seven
   `lossy-preview` files flagged until lossless originals are substituted.

No app code, generated pack file, live session or installed package was modified
by this workstream.

## Folder contents

```
samples/incoming/keys-mallets/
  manifest.json          # per-file provenance, licences, hashes, ffprobe, roots
  audio/                 # 18 × 48 kHz mono 24-bit WAV
  licenses/              # CC0/CC BY legal texts + upstream/source evidence
  README.md              # this file
```
