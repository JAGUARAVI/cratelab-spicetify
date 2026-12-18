# Source & licence register — loops + organic FX

All audio in `audio/` is derived from the recordings listed here. Every source was
checked against the licence policy in `docs/SAMPLE-SOURCING-PLAN.md`:

* commercial use **and** redistribution of the raw samples (open-source repo /
  bundled app) are both permitted;
* no CC-NC / ND / SA-only material, no music-only EULAs, no Spotify or demo captures;
* CC-BY sources are attributed in `manifest.json` and in the README attribution block.

Evidence snapshots (licence texts, licence statements, the exact downloaded
metadata) live in `licenses/evidence/` and `licenses/CC0-1.0.txt`,
`licenses/CC-BY-3.0.txt`, `licenses/CC-BY-4.0.txt`.

---

## 1. Virtuosity Drums — CC0 1.0

| | |
|---|---|
| Source | https://github.com/sfzinstruments/virtuosity_drums |
| Author | Versilian Studios & Karoryfer Samples (drummer Austin McMahon; recorded at Virtuosity Musical Instruments, Boston) |
| Licence | CC0 1.0 — https://creativecommons.org/publicdomain/zero/1.0/ |
| Evidence | `evidence/github-virtuosity-drums-LICENSE.txt` (full CC0 legal code), `evidence/github-virtuosity-drums-README.md` (kit description + mic positions) |
| Downloaded | 2026-12-19, `codeload.github.com/.../refs/heads/master` zip (1.23 GB) |
| Format | 48 kHz / 24-bit FLAC, one file per hit × velocity × round-robin × mic |
| Used for | all four drum loops (kick, snare, cross-stick, stick-shot, closed/open hats) |
| Redistribution | CC0 waives all rights; raw samples may be redistributed and used commercially. |

## 2. VSCO 2 Community Edition — CC0 1.0

| | |
|---|---|
| Source | https://github.com/sgossner/VSCO-2-CE |
| Author | Sam Gossner & Simon Dalzell (Versilian Studios); sample cutting Elan Hickler / Soundemote |
| Licence | CC0 1.0 — https://creativecommons.org/publicdomain/zero/1.0/ |
| Evidence | `evidence/github-vsco2ce-LICENSE.txt`, `evidence/github-vsco2ce-README.md` |
| Downloaded | 2026-12-19, master zip (2.3 GB) |
| Format | 44.1 kHz / 16-bit WAV, section multisamples |
| Used for | string pad (violin/viola/cello section `susVib`), harp pluck melody, bass drum + anvil for the impact, anvil for the metal hit |
| Redistribution | CC0; raw samples may be redistributed and used commercially. |

## 3. jRhodes3c — CC BY 4.0

| | |
|---|---|
| Source | https://github.com/sfzinstruments/jlearman.jRhodes3c |
| Author | Jeffrey Learman (1977 Rhodes Mark I Stage 73) |
| Licence | CC BY 4.0 — https://creativecommons.org/licenses/by/4.0/ |
| Evidence | `evidence/github-jrhodes3c-LICENSE.txt` — “To distribute the samples themselves, such as in an application, software instrument, or as a sample set, the jRhodes samples are licensed under CC BY 4.0.” |
| Downloaded | 2026-12-19, master zip (18 MB) |
| Format | 44.1 kHz FLAC, stereo + mono, looped, 10 velocity layers |
| Used for | `chord-loop-rhodes-fmin-90` |
| Attribution | “Rhodes samples from jRhodes3c by Jeffrey Learman (CC BY 4.0), https://github.com/sfzinstruments/jlearman.jRhodes3d” |

## 4. Greg Sullivan's E-Pianos (Wurlitzer EP200) — CC BY 3.0

| | |
|---|---|
| Source | https://github.com/sfzinstruments/GregSullivan.E-Pianos |
| Author | Greg Sullivan (samples), SFZ mapping by kinwie; author page http://www.sullivang.net/ |
| Licence | CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/ |
| Evidence | `evidence/github-gregsullivan-epianos-LICENSE.txt`, `evidence/github-gregsullivan-epianos-README.md` (“with the author permission with the request for attribution”) |
| Downloaded | 2026-12-19, master zip (19 MB) |
| Format | 44.1 kHz / 16-bit FLAC, mono, pp/mp/f/ff layers |
| Used for | `chord-loop-wurli-dmin-84` |
| Attribution | “Wurlitzer EP200 samples by Greg Sullivan, SFZ mapping by kinwie (CC BY 3.0), http://www.sullivang.net/” |

## 5. Producer Space — Soulful House Vocals — CC0 1.0

