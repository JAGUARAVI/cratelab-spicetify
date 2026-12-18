# Delivery export — formats, dither, true peak and metadata

C6 replaces the WAV-only hand-off with a real delivery pipeline. Every format
is produced in the browser by code in this repository or by the browser's own
codec; there is **no native ffmpeg requirement and no backend**.

- Source: `src/audio/export/` (WAV, FLAC, dither, true peak, loudness,
  containers, codecs, presets, orchestration).
- UI: **Export** button in the workspace header → `src/ui/ExportDialog.tsx`.
- Agent: `export_audio` (and `export_analysis_midi` for sample MIDI).

---

## 1. Format matrix

| Format | Implementation | Status | Notes |
|---|---|---|---|
| WAV 16-bit PCM | `wav.ts` + `dither.ts` | **Shipped** | TPDF or noise-shaped dither, `LIST/INFO` metadata, optional `smpl` loop chunk |
| WAV 24-bit PCM | `wav.ts` | **Shipped** | Dither optional (default TPDF), bit-exact |
| WAV 32-bit float | `wav.ts` | **Shipped** | IEEE float, `fact` chunk, lossless |
| FLAC 16-bit | `flac.ts` (hand-written encoder) | **Shipped** | Fixed predictors 0–4, partitioned Rice, CRC-8/16, STREAMINFO MD5, VORBIS_COMMENT |
| FLAC 24-bit | `flac.ts` | **Shipped** | Same encoder at 24-bit |
| Ogg Opus | WebCodecs `AudioEncoder` → `containers.ts` Ogg muxer | **Shipped where the browser exposes Opus** | Ogg pages with CRC-32, OpusHead/OpusTags, EOS; fallback to MediaRecorder Ogg/Opus |
| AAC-LC | WebCodecs `AudioEncoder` → ADTS wrapper | **Shipped where the browser exposes AAC** | ADTS frames, 44.1/48 kHz; MediaRecorder M4A fallback |
| MP3 | — | **Not shipped** | See the blocker below; the export dialog disables it and the agent returns `FEATURE_UNAVAILABLE` |

### Why FLAC is hand-written

FLAC is fully specified and royalty-free, so a correct encoder is possible in
~900 lines with no third-party code. It is verified in tests against the
reference `flac` decoder: `flac -t` (which validates the stored MD5) and a
decode round-trip compared sample-by-sample with the quantiser output is
**bit-exact at 16 and 24 bits**.

### The MP3 blocker (exact)

Browsers expose an MP3 *decoder* only. No browser API can encode MP3, and there
is no permissively licensed pure-JS/WASM MP3 encoder: the practical choices
(LAME, lamejs, libmp3lame) are **LGPL-2.1**, which would require vendoring a
third-party binary/WASM and distributing relinkable objects — incompatible with
this dependency-free MIT build and its licence audit. The dialog therefore
shows MP3 disabled with this explanation, and `export_audio({format:"mp3"})`
returns:

```
{ ok: false, code: "FEATURE_UNAVAILABLE", error: "MP3 encoding is not shipped: ..." }
```

It never writes a renamed WAV or a silent placeholder.

Ogg/AAC availability is *probed*, not assumed: `probeCapabilities()` asks
WebCodecs `AudioEncoder.isConfigSupported` and `MediaRecorder.isTypeSupported`.
Linux Chromium typically has no AAC encoder (the dialog greys it out with the
reason); Firefox in the UI test reports both Ogg Opus and AAC as unavailable,
which is the honest result for that build.

## 2. Level, true peak and dither

- **Normalisation** (`loudness.ts`): peak to −1 dBFS, or BS.1770-4 integrated
  loudness (K-weighting, 400 ms blocks, −70 LUFS absolute gate, −10 LU relative
  gate). The analytic 48 kHz coefficients reproduce the standard filter exactly
  (verified against the published coefficient set in a probe during
  development; the test asserts a −20 dBFS stereo 1 kHz tone reads −20.0 LUFS).
