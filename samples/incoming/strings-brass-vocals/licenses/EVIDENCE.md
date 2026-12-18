# Licence evidence — strings / brass / vocals workstream

Verified 2026-12-19. Every source below is either CC0 1.0 or CC BY 4.0.
No CC-NC, CC-ND, CC-SA-only, "royalty-free music only" EULA, Spotify capture,
demo capture or formant-synthesised vocal was used.

## CC0 1.0 Universal

- Deed: https://creativecommons.org/publicdomain/zero/1.0/
- Legal code snapshot: `CC0-1.0-legalcode.txt`
- Effect: the author waives copyright and related rights and dedicates the
  recording to the public domain. Copying, modification, commercial use and
  redistribution of the raw files are permitted without conditions or
  attribution.

## CC BY 4.0 International

- Deed: https://creativecommons.org/licenses/by/4.0/
- Legal code snapshot: `CC-BY-4.0-legalcode.txt`
- Effect: copying and redistribution in any medium or format, including
  commercially, are permitted provided attribution is given, a link to the
  licence is included, and modifications are indicated. The attribution and
  modification notice are in `ATTRIBUTION.md` and in `manifest.json`.

## VSCO 2 Community Edition (VSCO 2 CE)

- Repository: https://github.com/sgossner/VSCO-2-CE
- Licence file: https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/LICENSE
  (snapshot `vsco-LICENSE-CC0.txt`)
- README: https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/README.md
  (snapshot `vsco-README.md`)
- Recorded by Sam Gossner and Simon Dalzell; sample cutting by Elan Hickler /
  Soundemote.
- The repository ships the full CC0 1.0 legal code. The source files used here
  are direct raw-GitHub WAVs from that repository (per-file URLs are recorded
  in `manifest.json`). CC0 permits commercial use and redistribution of the
  raw recordings.

## GameSoundCon 2024 Walla — Shane Vincent

- Author page and download links:
  https://www.shanevincentsound.com/recordings/20241030
  (snapshot `GameSoundCon2024-ShaneVincent-page.txt`)
- Direct pack used:
  https://pub-6922707a0b7242ef864c38d83a1e103e.r2.dev/GSC2024Walla_AKG214_ShaneVincent_20260602.zip
  SHA-256 `fd255cc9c9cdc4c0eb5c704cb7adbb1b5174316999cb44aeb825647e6f74fa7e`
- Freesound pack page:
  https://freesound.org/people/ShangusBurger/packs/42098/
  (snapshot `Freesound-GameSoundCon2024-AKG214-pack.txt`)
- The author page states: *"This library was recorded during the hour-long
  'Walla Recording Session' at GameSoundCon 2024 for the sole purpose of being
  published online for free under CC0."* The Freesound pack is tagged CC0.
- The recordings are a 60–70 person crowd singing vowels/humming near concert
  F. CC0 permits commercial use and raw-file redistribution.

## Producer Space — Complete CC0 Sample Library

- Licence and clearance page: https://producerspace.com/license
  (snapshots `ProducerSpace-license.html`, `ProducerSpace-license.txt`)
- Archive mirror used for direct WAV downloads:
  https://archive.org/details/producer-space-cc0-sample-library
  (metadata snapshot `producerspace-archive-metadata.json`)
- The licence page states: *"All Producer Space samples are released to the
  public domain under the Creative Commons CC0 1.0 Universal (Public Domain
  Dedication)"* and grants *"an irrevocable, worldwide, royalty-free,
  non-exclusive right to use, reproduce, modify, adapt, and distribute these
  samples in their own works — including commercial releases … with no
  attribution required"*.
- The archive.org item metadata declares
  `https://creativecommons.org/publicdomain/zero/1.0/`.
- CC0 permits commercial use and raw-file redistribution. No attribution is
  required; a courtesy credit is given in `ATTRIBUTION.md`.

## VocalSet — A Singing Voice Dataset

- Zenodo record (version 1.1): https://zenodo.org/records/1203819
  DOI 10.5281/zenodo.1203819
  (metadata snapshot `vocalset-zenodo-record.json`)
- Paper: Wilkins, Seetharaman, Wahl & Pardo, *"VocalSet: A Singing Voice
  Dataset"*, ISMIR 2018.
- Licence: Creative Commons Attribution 4.0 International (CC BY 4.0).
- The dataset is 10.1 hours of real, studio-recorded a-cappella singing by 20
  professional singers. CC BY 4.0 permits commercial use and redistribution of
  the raw or modified recordings with attribution. Attribution and the
  modification notice are in `ATTRIBUTION.md`.

## Sources considered and rejected

- **Sonatina Symphonic Orchestra** — CC Sampling Plus 1.0, not CC0/CC-BY and
  not a clean raw-redistribution licence. Rejected.
- **Choral Singing Dataset (UPF)** — current Zenodo version is CC BY-NC 4.0.
  Rejected (NC).
- **SFXMint "choir aah"** — the site states the files are AI-generated.
  Rejected as a synthetic stand-in.
- **sample.cloud "Voices Choir Aah"** — OB-Xf analogue-synth source, not a real
  choir. Rejected.
- **Freesound originals** — individual CC0 choir/original-WAV downloads require
  a Freesound login; only 128 kbps previews were reachable without an account,
  so Freesound was not used as a delivery source. The GameSoundCon crowd
  recordings were obtained directly from the author's CC0 download instead.

## Per-file evidence

`manifest.json` records, for every delivered WAV, the exact source file, source
URL, author, licence, licence URL, commercial-use and raw-redistribution
statements, source SHA-256, delivered SHA-256, and the evidence snapshot paths.
