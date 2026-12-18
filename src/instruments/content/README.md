# Bundled instrument content

CrateLab ships eight multi-sampled instruments built from **real, CC0 1.0**
recordings. Nothing here is synthesized or fabricated: the WAV files are edited
recordings of acoustic instruments, cut into key zones and (where the source
sustains) given pre-baked crossfade loops.

| Instrument | Source | Recorded by | Zones | Velocity layers | Loop |
| --- | --- | --- | --- | --- | --- |
| Upright Piano | [FreePats Upright Piano KW](https://freepats.zenvoid.org/Piano/acoustic-grand-piano.html) | Gonzalo, Roberto (FreePats) | 8 keys | 2 (soft/hard) | one-shot, 4 s |
| Violin Section | [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE) (`Strings/Violin Section/susVib`) | Sam Gossner, Simon Dalzell; cutting Elan Hickler | 5 keys | 2 | 3.5 s, 45 ms crossfade |
| Cello Section | VSCO 2 CE (`Strings/Cello Section/susvib`) | Sam Gossner, Simon Dalzell; cutting Elan Hickler | 3 keys | 2 | 3.5 s, 45 ms crossfade |
| Trumpet | VSCO 2 CE (`Brass/Trumpet/sus`) | Sam Gossner, Simon Dalzell; cutting Elan Hickler | 4 keys | 2 | 3.5 s, 45 ms crossfade |
| French Horn | VSCO 2 CE (`Brass/F Horn/sus`) | Sam Gossner, Simon Dalzell; cutting Elan Hickler | 4 keys | 2 | 3.5 s, 45 ms crossfade |
| Nylon Guitar | [FreePats Spanish Classical Guitar](https://freepats.zenvoid.org/Guitar/acoustic-guitar.html) | Roberto (FreePats) | 5 keys | 1 | one-shot, 3 s |
| Kalimba | [FreePats Kalimba](https://freepats.zenvoid.org/Ethnic/kalimba.html) | Xavimart, Gonzalo, Roberto (FreePats) | 4 keys | 1 | 2 round robins, one-shot |
| Bagpipe | [FreePats Bagpipe](https://freepats.zenvoid.org/Ethnic/bagpipe.html) | Gilles Sadowski (bagpipe by Rémy Dubois / Olle Geris) | 4 keys | 1 | 3.5 s, 60 ms crossfade |

All five source collections publish their audio under
[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/). The
FreePats pages state the CC0 dedication explicitly; the VSCO 2 CE repository
ships the CC0 1.0 legal code and README. Attribution above is a courtesy, not a
licence condition.

## Processing

`scripts/build-instrument-content.py` performs the deterministic conversion:

1. decode the source WAV, downmix to mono, resample to 32 kHz;
2. trim to the first audible onset, remove DC below 30 Hz;
3. balance velocity layers by RMS (soft layer kept ~4.4 dB below loud);
4. apply one common gain per instrument so the loudest zone peaks at -1.5 dBFS;
5. write 16-bit PCM WAV;
6. for sustained instruments, bake an equal-power crossfade at the loop seam
   and record the exact `loopStartSec` / `loopEndSec` in `provenance.json`.

The committed WAVs are the deliverable; the script and original libraries are
not needed to build or run CrateLab. `provenance.json` records the source file,
URL, author, licence, processing, SHA-256 and measured RMS for every emitted
file.

## Rights

- No Spotify captures, commercial sample packs, or third-party recordings are
  used.
- The sound recordings are dedicated to the public domain under CC0 1.0, so
  redistribution inside the built-in instrument library is permitted.
- CrateLab's MIT licence covers the instrument engine and metadata; the audio
  remains CC0.