- **True peak** (`truepeak.ts`): 4× oversampled measurement with a 32-tap
  windowed-sinc interpolator, which detects the classic inter-sample overshoot
  (a fs/4 sine at 45° phase measures +3 dB above its sample peak). A look-ahead
  limiter (1.5 ms attack, 120 ms release) enforces the dBTP ceiling and is
  re-measured, with up to four passes plus a final safety scale, so the report
  reflects the file that was produced.
- **Dither** (`dither.ts`): TPDF (±1 LSB, seeded xorshift for reproducibility)
  or 5-tap Lipshitz noise shaping. Tests verify the TPDF mix, determinism for a
  seed, and that shaped dither puts less energy in the low band than flat TPDF.

## 3. Metadata

- **WAV**: `LIST/INFO` with `INAM`, `IART`, `IPRD`, `ICMT`, `ICRD`, `IGNR`,
  `ITRK`, `ICOP`, `ISFT`; empty fields are never written.
- **FLAC**: `VORBIS_COMMENT` (`TITLE`, `ARTIST`, `ALBUM`, `COMMENT`, `DATE`,
  `GENRE`, `TRACKNUMBER`, `ENCODER`, `COPYRIGHT`) + a padding block.
- Sampler deliveries can include a `smpl` loop chunk.
- The dialog prefills title/artist from the project; nothing is fabricated
  (a missing field is simply absent from the file).

## 4. Presets and batch naming

Presets are complete recipes (`src/audio/export/presets.ts`): Master 24-bit,
CD 16-bit, Streaming (−14 LUFS), Club (−8 LUFS), Sample pack (FLAC 24),
Preview Ogg Opus, Preview AAC. Filename templates use `{project} {bpm} {key}
{date} {index} {total} {name} {format}`; `sanitizeFilename` removes characters
illegal on Windows/macOS/Linux, handles reserved device names and caps length;
batch exports pad `{index}` to the batch width and de-duplicate collisions
(`_2`, `_3`).

## 5. Verification

- `tests/unit/export-formats.test.ts` (12 tests):
  - WAV 16/24/32f headers, metadata, loop chunk and bit-exact PCM round trips.
  - FLAC 16/24 decoded by the reference `flac` CLI and compared sample-by-sample
    (bit-exact), `metaflac` tag checks, and structural checks that also run when
    the CLI is unavailable (STREAMINFO fields, MD5, last-block flags, sync code).
  - Dither bound/determinism/shaping, true-peak overshoot + ceiling, LUFS
    measurement/normalisation (peak and loudness), export orchestration and
    batch naming, capability probing and the MP3 blocker, Ogg page CRC/EOS and
    ADTS frame structure.
- `scripts/test-analysis-ui.mjs`: exports FLAC and WAV from the browser and
  verifies real blobs (`audio/flac` 661 KB, `audio/wav` 2.25 MB) plus the
  measured report (true peak dBTP, LUFS, dither, encoder).
- `npm run audit:licenses -- --strict` still passes: FLAC and WAV are original
  code; no third-party encoder binary is added.

### Benchmarks (laptop CPU, Node 26)

| Operation | Result |
|---|---|
| FLAC 16-bit, 30 s stereo 44.1 kHz | 1.61 s (18.7× realtime), 31.8% of PCM |
| FLAC 24-bit, 30 s stereo | 3.46 s (8.7× realtime), 53.9% of PCM |
| WAV 24-bit + shaped dither, 30 s stereo | 63 ms |
| 4× true-peak measurement, 30 s stereo | 421 ms |
| BS.1770 loudness, 30 s stereo | 40 ms |

## 6. Limitations

- Ogg/AAC depend on the browser codec; when unavailable the dialog says why and
  the agent refuses rather than substituting another format.
- MediaRecorder fallbacks encode in real time (the dialog marks them
  "realtime"); WebCodecs paths are offline and fast.
- FLAC uses fixed predictors (no LPC); compression is roughly 55–72% of PCM on
  tonal material, which is normal for a fast encoder. It is still lossless and
  stream-valid.
- The export report's integrated loudness is BS.1770 K-weighted; it is not a
  broadcast R128 compliance tool.