| | |
|---|---|
| Source | https://archive.org/details/producer-space-cc0-sample-library |
| Author | Producer Space (Creative Nevada Limited) |
| Licence | CC0 1.0 — https://creativecommons.org/publicdomain/zero/1.0/ ; clearance page https://producerspace.com/license |
| Evidence | `evidence/archiveorg-producer-space-metadata.json` (`licenseurl` = CC0), `evidence/producerspace-license.html` (“released under CC0 … free for any use, including commercial releases, with no attribution required”) |
| Downloaded | 2026-12-19, individual 24-bit WAVs (`SHV - C minor - 126 BPM - Ah / Oh Oh Oh Oh / Yeah Yeah`) |
| Format | 44.1 kHz / 24-bit stereo WAV |
| Used for | `vocal-chop-loop-95` |

## 6. qubodup — Swish (bamboo stick) — CC0 1.0

| | |
|---|---|
| Source | https://opengameart.org/content/swish-bamboo-stick-weapon-swhoshes |
| Author | qubodup (Iwan Gabovitch) |
| Licence | CC0 1.0 — page states “License(s): CC0” |
| Evidence | `evidence/oga-swish-bamboo.html` |
| Downloaded | 2026-12-19, `swoshes.7z` (43 FLAC strokes) |
| Format | 44.1 kHz FLAC mono |
| Used for | leading edge of `whoosh.wav` |

## 7. qubodup — 20 rustles (dry leaves) — CC0 1.0

| | |
|---|---|
| Source | https://opengameart.org/content/20-rustles-dry-leaves |
| Author | qubodup (Iwan Gabovitch) |
| Licence | CC0 1.0 |
| Downloaded | 2026-12-19, `qubodup-rustle.7z` |
| Format | 96 kHz / 24-bit stereo FLAC (“20 sounds as .flac, 24bit/96k, stereo”) |
| Used for | body of `whoosh.wav` |

## 8. Thimras — Park ambiences — CC0 1.0

| | |
|---|---|
| Source | https://opengameart.org/content/park-ambiences |
| Author | Thimras |
| Licence | CC0 1.0 — page states “License(s): CC0”, tag “field recording” |
| Evidence | `evidence/oga-park-ambiences.html` |
| Downloaded | 2026-12-19, `park_ambience_wind.wav` (48 kHz stereo, 256 s) |
| Used for | `air-sweep.wav` |

## 9. Freesound #719879 — Old Vinyl Record … Noise — CC0 1.0

| | |
|---|---|
| Source | https://freesound.org/s/719879/ |
| Lossless mirror | https://archive.org/details/old-vinyl-record-film-optical-white-background-noise (FLAC, 5:00) |
| Author | TheSurfboardingGiraffe |
| Licence | CC0 1.0 — Freesound page links `creativecommons.org/publicdomain/zero/1.0/`; the Internet Archive item also declares CC0 and credits the Freesound recording |
| Evidence | `evidence/freesound-719879.html`, `evidence/archiveorg-vinyl-crackle-metadata.json` |
| Format | 44.1 kHz / 16-bit mono FLAC (5 min) |
| Used for | `vinyl-crackle.wav`, `vinyl-pop.wav` |

## 10. el_mar — TU Delft Library quiet study room — CC BY 3.0

| | |
|---|---|
| Source | https://commons.wikimedia.org/wiki/File:20121112_TU_Delft_Library,_quiet_study_room_-_general_ambience_-_SoundCloud_-_el_mar.ogg |
| Author | el_mar (recorded with a Zoom H2 on 2012-11-12) |
| Licence | CC BY 3.0 — https://creativecommons.org/licenses/by/3.0/ |
| Evidence | `evidence/commons-tu-delft-file-info.json` (LicenseShortName “CC BY 3.0”, Artist “el_mar”, UsageTerms “Creative Commons Attribution 3.0”) |
| Format | 48 kHz stereo OGG Vorbis (258 s) |
| Used for | `room-texture-drone.wav` (replaces the synthetic dark drone) |
| Attribution | “Room ambience recorded by el_mar (CC BY 3.0), Wikimedia Commons” |

---

## Rejected / not used

* OpenGameArt “camera” by themightyglider (CC0) — OGG re-arrangement whose stated
  original (`archive.org/details/CameraShutter`) no longer exists; provenance and
  lossless quality could not be verified → `core.fx.shutter-click` marked BLOCKED.
* OpenGameArt “whoosh”/“wind” items by Bart Kelsey, Arthur, SketchMan3 — either
  CC-BY-SA-only or derived from synthetic game ambience; not used.
* Internet Archive test-LP / vinyl-noise items — no licence stated (and 1960s LPs
  remain in copyright); not used.
* Open Music Archive / Citizen DJ / Freesound previews — lossy or music-only
  material; not used for this workstream.
