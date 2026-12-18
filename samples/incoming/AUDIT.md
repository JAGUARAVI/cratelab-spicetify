# Incoming real-sample audit — DAWgify Core

**Audit time:** drums 2026-12-18T19:18Z; keys-mallets 2026-12-18T19:34Z (recheck 19:39Z) UTC
**Auditor:** independent subagent (read-only audit)
**Scope:** `samples/incoming/**`, `docs/SAMPLE-SOURCING-PLAN.md`,
`docs/SAMPLE-SOURCING-TRACKER.md`, `src/library/packs/LICENSES.md`,
`src/library/packs/core/generated.ts`, `src/library/packs/core/manifest.ts`,
`NOTICE.md`, `docs/audio-manifest.json`, `scripts/audit-licenses.mjs`.

**Audited snapshot (drums):**

| Artefact | SHA-256 |
|---|---|
| `samples/incoming/drums/manifest.json` | `4428fa593d2f1f5fcbad0fc41542c41a7975b4b9ccc2a84679594c5fb8ca39b7` |
| `samples/incoming/drums/README.md` | `ad6bbfd71cd0ba1c6fad15091a9e1e1311a4de0d2b6b6eb9931f7cd882b01d91` |
| `samples/incoming/drums/licenses/SOURCES.md` | `eb4098a48eaac9da23614df6610f95a556d556d24773012408f944300dd3ce92` |
| All 15 delivered WAVs (concatenated hash list) | `4d0668b5dc09b4906fd19cf0c88cdc8d7d19c8d9f77bc4d9aed6f48d32b381fa` |
| Saved CC0 legal code | `a2010f343487d3f7618affe54f789f5487602331c0a8d03f49e9a7c547cf0499` |

> **Snapshot warning.** The drums intake was rewritten while this audit was
> running. At 19:13Z the acoustic-room and lofi-tape kick sources were the
> `snon` files; at 19:16Z the manifest, audio and `SOURCES.md` were replaced with
> the `snoff` versions and the outputs changed. This report audits the
> 19:16:21Z snapshot above. If the drums workstream rewrites the manifest again,
> re-audit against the new hash.

**Audited snapshot (keys-mallets):**

| Artefact | SHA-256 |
|---|---|
| `samples/incoming/keys-mallets/manifest.json` | `5dd4bf006eaee226570695faa0a9f3759b29fd50d7a64c8d68262247acf3e636` |
| `samples/incoming/keys-mallets/README.md` | `6bdf969b63211d51e7ef59a85d7d3fa4773c07960388563a35c7c45256e77bdc` |
| All 18 delivered WAVs (concatenated hash list) | `a51266dd95b723a213c48ae360b5521b45baf5600154d96b76d8fd38fdaf96ff` |

> **Keys snapshot note.** The keys-mallets manifest and audio were stable at
> 19:34Z. The two CC-BY candidates are accepted on licence grounds but need the
> exact NOTICE lines in §12.6. `celesta-a4` is accepted conditionally because the
> SSO top-level `LICENSE` is Sampling Plus 1.0 while the Celeste folder README
> and the Freesound source pack are CC0; see §12.5. If the project requires an
> unambiguous top-level grant, treat it as PENDING until the confirmation in
> §12.5 is obtained.

---

## 1. Final verdict summary

Detailed evidence: §2–§11 drums; §12 keys initial audit; §15 strings/brass/
vocals; §16 loops/organic FX; §17 keys refinement; §18 final counts and
blockers. §13–§14 are interim snapshots and are superseded by §18.

| Workstream | ACCEPT files | REJECT | PENDING candidate files | KEEP_SYNTHETIC | BLOCKED | Notes |
|---|---:|---:|---:|---:|---:|---|
| Drums | **15** | **0** | **0** | **21** | **0** | 3 `perc` VSCO 2 Pro provenance advisories |
| Keys/mallets | **18** | **0** | **0** | **0** | **0** | 2 CC-BY (Rhodes, Wurlitzer); 7 lossy previews; all residual tuning ≤9 cents |
| Strings/brass/vocals | **20** | **0** | **0** | **0** | **0** | 17 core + 3 optional; 1 external pizzicato; 1 CC-BY (VocalSet); 1 source-metadata correction |
| Loops/FX | **17** | **0** | **0** | **12** | **1** | 9 loops + 8 FX; 3 CC-BY (Rhodes, Wurlitzer, el_mar); 1 lossy OGG; `shutter-click` blocked |
| **Total** | **70** | **0** | **0** | **33** | **1** | 67 core replacements + 3 optional extras |

- **70 accepted files:** 67 unique core replacements + 3 optional string
  one-shots. **0 REJECT, 0 PENDING candidate files, 0 pending workstreams.**
- **120 core assets accounted for:** 67 real replacements + 33 explicit
  `KEEP_SYNTHETIC` manifest entries + 18 plan-listed synth instruments +
  1 additional synthetic `sine-bell-c6` (policy exception) + 1 blocked
  (`core.fx.shutter-click`) = 120.
- **CC-BY:** 6 assets require attribution — keys Rhodes and Wurlitzer, strings
  VocalSet, loops Rhodes, loops Wurlitzer and loops el_mar. Exact required lines
  are in §12.6, §15.5 and §16.5.
- **Lossy sources:** keys has 7 Freesound HQ-preview MP3s; loops has 1 OGG
  field recording (`el_mar` room ambience). All are flagged.
- **No candidate was accepted on an agent's statement alone.** Every output was
  independently re-hashed/probed/peak-checked; every source was independently
  retrieved or archive-extracted where possible, and every licence evidence
  snapshot was re-checked against the live source.
- **Keys fingerprint note:** the current `keys-mallets/manifest.json` is
  `dbd3549d860188fe401917d85767e73cff9749ccbb31e9f7c55e55c860de2802`,
  not the `e45d7a0d6559…` fingerprint quoted in the hand-off. §17 audits the
  current file; re-confirm if `e45d7a0d6559…` is the intended final snapshot.

---

## 2. Independent method — drums (15 candidates)

For every drums candidate:

1. Recomputed SHA-256 of the delivered WAV with `sha256sum` and compared it to
   `output.sha256` in the manifest. **15/15 match; 15/15 file sizes match.**
2. Ran `ffprobe` on the delivered file and compared codec, sample rate, channel
   count, bit depth and duration to the manifest. **15/15 match.**
3. Ran `ffmpeg volumedetect` and `astats` for peak, RMS, DC offset, NaN/Inf and
   clipping. **15/15 non-silent; all peaks -1.0 dBFS; no clipping.**
4. Re-downloaded every `source.sourceUrl` at the pinned commit
   `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc` from
   `raw.githubusercontent.com` and recomputed SHA-256. **15/15 source hashes
   match `source.sourceSha256`.**
5. Checked every selected source path exists in the saved repository tree
   (`licenses/virtuosity-drums-tree.json`). **15/15 present.**
6. Independently correlated each delivered mono WAV against a decoded mono
   version of its claimed source. **All 15 correlate at r = 0.930–1.000**,
   confirming the delivered audio is genuinely derived from the claimed
   recording rather than a synthetic substitute. (Lowest: MPC60 closed hat
   r = 0.930, expected from the documented 12-bit quantisation + 18 kHz
   low-pass.)
7. Confirmed every intended `assetId` and `intendedDawgifyFile` exists in
   `src/library/packs/core/generated.ts`. **36/36 ids present; 15/15 output
   filenames map to existing generated paths.**
8. Checked the `KEEP_SYNTHETIC` decisions against the plan's electronic-kit
   carve-out and the "no synthetic stand-in presented as a recording" rule.
9. Re-fetched the upstream `LICENSE` and compared it to the saved legal code.
   **Byte-identical.** Confirmed the saved repository-page snapshot exposes
   GitHub licence metadata `CC0-1.0` / "Creative Commons Zero v1.0 Universal".
10. Ran the repository's own licence audit read-only:
    `node scripts/audit-licenses.mjs --json`. It currently **fails with exactly
    15 errors**, all of them `undeclared audio file` for this intake. This is an
    integration blocker, not a defect in the candidates (§7).

---

## 3. Licence determination — Virtuosity Drums

**Source:** Virtuosity Drums
**Authors:** Versilian Studios and Karoryfer Samples
**Performer:** Austin McMahon
**Recorded at:** Virtuosity Musical Instruments, Boston, MA
**Repository:** <https://github.com/sfzinstruments/virtuosity_drums>
**Pinned commit:** `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`
**Stated licence:** CC0 1.0 Universal (public-domain dedication)
**Licence URL:** <https://creativecommons.org/publicdomain/zero/1.0/>

### 3.1 What the evidence actually shows

| Claim | Evidence checked | Result |
|---|---|---|
| Repository is CC0-1.0 | Saved `virtuosity-drums-repo-page.html` contains GitHub metadata `"license":{"spdxId":"CC0-1.0","name":"Creative Commons Zero v1.0 Universal"}`; saved `LICENSE` is the full CC0 1.0 legal code | Confirmed |
| Saved licence is authentic | Live `raw.githubusercontent.com/.../LICENSE` at the pinned commit is byte-identical to saved `virtuosity-drums-LICENSE-CC0-1.0.txt` (SHA-256 `a2010f…`) | Confirmed |
| CC0 deed snapshot is genuine | Snapshot title is `Deed - CC0 1.0 Universal - Creative Commons` | Confirmed |
| Commercial use permitted | CC0 1.0 waives copyright/related rights; deed expressly permits commercial use | Confirmed |
| Raw-file redistribution permitted | CC0 permits copying and distribution in any medium, including an open-source repository | Confirmed |
| Bundling in a distributed app permitted | CC0 permits distribution and adaptation without restriction | Confirmed |
| Modification permitted | CC0 permits modification; the delivered files are documented derivatives | Confirmed |
| Attribution required | No. CC0 requires no attribution | Confirmed |
| NC / ND / SA terms | None present | Confirmed |
| Music-only EULA / sample-pack restriction | None. This is a CC0 repository, not a "royalty-free for music" EULA | Confirmed |
| Spotify / demo / commercial-pack capture | No. Source is a public GitHub sample library at a pinned commit | Confirmed |
| Provenance is evidenced | 15/15 source files exist at the pinned commit and match their recorded SHA-256; delivered files correlate with the decoded sources | Confirmed |

**Conclusion:** CC0 1.0 permits commercial use, redistribution of the raw files
in an open-source repository, bundling in the app, and modification. The only
caveat is the upstream percussion credit discussed in §6.1.

### 3.2 Source-file verification

All 15 source paths were re-fetched live at the pinned commit and matched
`source.sourceSha256`. The delivered files also correlate at r = 0.930–1.000
with the decoded source, which is consistent with the documented processing
chain (downmix, DC removal, trim, kit character pass, fades, -1 dBFS
normalisation). The exact filter coefficients were not independently
reproduced; the correlation check is a derivation check, not a bit-exact
processing reproduction.

---

## 4. Per-candidate acceptance — 15 real recordings

### 4.1 Acceptance table

All files are 48,000 Hz, mono, 24-bit PCM WAV. `Peak / RMS` is independently
measured with `ffmpeg volumedetect`; RMS agrees with the manifest to 0.1 dB or
better.

| # | Asset id | Delivered file (`samples/incoming/drums/audio/…`) | Claimed source (`Samples/…` @ pinned commit) | Duration | Peak / RMS (dBFS) | Verdict |
|---:|---|---|---|---:|---|---|
| 1 | `core.drums.mpc60-boombap-kick` | `mpc60-boombap-kick.wav` | `mid/kick/mid_kick_snon_vl3_rr1.flac` | 1.894813 s | -1.0 / -20.7 | **ACCEPT** |
| 2 | `core.drums.mpc60-boombap-snare` | `mpc60-boombap-snare.wav` | `snaremic/snare/snaremic_snare_center_vl24.flac` | 0.815229 s | -1.0 / -24.3 | **ACCEPT** |
| 3 | `core.drums.mpc60-boombap-hatClosed` | `mpc60-boombap-hatClosed.wav` | `oh/hh/oh_hh_closed_vl3_rr1.flac` | 0.340583 s | -1.0 / -29.6 | **ACCEPT** |
| 4 | `core.drums.mpc60-boombap-hatOpen` | `mpc60-boombap-hatOpen.wav` | `oh/hh/oh_hh_open_vl3_rr1.flac` | 3.000000 s | -1.0 / -34.8 | **ACCEPT** |
| 5 | `core.drums.mpc60-boombap-perc` | `mpc60-boombap-perc.wav` | `perc/close/claves/Claves1_Hit_v2_rr1_Close.wav` | 0.167604 s | -1.0 / -23.5 | **ACCEPT\*** |
| 6 | `core.drums.acoustic-room-kick` | `acoustic-room-kick.wav` | `room/kick/room_kick_snoff_vl3_rr1.flac` | 2.000000 s | -1.0 / -23.0 | **ACCEPT** |
| 7 | `core.drums.acoustic-room-snare` | `acoustic-room-snare.wav` | `room/snare/room_snare_center_vl24.flac` | 1.500000 s | -1.0 / -25.7 | **ACCEPT** |
| 8 | `core.drums.acoustic-room-hatClosed` | `acoustic-room-hatClosed.wav` | `room/hh/room_hh_closed_vl3_rr1.flac` | 0.637750 s | -1.0 / -25.9 | **ACCEPT** |
| 9 | `core.drums.acoustic-room-hatOpen` | `acoustic-room-hatOpen.wav` | `room/hh/room_hh_open_vl3_rr1.flac` | 3.000000 s | -1.0 / -26.2 | **ACCEPT** |
| 10 | `core.drums.acoustic-room-perc` | `acoustic-room-perc.wav` | `perc/close/cowbell/Cowbell1_Normal_v2_rr1_Close.wav` | 0.356729 s | -1.0 / -20.4 | **ACCEPT\*** |
| 11 | `core.drums.lofi-tape-kick` | `lofi-tape-kick.wav` | `lofi/kick/lofi_kick_snoff_vl3_rr1.flac` | 0.843812 s | -1.0 / -20.7 | **ACCEPT** |
| 12 | `core.drums.lofi-tape-snare` | `lofi-tape-snare.wav` | `lofi/snare/lofi_snare_center_vl24.flac` | 0.840708 s | -1.0 / -23.8 | **ACCEPT** |
| 13 | `core.drums.lofi-tape-hatClosed` | `lofi-tape-hatClosed.wav` | `lofi/hh/lofi_hh_closed_vl3_rr1.flac` | 0.443125 s | -1.0 / -23.9 | **ACCEPT** |
| 14 | `core.drums.lofi-tape-hatOpen` | `lofi-tape-hatOpen.wav` | `lofi/hh/lofi_hh_open_vl3_rr1.flac` | 3.000000 s | -1.0 / -21.7 | **ACCEPT** |
| 15 | `core.drums.lofi-tape-perc` | `lofi-tape-perc.wav` | `perc/close/tambourine/Tamb1_Shake_rr1_Close.wav` | 0.403979 s | -1.0 / -20.0 | **ACCEPT\*** |

`*` Non-blocking upstream-provenance advisory for the three auxiliary
percussion files; see §6.1. The licence evidence still supports acceptance.

### 4.2 SHA-256 verification

| Asset id | Delivered output SHA-256 | Claimed source SHA-256 | Output / source match |
|---|---|---|---|
| `core.drums.mpc60-boombap-kick` | `0531dc2d56d7733b84260577c9e8dca0e562ab067f6c38dc872de12fa3834f99` | `f3f6dac8ff6dae56a4c1f238e05d563a1be1ee38db60e5e97ac9081cf33d025c` | match / match |
| `core.drums.mpc60-boombap-snare` | `eb63bb5d6bc4c40cfd4ca9458f2076ab98b031ec5423cc7c06389b31c97675da` | `dba6bb99b96907a681bdc85e86d2d3651c4294d8a22700cfdaa4832937428c2f` | match / match |
| `core.drums.mpc60-boombap-hatClosed` | `5f7ed7eafde5b782a3ec1a91e929e32c205e7cf012e1b661a32597ea35ce085b` | `328a4d33daf15c72362db234312eba56eda60c1668f5c39a5527d61279793fef` | match / match |
| `core.drums.mpc60-boombap-hatOpen` | `1fbcb2e3cf3081f53f2bcc8348998b39a3badaf72eb3beef880b762295418c02` | `046d72bfece4891ba114e090961cde55c7a42e9805a5a2a1b8f5f57e76a190fc` | match / match |
| `core.drums.mpc60-boombap-perc` | `5de6768d2fa42e87da5d233e2b99b8558b86625cf1f549d154b30e5a5a7d971e` | `6e03ebd310bffab6605307155c22b1dc05718e8e69ce021feedf44afbbfbf5ab` | match / match |
| `core.drums.acoustic-room-kick` | `ee47b858f67493b882c0e7e07178483f9ea9f4e8938e2c96ef545dbba188f389` | `ab2d798ee9a26ac48ccfbaa29f9b854acc9d9228076c49fa6f74ae838c73b2ad` | match / match |
| `core.drums.acoustic-room-snare` | `a16269d799bddae012e7441f67cedd026bcf58f2ad8808de056cbdb5350769cc` | `47fa89b5145c29c34c3c0770725ce340d0e9094fdfe142b20f43b11967e1416f` | match / match |
| `core.drums.acoustic-room-hatClosed` | `40205ac6e4a93dd6b3af8b5979fca4a19af54f63b2803261523796827b2d405b` | `448fd1318cfbb2590908b99a694c1fa74620b5387fcb310de81bca49dfab1bf5` | match / match |
| `core.drums.acoustic-room-hatOpen` | `d71226a1fbe43debcf093ef195e71c5ba3732020efe51fd6be1ee350b6aec089` | `6a00b6edf6508b0962ea3ca18739477451eeea8e090f3bdda87d61b1fe05aa85` | match / match |
| `core.drums.acoustic-room-perc` | `1961a56ad330066b8312c8c167400c3fe99e2db15f06c9eef1dd0f88ed93f18e` | `f6e45e7a372ba932425c34d503163d5bbbc98ccf99a3b0c34c4265066d70005a` | match / match |
| `core.drums.lofi-tape-kick` | `5f2bc491c8a6518c33b1208c579c8c2d55f9bb849221211168548c27074a0bb2` | `d6f13c9476d68fa637f85fe6349c182d49e64c1a591944a52e0ec14e7c4687d7` | match / match |
| `core.drums.lofi-tape-snare` | `14ee3e4f9dd8db769be4138e98a25aca656b12f92263c5e63ea788793b8f6bb9` | `5649d7de954eb32b2cafcb5ce1d54d9987a4fd78d3cbb517a3b4e0c2e60bea47` | match / match |
| `core.drums.lofi-tape-hatClosed` | `adff9803ec1f00184632403abeaf49dc348d943c39ee993acb4c3308b1f4e5b0` | `8c30254d1257b07f5964a48ad6b7f3605d6ad52c5ca12d182c1f42c20ae6eb96` | match / match |
| `core.drums.lofi-tape-hatOpen` | `586b42f2c071be9b95624e61b9ed7b04734d3b60ae7aeb69e3871301e98d9adf` | `088f12427a1624f072ac64818c8b312a3232f7720e8217ce34f90a66ad23c151` | match / match |
| `core.drums.lofi-tape-perc` | `f309261e964884cae8f651cc6d76438d71d18619d67d7a851097f57b42e4aeba` | `14f76ae3873d766b9f0632e8bca5ce106f94515d070def4d7c1bf24836ddd83d` | match / match |

**Source probes:** kit files are 48 kHz, 24-bit FLAC (mono or stereo, downmixed
to mono by the intake); auxiliary percussion files are 44.1 kHz, 16-bit mono
WAV (resampled to 48 kHz). This matches the manifest and the documented
processing.

### 4.3 Technical gate results

| Gate | Result |
|---|---|
| `ffprobe` codec | `pcm_s24le` on all 15 |
| Sample rate | 48,000 Hz on all 15 |
| Channels | 1 (mono) on all 15 |
| Bit depth | 24-bit on all 15 |
| Duration > 0.03 s | Pass; range 0.167604–3.000000 s |
| Non-silence | Pass; RMS range -19.97 to -34.80 dBFS (audible) |
| Peak / clipping | Pass; measured peak -1.00 dBFS, zero clipped samples |
| DC offset | Pass; measured ≤ 6.2 × 10⁻⁵ |
| NaN / Inf | None reported by `astats` |
| Content derived from claimed source | Pass; r = 0.930–1.000 |
| Intended asset id exists | Pass; 15/15 found in `generated.ts` |
| Intended destination path exists | Pass; 15/15 match existing `drums/<kit>-<lane>.wav` |
| `KEEP_SYNTHETIC` policy respected | Pass; 21/21 no-change decisions consistent with the plan |

---

## 5. Manifest entries that are not real replacements

### 5.1 Totals

`36` drum assets = `15` real recordings + `21` `KEEP_SYNTHETIC` + `0` blocked.
The counts, kit/lane maps and status values in `manifest.json` are internally
consistent:
- 36 unique asset ids; 36/36 exist in `generated.ts`.
- 15 unique output files; 15 unique output hashes; 0 duplicates.
- 15/15 real entries have licence, author, attribution, source URL, source hash,
  output hash, ffprobe metadata and validation data.
- No `REAL_RECORDING` row is missing an output file.

### 5.2 Why 21 lanes stay synthetic

These are not licence rejections. They are deliberate no-change decisions
allowed by the plan ("808/909 kits may remain synthetic because those machines
are synthesizers"; the 808 sub is an electronic voice). No synthetic stand-in is
labelled as a real recording.

| Kit | Lanes kept synthetic | Asset ids | Reason |
|---|---|---|---|
| TR-808 Trap | all 6 | `core.drums.808-trap-{kick,sub808,snare,hatClosed,hatOpen,perc}` | Electronic TR-808 machine kit; authentic source is synthesis; no verified redistribution-permitted machine set selected |
| TR-909 House | all 6 | `core.drums.909-house-{kick,sub808,snare,hatClosed,hatOpen,perc}` | Electronic TR-909 machine kit; authentic source is synthesis; no verified redistribution-permitted machine set selected |
| MPC60 Boom-Bap | `sub808` | `core.drums.mpc60-boombap-sub808` | 808 sub-bass lane is inherently electronic; acoustic source contains no 808 |
| Acoustic Room | `sub808` | `core.drums.acoustic-room-sub808` | 808 sub-bass lane is inherently electronic; acoustic source contains no 808 |
| Lo-Fi Tape | `sub808` | `core.drums.lofi-tape-sub808` | 808 sub-bass lane is inherently electronic; acoustic source contains no 808 |
| Stadium 808 | all 6 | `core.drums.stadium-808-{kick,sub808,snare,hatClosed,hatOpen,perc}` | Original electronic 808-style kit with no acoustic counterpart |

**Policy note:** the plan's drum section explicitly permits synthetic 808/909
kits, and the 808 sub is an electronic voice. The three acoustic-kit `sub808`
lanes are a reasonable extension of that rule, but the plan does not name them
explicitly. Recommend adding a sentence to `docs/SAMPLE-SOURCING-PLAN.md` so the
no-change decision is unambiguous for future audits. This is a documentation
improvement, not a blocker.

---

## 6. Licence conflicts, advisories and anomalies

### 6.1 Upstream percussion credit — non-blocking advisory (3 files)

The upstream `README.md` says:

> Auxiliary Percussion (from VSCO 2 Pro)

and lists cowbell, claves and tambourine among the auxiliary percussion. The
three affected candidates are:

| Candidate | Source | Upstream credit |
|---|---|---|
| `core.drums.acoustic-room-perc` | `Samples/perc/close/cowbell/Cowbell1_Normal_v2_rr1_Close.wav` | VSCO 2 Pro auxiliary percussion |
| `core.drums.mpc60-boombap-perc` | `Samples/perc/close/claves/Claves1_Hit_v2_rr1_Close.wav` | VSCO 2 Pro auxiliary percussion |
| `core.drums.lofi-tape-perc` | `Samples/perc/close/tambourine/Tamb1_Shake_rr1_Close.wav` | VSCO 2 Pro auxiliary percussion |

**Assessment:** The repository itself is distributed under a repository-wide
CC0 1.0 `LICENSE`, and GitHub's licence metadata identifies the repository as
CC0-1.0. Versilian Studios is the publisher of both Virtuosity Drums and VSCO 2
Pro, and Karoryfer is a co-author, so the repository's CC0 grant is *prima
facie* valid for the files as distributed. The audit found no separate
restrictive licence in the repository; the only restrictive terms are the
upstream VSCO 2 Pro product's own EULA, which is not included in this
distribution.

**Residual risk:** the audit cannot independently prove that every contributor
to the VSCO 2 Pro percussion sessions consented to CC0 relicensing. This does
not affect the 12 non-percussion kit files.

**Recommended action (non-blocking):** obtain a short written confirmation from
Versilian Studios / Karoryfer that the VSCO 2 Pro-derived percussion shipped in
the Virtuosity Drums repository is included under the repository's CC0 grant, or
substitute those three lanes with percussion from a source whose standalone CC0
evidence is unambiguous. Until then, keep the advisory attached to these three
accepted files. Do not describe them as "cleared without qualification".

### 6.2 Integration metadata currently contradicts the new licences

This is the main *licence-register* conflict to fix before merge:

| File | Current statement | Conflict after replacement |
|---|---|---|
| `NOTICE.md` lines 9–12 | "120 WAV files … procedurally synthesized … No third-party recordings" | 15 files will be CC0 Virtuosity Drums recordings |
| `src/library/packs/LICENSES.md` | Every drum row says `original` / procedurally synthesized | 15 rows must become `CC0-1.0` with source, author, attribution |
| `src/library/packs/core/manifest.ts` lines 147–149 | Every asset hardcodes `license: "original"`, `author: CORE_AUTHOR`, `source: CORE_SOURCE` | 15 assets need CC0 licence/source/author metadata |
| `src/library/packs/core/manifest.ts` line 201 | Pack-level `license: "original"` | A mixed pack needs an explicit licence strategy (see §7) |
| `src/library/packs/core/generated.ts` line 2 | "All audio is original, procedurally synthesized" | False for the 15 replaced files |
| `docs/audio-manifest.json` | 78 declared files, none under `samples/incoming` | Intake audio is undeclared; see §6.4 |

**Assessment:** CC0 is an allowed licence under the plan and `LICENSES.md`, so
this is not a legal rejection. But shipping CC0 recordings while the register
says "original" is a provenance misstatement and would defeat the purpose of the
licence audit. Must be corrected in the same change that replaces the audio.

### 6.3 Snapshot race / documentation churn — resolved in current snapshot

The drums workstream changed the acoustic-room and lofi-tape kick sources from
`snon` (snares-on) to `snoff` (snares-off) at 19:16Z, replacing the manifest,
audio and `SOURCES.md`. The current `SOURCES.md` table, manifest and delivered
files now agree:
- `Samples/room/kick/room_kick_snoff_vl3_rr1.flac` → `acoustic-room-kick.wav`
- `Samples/lofi/kick/lofi_kick_snoff_vl3_rr1.flac` → `lofi-tape-kick.wav`

No stale `snon` reference remains in the current `SOURCES.md` for those two
assets. If the workstream is still active, freeze it and re-run this audit
against the final manifest hash.

### 6.4 Repository licence audit currently fails on the intake

`node scripts/audit-licenses.mjs --json` returns **15 errors**, all of the form:

```
undeclared audio file: 'samples/incoming/drums/audio/<file>.wav'
  — declare it in a pack or docs/audio-manifest.json
```

Cause: `walk(root)` in `scripts/audit-licenses.mjs` scans the whole repository
and `SKIP_DIRS` does not include `samples`. This is a **CI/integration blocker**,
not a candidate defect. Fix by one of:
- adding `samples` (or `samples/incoming`) to `SKIP_DIRS`; or
- declaring the 15 intake files in `docs/audio-manifest.json` with
  `license: "CC0-1.0"`, source, author and `redistributable: true`; or
- keeping intake audio out of the committed tree and committing only manifests
  and evidence.

### 6.5 Minor evidence-quality notes

- `licenses/virtuosity-drums-tree.json` was fetched via
  `/git/trees/<commit-sha>`; its top-level `.sha` is the **commit** SHA
  `9f04cf9a…`, not the tree object SHA `e583f827…` recorded in
  `virtuosity-drums-commit.json`. The tree content is still valid and every
  selected path was independently re-downloaded, but for strict reproducibility
  re-fetch `/git/trees/e583f82779accbbd028ee62b181068d3912e1e65` and save that
  response.
- The repository-page snapshot is a live page snapshot, not a pinned-commit
  page. The licence has not changed, and the `LICENSE` file at the pinned commit
  was independently fetched and hash-matched, so this is acceptable.
- CC0 does not grant trademark or endorsement rights. The courtesy attribution
  should not imply that Versilian Studios, Karoryfer Samples, Austin McMahon or
  Virtuosity Musical Instruments endorse DAWgify.

---

## 7. Drums approved-source register

Only one source is approved for the **drums** workstream. The keys/mallets
source register is in §12.5.

| Source id | Workstream | Title | Author / performer | Licence | Licence URL | Source / commit | Commercial use | Raw-file redistribution | App bundling | Attribution required | Evidence | Accepted files |
|---|---|---|---|---|---|---|---|---:|---:|---|---|---:|---|
| `virtuosity-drums` | drums | Virtuosity Drums | Versilian Studios and Karoryfer Samples; performer Austin McMahon; recorded at Virtuosity Musical Instruments, Boston, MA | **CC0-1.0** | <https://creativecommons.org/publicdomain/zero/1.0/> | <https://github.com/sfzinstruments/virtuosity_drums> @ `9f04cf9a734527edfbb0a4eee1f674e45bbf71bc` | **Yes** | **Yes** | **Yes** | No (courtesy only) | Saved full CC0 legal code + deed + repo page + commit/tree; live LICENSE hash match; 15/15 live source hash match; 15/15 output hash match; content correlation | **15** (12 clean + 3 perc advisory) |

**Approved asset ids (15):**

`core.drums.acoustic-room-{kick,snare,hatClosed,hatOpen,perc}`,
`core.drums.mpc60-boombap-{kick,snare,hatClosed,hatOpen,perc}`,
`core.drums.lofi-tape-{kick,snare,hatClosed,hatOpen,perc}`.

**Not approved / not yet present:** no other source has submitted a manifest or
evidence. Do not integrate anything from `keys-mallets`, `loops-fx` or
`strings-brass-vocals` until those workstreams deliver and are audited.

---

## 8. Drums NOTICE attribution lines

### 8.1 CC-BY candidates in the drums intake

**None in the drums intake.** All 15 accepted drums candidates are CC0 1.0.
Therefore **zero mandatory CC-BY NOTICE lines are required for the drums
intake.** The keys/mallets CC-BY lines are in §12.6 (Rhodes CC BY 4.0 and
Wurlitzer CC BY 3.0); those are required before the keys files are integrated.

If a future CC-BY candidate is accepted, the NOTICE must contain at minimum:

```
"<Title>" by <Author>, licensed under CC BY 4.0 (<licence URL>).
Source: <source URL>. Changes: <summary of modifications>.
No endorsement by the author or licensor is implied.
```

CC-BY also requires a link to the licence, retention of the title/author
identification, and an indication of modifications. CC-BY-SA and CC-BY-ND
material is not approvable under the current plan without separate clearance.

### 8.2 CC0 courtesy attribution — exact suggested lines for `NOTICE.md`

CC0 does not require attribution. The following block is the exact courtesy
credit recommended for the integrated pack; it matches the manifest's
`attributionText` and the source register:

```markdown
### DAWgify Core drum kits — acoustic-room, mpc60-boombap and lofi-tape

Fifteen one-shot WAVs in `src/library/packs/core/audio/drums/` (the `kick`,
`snare`, `hatClosed`, `hatOpen` and `perc` lanes of the Acoustic Room, MPC60
Boom-Bap and Lo-Fi Tape kits) include recordings from **Virtuosity Drums** by
Versilian Studios and Karoryfer Samples, performed by Austin McMahon at
Virtuosity Musical Instruments, Boston, MA.

Licensed under **CC0 1.0 Universal**:
<https://creativecommons.org/publicdomain/zero/1.0/>

Source: <https://github.com/sfzinstruments/virtuosity_drums> (commit
`9f04cf9a734527edfbb0a4eee1f674e45bbf71bc`).

The files were trimmed, downmixed to mono, gain-normalised to -1 dBFS and, for
the MPC60 Boom-Bap and Lo-Fi Tape kits, processed with the documented
kit-character chain in `samples/incoming/drums/licenses/SOURCES.md`. The
remaining drum lanes are original synthetic DAWgify content. CC0 requires no
attribution; this credit is provided as a courtesy. Versilian Studios,
Karoryfer Samples, Austin McMahon and Virtuosity Musical Instruments do not
endorse DAWgify.
```

Do **not** add the existing `NOTICE.md` sentence "No third-party recordings …
are bundled" after integration; it will be false for these 15 files.

---

## 9. PENDING workstreams and exact evidence needed

**Updated 19:34Z; superseded by §15–§18.** This table replaced the
empty-directory view from the drums audit. All four workstreams have now
delivered; the final status is in §18.

| Workstream | Current contents | Status | Evidence needed before audit / integration |
|---|---|---|---|
| `samples/incoming/drums` | 15 WAVs, manifest, README, licence evidence | **Audited — 15 ACCEPT, 21 no-change, 0 reject** | Freeze manifest; record final hash |
| `samples/incoming/keys-mallets` | 18 WAVs, manifest, README, licence evidence | **Audited — 18 ACCEPT, 0 reject, conditions in §12** | Resolve Celeste/Wurlitzer/CC-BY/tuning items |
| `samples/incoming/loops-fx` | **17 WAVs + `licenses/` legal texts and evidence; no `manifest.json`/`README.md`** | **PENDING** | `manifest.json` mapping each WAV to source URL, author, licence name+URL, attribution, SHA-256, ffprobe data, intended asset id, BPM/key/root where applicable; `README.md`; confirmation that each loop is performed/real. The evidence files are present but cannot be tied to individual WAVs without the manifest. |
| `samples/incoming/strings-brass-vocals` | **20 WAVs + `manifest.json`, `README.md`, `licenses/` evidence** | **PENDING independent audit** | Apply the same gates as the drums/keys audits; this workstream landed after the keys cut-off and was not audited in this follow-up. Needs vocal performer consent and CC0/CC-BY terms; section/articulation details |

No candidate from `loops-fx` or `strings-brass-vocals` can be accepted or
rejected yet. The tracker still says `running` for all four rows; update it when
each workstream lands.

---

## 10. Drums integration blockers (updated 19:34Z)

> `scripts/audit-licenses.mjs`, `src/library/types.ts` and
> `src/library/manifest.ts` now accept `CC-BY-3.0`, `CC-BY-4.0` and `mixed`
> (19:27Z), so the earlier “extend the schema” blocker is partly resolved. The
> drums-specific blockers below remain; see §12.10 and §14 for the combined
> view.

1. **Freeze the drums workstream and record the final manifest hash.** The
   intake changed during this audit; do not integrate a moving target.
2. **Resolve the undeclared-audio errors** from
   `node scripts/audit-licenses.mjs`. At the 19:38Z recheck there are **70**
   undeclared files: 15 drums + 18 keys-mallets + 17 loops-fx + 20
   strings-brass-vocals. Choose: skip `samples` in `walk`, declare the intake in
   `docs/audio-manifest.json`, or keep intake audio out of the committed tree.
   Until fixed, `npm run verify` / `audit:licenses --strict` fails.
3. **Fix the licence register before replacing bytes.** Update
   `src/library/packs/core/manifest.ts` so the 15 drum assets carry
   `license: "CC0-1.0"`, the Virtuosity/Karoryfer author string and the source
   URL/commit instead of the hardcoded `"original"` / `CORE_AUTHOR` /
   `CORE_SOURCE`. The pack-level licence can now be `mixed` (allowed by the
   updated audit) or `CC0-1.0` if the synthetic files are treated as
   CC0-dedicated originals. The audit still reads `pack.license` for every file,
   so add per-asset attribution fields and enforcement before mixing CC0,
   CC-BY and original audio.
4. **Regenerate `src/library/packs/core/generated.ts`** after byte replacement:
   update `durationSec`, `sampleRate` (new files are 48 kHz; current rows say
   44,100), `sizeBytes`, `waveformPeaks`, and the header comment. Do not hand-
   edit only the metadata; run the catalogue build/generator so peaks and
   durations match the actual audio.
5. **Replace only the 15 mapped WAV bytes** at
   `src/library/packs/core/audio/drums/<kit>-<lane>.wav`. Keep the 21 synthetic
   lanes untouched. Keep all asset ids and `kitLanes` mappings unchanged — the
   audit confirmed all 36 ids and all 15 destinations already exist.
6. **Update `NOTICE.md` and `src/library/packs/LICENSES.md`** with the CC0
   source, author, commit and courtesy attribution in §8.2; remove the
   "no third-party recordings" claim for these 15 files. The keys/mallets
   CC-BY lines in §12.6 must be added in the same change.
7. **Update `docs/audio-manifest.json` and the tracker.** If the intake stays in
   the repo, declare the 15 drum files with `license: "CC0-1.0"`, source, author
   and `redistributable: true`. Mark drums complete in
   `docs/SAMPLE-SOURCING-TRACKER.md`.
8. **Decide whether intake WAVs/evidence are committed.** `samples/` is
   currently untracked. Committing 15 drums + 18 keys WAVs plus evidence is fine
   for provenance but changes the repo audit surface; committing only the
   manifest/evidence and keeping audio external is the alternative.
9. **Run the full verification loop** after integration:
   `npm run typecheck`, library tests, waveform/duration tests,
   `npm run audit:licenses -- --strict`, and a session-load smoke test to confirm
   saved sessions still resolve the same asset ids.
10. **Resolve or accept the percussion advisory.** Obtain written confirmation
    for the three VSCO 2 Pro-derived percussion files or substitute them. This
    is non-blocking but should be closed before a public release.
11. **Re-fetch the tree evidence** at
    `/git/trees/e583f82779accbbd028ee62b181068d3912e1e65` if strict reproducibility
    of the saved `tree.json` is required.
12. **Audit the remaining workstreams** (`loops-fx`, `strings-brass-vocals`)
    when their manifests land. Do not integrate their partial audio before
    that; see §13.

---

## 11. Drums bottom line (see §14 for combined status)

- **Accepted: 15.** All delivered drum WAVs are licence-cleared CC0 1.0
  recordings from a pinned, independently verified source; all hashes, ffprobe
  fields, durations, non-silence and peak gates pass; all map to existing
  DAWgify asset ids.
- **Rejected: 0.** No NC/ND/SA-only, music-only EULA, commercial-pack,
  Spotify/demo or unverifiable-provenance candidate was found.
- **Pending at drums-audit time: 3 workstreams** (`keys-mallets`, `loops-fx`,
  `strings-brass-vocals`) with zero files/manifests; plus the non-blocking
  VSCO 2 Pro percussion confirmation advisory. **Update 19:34Z:** keys-mallets
  has delivered 18 candidates and is audited in §12; `loops-fx` and
  `strings-brass-vocals` remain pending (§13).
- **Licence conflicts:** none blocking. The material conflicts are integration
  metadata (`original` labels in `NOTICE.md`, `LICENSES.md`, `manifest.ts`,
  `generated.ts`) and the licence audit's undeclared-intake errors (15 drums at
  this snapshot; **70 overall at the 19:38Z recheck**, including keys-mallets
  and the two remaining workstreams). Fix both before replacing pack audio.

---

## 12. Keys, mallets, plucked and guitar intake — follow-up audit

### 12.1 Scope, snapshot and independent method

> **Refinement note (19:53Z):** the Celeste SSO conflict has been resolved by
> replacing it with Freesound 420489 (CC0, lossy preview); the Greg Sullivan
> README is now saved; `mallet-f4` and `muted-pluck-e2` were pitch-corrected.
> The §12 text below is the original keys audit snapshot; the current refined
> manifest is audited in §17.

`keys-mallets` delivered **18 candidates**: 16 CC0-1.0 and 2 CC-BY
(`rhodes-c3` CC BY 4.0, `wurlitzer-e3` CC BY 3.0). The intake covers the
natural/electromechanical keys, mallet, plucked, guitar and upright-bass
targets in `docs/SAMPLE-SOURCING-PLAN.md`; no synth-pad/lead target is in this
set.

Snapshot audited: `manifest.json` SHA-256
`5dd4bf006eaee226570695faa0a9f3759b29fd50d7a64c8d68262247acf3e636`,
`README.md` SHA-256
`6bdf969b63211d51e7ef59a85d7d3fa4773c07960388563a35c7c45256e77bdc`,
all 18 WAVs aggregate
`a51266dd95b723a213c48ae360b5521b45baf5600154d96b76d8fd38fdaf96ff`.
The manifest was stable from 19:26Z to the 19:34Z audit cut-off.

For every candidate this audit independently:

1. Recomputed output SHA-256 and file size; **18/18 output hashes and 18/18
   sizes match the manifest.**
2. Ran `ffprobe`; **18/18 are `pcm_s24le`, 48 kHz, mono, 24-bit**, with
   durations matching the manifest.
3. Ran `ffmpeg volumedetect` and `astats`; **18/18 non-silent**, peak
   **-1.0 dBFS**, RMS **-8.94 to -30.84 dBFS**, no clipping, no NaN/Inf,
   DC offset ≤ 2.9 × 10⁻⁴.
4. Re-downloaded every direct source URL and downloaded + extracted every
   archive source (`Glass`, `SpanishClassicalGuitar`, `Kalimba`); **18/18 source
   SHA-256 values match `source.sourceSha256`**, and source codec/rate/channels
   match the manifest (FLAC `bits_per_sample` reports 0 via ffprobe but
   `bits_per_raw_sample` is 16; not a mismatch).
5. Checked the live licence evidence: Freesound sound pages (all six), jRhodes
   3d `LICENSE`, Greg Sullivan E-Pianos `README`/`LICENSE`, VCSL
   `LICENSE`/`README`, VSCO 2 CE `LICENSE`/`README`, the SSO Celeste folder
   `README`, the SSO top-level `LICENSE`, and the FreePats archive `readme.txt`
   files. The saved legal texts/READMEs match the live source; the Freesound
   snapshots match the live pages on title, author and CC0 licence (they are not
   byte-identical page snapshots). The Greg Sullivan README is **not saved** in
   `licenses/` (live copy fetched and verified).
6. Checked every intended asset id and destination path in
   `src/library/packs/core/generated.ts`; **18/18 ids exist and 18/18
   `outputFile` paths map exactly to the existing generated file paths**.
7. Measured root pitch and transposition independently (FFT peak,
   autocorrelation, source↔output pitch ratio; spectral peaks for the chord;
   pitch contour for the slide) and compared with `outputTuning`. Results are
   in §12.8.
8. Checked `KEEP_SYNTHETIC`/`BLOCKED` decisions against the plan and the
   "no synthetic stand-in presented as a recording" rule (§12.9).
9. Re-ran `node scripts/audit-licenses.mjs --json`; it fails on undeclared
   intake audio, including all 18 keys-mallets files (§12.10).

> **App-code note.** Between the drums audit and this audit, another agent added
> `CC-BY-3.0`, `CC-BY-4.0` and `mixed` to `src/library/types.ts`,
> `src/library/manifest.ts` and `scripts/audit-licenses.mjs` (19:27Z). Those
> changes are read-only inputs to this audit. `src/library/packs/LICENSES.md`,
> `NOTICE.md`, `src/library/packs/core/manifest.ts` and `generated.ts` were not
> updated and still carry the old CC0-only/original wording (§12.10).

### 12.2 Verdict summary — keys/mallets

| Outcome | Count |
|---|---:|
| **ACCEPT** | **18** |
| **REJECT** | **0** |
| **PENDING candidate files** | **0** |
| `KEEP_SYNTHETIC` | **0** |
| `BLOCKED` | **0** |
| Total candidates | **18** |

Of the 18 accepted: **16 CC0-1.0 + 2 CC-BY** (CC BY 4.0 Rhodes, CC BY 3.0
Wurlitzer). Six accepted files are sourced from **lossy Freesound HQ previews**
and are flagged for a future lossless upgrade. Two accepted files need a
**significant residual-tuning metadata correction** (`upright-c2`,
`muted-pluck-e2`). One accepted file is a **content-fit advisory**
(`glass-bell-c5` is a tuned water glass, not a struck glass bell). One accepted
CC-BY file has an **evidence-bundle gap** (Greg Sullivan README not saved).
`celesta-a4` is accepted **conditionally** because of the SSO licence conflict.

### 12.3 Per-candidate results

`*` lossy Freesound HQ preview source — accepted with quality flag.
`†` residual-tuning metadata correction required before integration.
`‡` licence-evidence conflict — accepted conditionally (Celeste; §12.5).
`§` content-fit advisory (glass bell is a tuned water glass).
`¶` CC-BY — exact attribution required (§12.6).
`Δ` evidence-bundle gap — add Greg Sullivan README snapshot.

| # | Asset id | Delivered file | Claimed source file | Licence | Duration | Peak / RMS (dBFS) | Verdict |
|---:|---|---|---|---|---:|---|---|
| 1 | `core.instruments.upright-c2` | `audio/bass/upright-c2.wav` | `Strings/Solo Contrabass/Pizz/BKCtbss_Pizz_C1_v3_rr1.wav` | CC0-1.0 | 2.000000 | -1.0 / -18.5 | **ACCEPT** † |
| 2 | `core.instruments.rhodes-c3` | `audio/keys/rhodes-c3.wav` | `jRhodes3d-mono/A_050__D3_4.flac` | CC-BY-4.0 | 2.500000 | -1.0 / -11.1 | **ACCEPT** ¶ |
| 3 | `core.instruments.wurlitzer-e3` | `audio/keys/wurlitzer-e3.wav` | `Wurlitzer EP200/Samples/e3f.flac` | CC-BY-3.0 | 2.299979 | -1.0 / -14.3 | **ACCEPT** ¶ Δ |
| 4 | `core.instruments.vintage-organ-g3` | `audio/keys/vintage-organ-g3.wav` | `g3.wav` (sound 333759), HQ preview | CC0-1.0 | 1.690000 | -1.0 / -8.9 | **ACCEPT** * |
| 5 | `core.instruments.glass-bell-c5` | `audio/keys/glass-bell-c5.wav` | `Glass-SFZ-20191227/samples/C5_01.wav` | CC0-1.0 | 1.797333 | -1.0 / -21.8 | **ACCEPT** § |
| 6 | `core.instruments.celesta-a4` | `audio/keys/celesta-a4.wav` | `Sonatina Symphonic Orchestra/Samples/Celeste/celeste-g#4-hard.flac` | CC0-1.0 | 3.000000 | -1.0 / -12.8 | **ACCEPT** ‡ |
| 7 | `core.instruments.mallet-f4` | `audio/keys/mallet-f4.wav` | `Idiophones/Struck Idiophones/Xylophone/Medium Mallets/Xylo_Medium_G3_ff_01_far.wav` | CC0-1.0 | 1.500000 | -1.0 / -27.6 | **ACCEPT** |
| 8 | `core.instruments.music-box-c5` | `audio/keys/music-box-c5.wav` | `MUSIC BOX D 3.wav` (sound 70183), HQ preview | CC0-1.0 | 1.200000 | -1.0 / -30.8 | **ACCEPT** * |
| 9 | `core.instruments.nylon-g3` | `audio/pluck/nylon-g3.wav` | `SpanishClassicalGuitar-SFZ-20190618/samples/G3.wav` | CC0-1.0 | 2.500000 | -1.0 / -19.5 | **ACCEPT** |
| 10 | `core.instruments.koto-a3` | `audio/pluck/koto-a3.wav` | `Koto C4.wav` (sound 223958), HQ preview | CC0-1.0 | 3.000000 | -1.0 / -26.1 | **ACCEPT** * |
| 11 | `core.instruments.harp-c4` | `audio/pluck/harp-c4.wav` | `Chordophones/Composite Chordophones/Folk Harp/EWHarp_Normal_C3_v3_RR1.wav` | CC0-1.0 | 3.000000 | -1.0 / -20.5 | **ACCEPT** |
| 12 | `core.instruments.kalimba-e4` | `audio/pluck/kalimba-e4.wav` | `Kalimba-SFZ-20190723/samples/3_01.wav` | CC0-1.0 | 1.500000 | -1.0 / -23.6 | **ACCEPT** |
| 13 | `core.instruments.marimba-c4` | `audio/pluck/marimba-c4.wav` | `Idiophones/Struck Idiophones/Marimba/Marimba_hit_Outrigger_G2_loud_01.wav` | CC0-1.0 | 2.000000 | -1.0 / -21.4 | **ACCEPT** |
| 14 | `core.instruments.pizzicato-g2` | `audio/pluck/pizzicato-g2.wav` | `Strings/Solo Contrabass/Pizz/BKCtbss_Pizz_G#1_v1_rr1.wav` | CC0-1.0 | 1.200000 | -1.0 / -14.2 | **ACCEPT** |
| 15 | `core.instruments.clean-chord-g` | `audio/pluck/clean-chord-g.wav` | `Acoustic Japan Guitar FG-151. G.` (sound 420954), HQ preview | CC0-1.0 | 2.600000 | -1.0 / -15.7 | **ACCEPT** * |
| 16 | `core.instruments.muted-pluck-e2` | `audio/pluck/muted-pluck-e2.wav` | `E Note_mute.wav` (sound 56120), HQ preview | CC0-1.0 | 0.500000 | -1.0 / -24.7 | **ACCEPT** * † |
| 17 | `core.instruments.slide-a3` | `audio/pluck/slide-a3.wav` | `Guitar glissando D3 to A3` (sound 328880), HQ preview | CC0-1.0 | 1.800000 | -1.0 / -21.9 | **ACCEPT** * |
| 18 | `core.instruments.reverse-guitar-c4` | `audio/pluck/reverse-guitar-c4.wav` | `SpanishClassicalGuitar-SFZ-20190618/samples/C4.wav` | CC0-1.0 | 2.000000 | -1.0 / -20.9 | **ACCEPT** |

### 12.4 SHA-256 verification — keys/mallets

| Asset id | Delivered output SHA-256 | Claimed source SHA-256 | Match |
|---|---|---|---|
| `core.instruments.upright-c2` | `07906d58d3051e981243a150a12423cd49341d62597421243ae89a4e7326c2b4` | `706d82ca773408bb6cd6f22466d5d017c1d36a9055f3a6b6af864407b26c5a0d` | output / source |
| `core.instruments.rhodes-c3` | `e1496cdc9d089c7bc19a0e56198d90dff7fbf2b49ce7f1b44def002c35899d36` | `f3ded88aae3f357e4d2f5471ea382fef2eb5cc96ab1a8b2b9080974b1cf66b02` | output / source |
| `core.instruments.wurlitzer-e3` | `9279c58dbebb9b29db718e34e814dc8f4dfa440e0a39c76d38de1a9688df3ff0` | `ff6cabe344d017ab2f00dfcb62e2017b3f5a6256c6c3694c47ce6bd04be01be0` | output / source |
| `core.instruments.vintage-organ-g3` | `d137ae7f9498f2c49bc2252a7d33ea74e0fe4eefb2b7aaa1a8b6a508f8000ae1` | `5be967c373a4807ec69242ad69bfedc1d77b7085d935a8aea7a26d5f5db3e91a` | output / source |
| `core.instruments.glass-bell-c5` | `1410f3337b0320441170c65c750f0abe618fda1f2a11e20b3bd3dc8216f9b3b7` | `0a02ebda312bb914e8ea19d1cd1d2922a968bec70579be173d46e030759353ce` | output / source |
| `core.instruments.celesta-a4` | `a0b723d07761bc5341d89472cd4508754c23dafab05585d3633597bf365d9469` | `11eb5ce9fe0eb5274c8cc04c7e27fdb99ab97a4123abb064056eeeb4b49e0eb9` | output / source |
| `core.instruments.mallet-f4` | `ad073f4951dbd7c135142d39a75623eddb4e4eeac41f7753126fbdc65c063fcd` | `7fd42d4a659886367b7a54275e4050328385294e680de33eba5ee0007e53eb7c` | output / source |
| `core.instruments.music-box-c5` | `c85ee012b386641b05a104d2a9a90dac4eba48684e87689f2282e6bd1b353a0b` | `cbad2fb8e904d5000126cacc21bb5519729ca1cb24d3107f4bb0da8a57cee83f` | output / source |
| `core.instruments.nylon-g3` | `c69c2d628f0440d71726ea2772269d5b202831a30026836a490b8af02302247b` | `c2d1a00e90a4ce14756a45836be5a9f4bb379c4ac72f6a124f4227426e9e1541` | output / source |
| `core.instruments.koto-a3` | `2c9d74f59dd01a4572a2add0883b96e85bbda2d0c2aeeb3bd726dcf73edf272d` | `8244f74491acea94e9e2871d349dc3fbac639f4e4331bc241115201604d8d9ce` | output / source |
| `core.instruments.harp-c4` | `920f1611b397fa129a4358bbf110bfa11d88e3f8f352e5c20cd1453f9c174053` | `f5263188078d1e297d6c8500e9238b61dbe0b9ac848da901880c408c38b1d37b` | output / source |
| `core.instruments.kalimba-e4` | `e7291f5d78780391ddd2d39059b23bb6f7e515b8804207f52c89b81bf3baa936` | `d64df74e5dd506b0b9a82f67b05b458bcc7964d800906485022f52a0eccb2e60` | output / source |
| `core.instruments.marimba-c4` | `328ad4cfe3da1402694d40ba998016dbf3661d01283103c88338c3fad4044f09` | `3bd173f56481e537c3489a94d1e4dd59c304f9f98679c7c90890fc9f5795c25d` | output / source |
| `core.instruments.pizzicato-g2` | `21ec952c17a762249a16ac6c7c970d1f6c680432ce7430219d69250366a44a00` | `bf377a41759c17794901957edc89ff48fb405f98879549916d9b228492f7f8d1` | output / source |
| `core.instruments.clean-chord-g` | `e6f8871e8570da125c864a0678026e997c3b6d1373178209c17079175bd57693` | `3f71e86805be206fd01f08ea4174317e5da85b1d067a37d3627a97e3e5ca3313` | output / source |
| `core.instruments.muted-pluck-e2` | `e563231cf614dfbfd6a60b76fe53ebae3051db668ea8d2d9e19d8b91f996ad92` | `33143cff47b0dc31b2379cc09ee443c2d5793c19baa03a544b040a9a6dc0ebeb` | output / source |
| `core.instruments.slide-a3` | `396d808d06ae439326d7a368f67ef4195cb7e27f4d98969e1a2c4cc4a4981f62` | `18fd40c2d60c960c2f9efa53e5b11f6cfe2c0e33dc8e9e1effa1b245e1ecd7e9` | output / source |
| `core.instruments.reverse-guitar-c4` | `163a34b8e61822d23c313d31143db73fe6ea170baa96c59d9ddaa62d6302774e` | `b37fb9279079aa3334cd217bb4e0eba8e2618219c9cd646c793fab685a4bed46` | output / source |

Every row above is a match: the delivered output matches `output.sha256` and the
source matches `source.sourceSha256`.

### 12.5 Licence findings and source register — keys/mallets

| Source | Assets | Licence | Evidence checked | Commercial | Raw-file redistribution | Attribution | Verdict |
|---|---|---|---:|---:|---|---|---|
| VSCO 2 Community Edition | `upright-c2`, `pizzicato-g2` | CC0-1.0 | `VSCO-2-CE-LICENSE.txt` matches live `LICENSE`; live README; source hashes | Yes | Yes | Not required | ACCEPT |
| jRhodes3d (1977 Rhodes Mark I Stage 73) | `rhodes-c3` | CC-BY-4.0 | `jRhodes3d-LICENSE.txt` matches live `LICENSE`; license explicitly permits distribution in an application/sample set under CC BY 4.0 | Yes | Yes | **Required** — exact line §12.6 | ACCEPT ¶ |
| Greg Sullivan's E-Pianos (Wurlitzer EP200) | `wurlitzer-e3` | CC-BY-3.0 | `GregSullivan-E-Pianos-LICENSE.txt` matches live `LICENSE`; live `README` states CC BY 3.0 and requests attribution; **README not saved locally** | Yes | Yes | **Required** — exact line §12.6 | ACCEPT ¶ Δ |
| FreePats Glass (glasses of water) | `glass-bell-c5` | CC0-1.0 | Archive `readme.txt` matches saved README; CC0 dedication | Yes | Yes | Not required | ACCEPT § |
| Sonatina Symphonic Orchestra fork — Celeste folder | `celesta-a4` | CC0-1.0 folder claim; **top-level SSO LICENSE is CC Sampling Plus 1.0** | Folder `README.md` says public domain/CC0 and cites Freesound pack 6166; live Freesound pack shows CC0; top-level `SSO-LICENSE.txt` says Sampling Plus 1.0 | Conditional | Conditional | Not required if folder CC0 applies | **ACCEPT ‡** — or PENDING if strict |
| VCSL | `mallet-f4`, `harp-c4`, `marimba-c4` | CC0-1.0 | `VCSL-LICENSE.txt`/`README` match live; README says CC0 | Yes | Yes | Not required | ACCEPT |
| FreePats Spanish Classical Guitar | `nylon-g3`, `reverse-guitar-c4` | CC0-1.0 | Archive `readme.txt` matches saved README; CC0 dedication | Yes | Yes | Not required | ACCEPT |
| FreePats Kalimba | `kalimba-e4` | CC0-1.0 | Archive `readme.txt` matches saved README; CC0 dedication | Yes | Yes | Not required | ACCEPT |
| Freesound sounds 333759, 70183, 223958, 420954, 56120, 328880 | `vintage-organ-g3`, `music-box-c5`, `koto-a3`, `clean-chord-g`, `muted-pluck-e2`, `slide-a3` | CC0-1.0 | Saved HTML snapshots and live pages all show **Creative Commons 0** and the correct title/author | Yes | Yes | Not required | ACCEPT * |

**Counts:** 16 CC0-1.0 + 2 CC-BY. No CC-NC, CC-ND, CC-SA-only, music-only
EULA, Spotify/demo capture or commercial sample-pack restriction was found. The
two CC-BY licences permit commercial use and raw-file redistribution in an
open-source repository and a bundled app, provided attribution is given.

#### 12.5.1 Celeste licence conflict (conditional acceptance)

- **Conflict:** the SSO fork's top-level `LICENSE` says the library is
  distributed under **Creative Commons Sampling Plus 1.0**; the Celeste folder
  `README.md` says the samples are from Freesound pack 6166 and are **CC0
  (public domain)**. The Freesound pack page and all 12 pack sounds show CC0,
  and the specific `G#4 hard.wav` (sound 96058) is in that pack.
- **Audit position:** the folder-level CC0 notice is specific to the Celeste
  samples and is corroborated by the CC0 Freesound source, so the candidate is
  **accepted conditionally**. The top-level Sampling Plus 1.0 statement must not
  be used as the authority for this file, and the conflict must be recorded in
  the licence register.
- **If strict top-level evidence is required:** treat `celesta-a4` as
  **PENDING** until either (a) the SSO fork maintainer confirms in writing that
  the Celeste folder is CC0, or (b) the specific Freesound sound page
  <https://freesound.org/people/stamperadam/sounds/96058/> is saved as evidence
  and the licence register records the folder-level exception. Otherwise
  replace with a source whose top-level licence is unambiguously CC0.
- **Do not rely on** `licenses/SSO-LICENSE.txt` (Sampling Plus 1.0) as the
  Celeste licence; it is retained only to document the conflict.

#### 12.5.2 Wurlitzer evidence-bundle gap

The saved `licenses/GregSullivan-E-Pianos-LICENSE.txt` is the generic CC BY 3.0
legal code. The repository `README` — which states that the samples are CC BY
3.0 and that attribution is requested — is **not saved** in `licenses/`.
The live README was fetched and confirms the licence, so the candidate is
accepted, but the offline evidence bundle is incomplete. Add
`licenses/GregSullivan-E-Pianos-README.md` (or a source-page snapshot) and
reference it in `source.licenseEvidenceFile`.

### 12.6 Exact required CC-BY attribution lines

These lines are **required**, not courtesy. They must appear in `NOTICE.md`,
`src/library/packs/LICENSES.md`, the app's about/credits surface, and the
asset-level `attribution`/`licenseUrl` metadata. The current manifest
`attributionText` names the author/source/licence but omits the licence URL and
an explicit modification statement; the README lines include the URLs but not
the modifications. Use these exact blocks:

```markdown
### CC BY 4.0 — jRhodes3d (core.instruments.rhodes-c3)

"jRhodes3d — 1977 Rhodes Mark I Stage 73" samples by Jeffrey Learman,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://github.com/sfzinstruments/jlearman.jRhodes3d.
Changes: one D3 sample was trimmed, decoded to mono 48 kHz, high-pass filtered,
pitch-shifted down 2 semitones to C3, faded and peak-normalised to -1 dBFS.
No endorsement by Jeffrey Learman or jRhodes3d is implied.
```

```markdown
### CC BY 3.0 — Greg Sullivan's E-Pianos (core.instruments.wurlitzer-e3)

"Greg Sullivan's E-Pianos — Wurlitzer EP200" samples by Greg Sullivan
(http://www.sullivang.net/), SFZ mapping by kinwie, licensed under Creative
Commons Attribution 3.0 Unported (CC BY 3.0),
https://creativecommons.org/licenses/by/3.0/.
Source: https://github.com/sfzinstruments/GregSullivan.E-Pianos.
Changes: one E3 sample was trimmed, decoded to mono 48 kHz, high-pass filtered,
faded and peak-normalised to -1 dBFS.
No endorsement by Greg Sullivan or kinwie is implied.
```

CC BY 4.0 requires the creator identification, a licence link, an indication
of modifications, and retention of notices; CC BY 3.0 requires the author,
title (if supplied), source URI, licence URI, and an adaptation credit. The
blocks above satisfy both. Neither licence permits implying endorsement.

### 12.7 Lossy previews and content-fit flags

Six accepted files use Freesound's public HQ preview MP3 because the original
WAV download requires a Freesound login. The output files are valid 48 kHz
24-bit WAVs, but they are upsampled from lossy sources. This is a **quality
flag, not a licence rejection**: the underlying sounds are CC0, and CC0 permits
replacing the preview with the original lossless WAV later without re-clearance.

| Asset | Freesound source | Preview format | Flag |
|---|---|---|---|
| `core.instruments.vintage-organ-g3` | sound 333759 `g3.wav` by hammondman | MP3, **32 kHz**, mono, 142.8 kbps | Worst lossy source; flag for lossless upgrade |
| `core.instruments.music-box-c5` | sound 70183 `MUSIC BOX D 3.wav` by folkman | MP3, 44.1 kHz, mono, 187.6 kbps | Lossy preview; upgrade recommended |
| `core.instruments.koto-a3` | sound 223958 `Koto C4.wav` by --DeletedUser-- | MP3, 44.1 kHz, mono, 183.6 kbps | Lossy preview; upgrade recommended |
| `core.instruments.clean-chord-g` | sound 420954 `Acoustic Japan Guitar FG-151. G.` by Black_River_Phonogram | MP3, 44.1 kHz, **stereo**, 136.8 kbps | Lossy preview; upgrade recommended |
| `core.instruments.muted-pluck-e2` | sound 56120 `E Note_mute.wav` by guitarmaster | MP3, 44.1 kHz, mono, 212.1 kbps | Lossy preview; upgrade recommended |
| `core.instruments.slide-a3` | sound 328880 `Guitar glissando D3 to A3` by oso79 | MP3, 44.1 kHz, mono, 193.0 kbps | Lossy preview; upgrade recommended |

**Content-fit advisories (not licence/technical failures):**

- `glass-bell-c5` is **tuned glasses of water**, not a struck glass bell. It is
  a real glass-resonance recording at C5 and is licence-clear, but the timbre is
  not a bell. Keep the “tuned-glass substitute” flag in the pack description and
  consider a true struck-glass-bell source later. Do not relabel it as a bell
  without disclosure.
- `mallet-f4` uses a xylophone bar; this is a valid mallet instrument for the
  generic “Mallet” asset.
- `vintage-organ-g3` is a Hammond tonewheel note; valid for “Vintage Organ”.
- `reverse-guitar-c4` is a real guitar recording reversed; valid for “Reverse
  Guitar”.

### 12.8 Root note, transposition and residual-tuning verification

Method: decode each delivered WAV to mono 48 kHz float; estimate f0 with FFT
peak and autocorrelation on a stable post-onset window; measure the source with
the same method and compare the source→output ratio with the documented
transposition. For the chord, inspect spectral peaks; for the slide, inspect
the pitch contour; for the music box, account for inharmonic partials.

#### 12.8.1 Transposition

| Asset | Source note | Target note | Documented semitones | Measured source→output ratio | Result |
|---|---|---|---:|---:|---|
| `upright-c2` | C2 | C2 | 0.00 | 0.00 | Correct |
| `rhodes-c3` | D3 | C3 | -2.00 | -2.00 | Correct |
| `wurlitzer-e3` | E3 | E3 | 0.00 | 0.00 | Correct |
| `vintage-organ-g3` | G3 | G3 | 0.00 | 0.00 | Correct |
| `glass-bell-c5` | C5 | C5 | 0.00 | 0.00 | Correct |
| `celesta-a4` | G#4 | A4 | +1.00 | +1.00 | Correct |
| `mallet-f4` | G4 | F4 | -2.00 | -2.00 | Correct |
| `music-box-c5` | D5 | C5 | -2.00 | Inharmonic; output root C5 confirmed | Correct root; remeasure residual |
| `nylon-g3` | G3 | G3 | 0.00 | 0.00 | Correct |
| `koto-a3` | C4 | A3 | -3.00 | -3.00 | Correct |
| `harp-c4` | C3 (sounding C4) | C4 | 0.00 | 0.00 | Correct |
| `kalimba-e4` | E4 (+42 cents) | E4 | -0.42 | -0.42 | Correct |
| `marimba-c4` | G3 | C4 | +5.00 | +5.00 | Correct |
| `pizzicato-g2` | G#2 | G2 | -1.00 | ≈ -0.97 by absolute pitch | Correct |
| `clean-chord-g` | G2/G major | G2/G major | 0.00 | 0.00; spectral G2/B2/D3/G3 | Correct |
| `muted-pluck-e2` | E2 | E2 | 0.00 | 0.00 | Root E2; tuning flat (see below) |
| `slide-a3` | D3 glissando → A3 | A3 | 0.00 | Gesture; final A3 ≈ 219.7 Hz | Correct |
| `reverse-guitar-c4` | C4 | C4 | 0.00 | 0.00 | Correct |

**Conclusion:** every documented transposition is independently confirmed for
the clearly measurable files. `music-box-c5` is inharmonic but lands on C5;
`slide-a3` is a real D3→A3 gesture whose final sustained pitch is A3. No
candidate is transposed to the wrong note.

#### 12.8.2 Residual tuning — metadata corrections required

`outputTuning.residualCents` is intended to be usable as a sampler tune offset.
Independent measurement found the following differences. “Action” means what
the integration must do before using the value.

| Asset | Target Hz | Manifest measured / residual | Independent measured / residual | Action |
|---|---:|---|---:|---|
| `upright-c2` | 65.41 | 65.92 / **+13.5 c** | 65.32 / **-2.4 c** | **Re-measure and correct**; the independent estimate contradicts the “+14 cents” claim |
| `rhodes-c3` | 130.81 | 131.84 / +13.5 c | 131.34 / +7.0 c | Correct; minor |
| `wurlitzer-e3` | 164.81 | 165.53 / +7.5 c | 165.23 / +4.4 c | Correct; minor |
| `vintage-organ-g3` | 196.00 | 196.29 / +2.6 c | 196.14 / +1.3 c | Fine / minor |
| `glass-bell-c5` | 523.25 | 522.90 / -1.2 c | 522.96 / -1.0 c | Fine |
| `celesta-a4` | 440.00 | 439.50 / -2.0 c | 439.25 / -3.0 c | Fine / minor |
| `mallet-f4` | 349.23 | 350.83 / +7.9 c | 350.90 / +8.2 c | Fine |
| `music-box-c5` | 523.25 | 521.48 / -5.9 c | 518.0–523.5 / ambiguous | Remeasure with a dedicated inharmonic estimator; root is C5 |
| `nylon-g3` | 196.00 | 196.29 / +2.6 c | 196.28 / +2.5 c | Fine |
| `koto-a3` | 220.00 | 219.73 / -2.1 c | 219.90 / -0.8 c | Fine / minor |
| `harp-c4` | 261.63 | 260.74 / -5.9 c | 261.32 / -2.0 c | Correct; minor |
| `kalimba-e4` | 329.63 | 329.60 / -0.1 c | 330.75 / +5.9 c | Correct; minor |
| `marimba-c4` | 261.63 | 260.74 / -5.9 c | 261.51 / -0.8 c | Correct; minor |
| `pizzicato-g2` | 98.00 | 98.14 / +2.5 c | 98.57 / +10.1 c | Correct; minor |
| `clean-chord-g` | 98.00 | 98.14 / +2.5 c | root 97.4 / ~-10.6 c | Natural tuning; update residual |
| `muted-pluck-e2` | 82.41 | 82.05 / -7.5 c | 80.87 / **-32.7 c** | **Re-measure; correct metadata and/or retune to E2**; independent estimate ~33 cents flat |
| `slide-a3` | 220.00 | 219.70 / -2.4 c | 219.73 / -2.1 c | Fine |
| `reverse-guitar-c4` | 261.63 | 262.21 / +3.9 c | 262.80 / +7.7 c | Correct; minor |

**Action:** update `manifest.json`, `README.md` and any integration tune-offset
table. The two significant discrepancies are `upright-c2` (manifest says +13.5,
independent estimate ~-2.4) and `muted-pluck-e2` (manifest says -7.5,
independent estimate ~-32.7); re-measure both with a dedicated estimator before
applying a tune offset. Applying the manifest values unverified could detune
those assets. The README statement “Most files are within ±8 cents; the upright
bass and Rhodes are about +14 cents” does not match this audit's independent
measurement (upright ≈ -2 cents, Rhodes ≈ +7 cents); re-measure and correct the
wording.

### 12.9 Asset ids, paths and KEEP_SYNTHETIC/BLOCKED decisions

- **18/18 intended asset ids exist** in `src/library/packs/core/generated.ts`.
- **18/18 output paths map exactly** to the existing generated file paths
  (`bass/upright-c2.wav`, `keys/*.wav`, `pluck/*.wav`); no asset id or file path
  needs to change.
- The existing `rootNote` fields already match the target notes
  (C2, C3, E3, G3, C5, A4, F4, C5, G3, A3, C4, E4, C4, G2, G2, E2, A3, C4).
- **Replaced: 18. KEEP_SYNTHETIC: 0. BLOCKED: 0.** This is consistent with the
  plan: all 18 targets are natural/electromechanical/plucked instruments. No
  synth-pad or synth-lead target is in this workstream, so there is no
  keep-synthetic requirement here.
- `glass-bell-c5` is a **content-fit advisory**, not a keep-synthetic decision:
  it is a real tuned-glass recording, not a struck glass bell. It must remain
  flagged in the pack description.
- No synthetic stand-in is presented as a real recording.

### 12.10 Repository policy, metadata and integration blockers — keys/mallets

**Good news:** `src/library/types.ts`, `src/library/manifest.ts` and
`scripts/audit-licenses.mjs` now recognise `CC-BY-3.0`, `CC-BY-4.0` and
`mixed` (changed at 19:27Z). The audit script no longer rejects CC-BY solely
because of the licence token.

**Still blocking:**

1. **`src/library/packs/LICENSES.md` line 132 still says** “Only `original`,
   `CC0-1.0`, or `public-domain` audio may be committed to a built-in pack.”
   This conflicts with the plan and with the two CC-BY files. Update the rules
   to allow CC-BY 3.0/4.0 and `mixed`, with mandatory attribution.
2. **`NOTICE.md` lines 9–12 still say** the 120 Core WAVs are procedurally
   synthesized and “No third-party recordings … are bundled.” After integrating
   drums + keys, this is false. Add the CC0 and CC-BY credits, including the
   exact §12.6 lines.
3. **`src/library/packs/core/manifest.ts` still hardcodes** `license:
   "original"`, `author: CORE_AUTHOR`, `source: CORE_SOURCE` for every asset
   (lines 147–149) and `license: "original"` for the pack (line 201). The 18
   keys assets need per-asset `license`, `author`, `source`, `sourceUrl`,
   `attribution` and `licenseUrl`; the pack should use `mixed` (or another
   accurate value), not `original`.
4. **`generated.ts` still says** “All audio is original, procedurally
   synthesized” and carries old `durationSec`, `sampleRate` 44,100,
   `sizeBytes` and `waveformPeaks`. Regenerate it after byte replacement; the
   new files are 48 kHz and have different durations (e.g. `upright-c2` 2.0 s
   vs old 1.3 s, `rhodes-c3` 2.5 s vs 1.8 s, `celesta-a4` 3.0 s vs 1.4 s).
5. **`scripts/audit-licenses.mjs` accepts CC-BY but does not enforce**
   `attribution`/`licenseUrl` on CC-BY assets. Add that enforcement so a
   missing credit fails the audit.
6. **`audit:licenses` undeclared audio:** at the 19:38Z recheck the audit fails
   with **70 undeclared files** — 15 drums + 18 keys-mallets + 17 loops-fx +
   20 strings-brass-vocals. Fix by skipping `samples/` or declaring the intake
   files in `docs/audio-manifest.json`. The keys-specific count is 18.
7. **CC-BY credits must appear in the app's about/credits surface**, not only in
   the repository. The README explicitly requires this; verify the UI before
   release.
8. **Celeste conflict:** resolve or document the SSO folder-level CC0 exception
   (§12.5.1).
9. **Wurlitzer evidence gap:** add the Greg Sullivan README snapshot
   (§12.5.2).
10. **Tuning metadata:** correct `upright-c2`, `muted-pluck-e2` and the minor
    values in §12.8.2 before using `residualCents` as a tune offset.
11. **Lossy previews:** upgrade the six Freesound previews to lossless originals
    when possible; keep them flagged until then.
12. **Glass-bell content fit:** keep the tuned-glass disclosure; consider a true
    struck-glass-bell source later.

### 12.11 Keys/mallets bottom line

**18 accepted, 0 rejected, 0 pending candidate files.** Sixteen are CC0 and two
are CC-BY. All 18 source files and all 18 outputs were independently
hash-verified; all technical gates pass. The material conditions are the
Celeste SSO licence conflict, the two CC-BY attribution/documentation
requirements, the Wurlitzer evidence gap, the two significant tuning-metadata
corrections, the six lossy previews, and the glass-bell content-fit advisory.
None of these is a reason to reject the audio; they are conditions for a clean
integration.

---

## 13. Interim pending workstreams (19:38Z) — superseded by §18

The tracker lists four workstreams. Status at the 19:38Z recheck (keys-mallets
manifest cut-off 19:34Z):

| Workstream | Current contents | Status | Evidence still needed |
|---|---|---|---|
| `drums` | 15 WAVs, manifest, README, licence evidence | **Audited — 15 ACCEPT, 21 KEEP, 0 reject** | Freeze final manifest hash before integration |
| `keys-mallets` | 18 WAVs, manifest, README, licence evidence | **Audited — 18 ACCEPT, 0 reject, 0 pending candidate files; conditions in §12** | Resolve Celeste/Wurlitzer/CC-BY/tuning items |
| `loops-fx` | **17 WAVs + `licenses/` legal texts and evidence**; no `manifest.json`, no `README.md` | **PENDING** | `manifest.json` mapping each WAV to source URL, author, licence name+URL, attribution, SHA-256, ffprobe data, intended asset id, BPM/key/root where applicable; `README.md`; confirmation that each loop is performed/real, not a synthetic stand-in. The evidence files are present but cannot be tied to individual WAVs without the manifest. |
| `strings-brass-vocals` | **20 WAVs + `manifest.json`, `README.md`, `licenses/` evidence** (36 files total) | **PENDING independent audit** | Apply the same gates as the drums/keys audits. This workstream landed after the keys cut-off and was not audited in this follow-up. Needs vocal performer consent and CC0/CC-BY terms; section/articulation details |

The partial `loops-fx` audio and the newly landed `strings-brass-vocals`
manifest are **not audited here** and must not be integrated until reviewed.
They account for 37 of the 70 undeclared-audio errors at the 19:38Z recheck.
At that recheck, `strings-brass-vocals/manifest.json` had SHA-256
`6aed5e9979d3fac6c77302d58820537d75d57d4fedb011b7480b59474149161b`; it is
recorded here only as a hand-off fingerprint, not as an audited snapshot.
When the manifests are complete, apply the same gates as the drums and keys
audits.

---

## 14. Interim combined bottom line (19:38Z) — superseded by §18

| Workstream | ACCEPT | REJECT | PENDING candidates | KEEP_SYNTHETIC | Notes |
|---|---:|---:|---:|---:|---|
| Drums | 15 | 0 | 0 | 21 | 3 `perc` provenance advisories |
| Keys/mallets | 18 | 0 | 0 | 0 | 2 CC-BY conditional; 1 CC0 licence-evidence conflict conditional; 6 lossy; 2 significant tuning corrections; 1 content-fit; 1 evidence gap |
| **Total** | **33** | **0** | **0** | **21** | 54 manifest entries audited |
| Pending workstreams | — | — | **2** | — | `loops-fx`, `strings-brass-vocals` |

**Licence conflicts / conditions**

1. **Celeste (CC0 claim vs SSO top-level Sampling Plus 1.0).** Accepted
   conditionally; resolve as in §12.5.1 or downgrade to PENDING.
2. **CC-BY 3.0/4.0 documentation and metadata.** The licences themselves permit
   commercial use and raw-file redistribution, but `LICENSES.md`, `NOTICE.md`,
   `src/library/packs/core/manifest.ts`, `generated.ts`, the app credits and the
   audit's attribution enforcement are not updated. The exact required lines are
   in §12.6. This is a **mandatory condition**, not an optional credit.
3. **Wurlitzer evidence bundle.** Add the Greg Sullivan README snapshot
   (§12.5.2).
4. **Tuning metadata.** Correct the two significant values and the minor ones
   in §12.8.2 before using `residualCents` as a tune offset.
5. **Lossy previews.** Six accepted files are upsampled from lossy Freesound
   MP3s; upgrade later. The 32 kHz organ preview is the weakest.
6. **Glass-bell content fit.** Tuned water glass, not a struck bell; keep the
   disclosure.

**Next integration blockers (combined, ordered)**

1. Freeze the keys-mallets manifest and record its final hash; add the Greg
   Sullivan README snapshot and resolve the Celeste folder-level CC0 exception.
2. Update `src/library/packs/LICENSES.md` rules to allow CC-BY 3.0/4.0 and
   `mixed` with mandatory attribution, and update `NOTICE.md` with the CC0 and
   exact CC-BY lines from §12.6.
3. Update `src/library/packs/core/manifest.ts` with per-asset licence, author,
   source, source URL, attribution and licence URL; set the pack-level licence
   to `mixed` (or an accurate equivalent). Add CC-BY attribution/licenseUrl
   enforcement to `scripts/audit-licenses.mjs`.
4. Regenerate `generated.ts` (durations, sample rates, sizes, peaks, header
   comment) after replacing bytes; keep all 33 asset ids and file paths stable.
5. Fix the 70 undeclared-audio errors (15 drums + 18 keys + 17 loops +
   20 strings at the 19:38Z recheck) by skipping the intake tree or declaring
   the files in `docs/audio-manifest.json`.
6. Correct the tuning metadata (`upright-c2`, `muted-pluck-e2`, minor values)
   before integration.
7. Show the CC-BY credits in the app's about/credits surface, not just the repo.
8. Upgrade the six lossy previews when lossless Freesound originals are
   available; keep the quality flags until then.
9. Audit `loops-fx` when its manifest lands and independently audit the
   already-landed `strings-brass-vocals` manifest; do not integrate either
   workstream's audio before that.
10. Re-run `npm run typecheck`, the library/waveform/duration tests,
    `npm run audit:licenses -- --strict`, and a session-load smoke test.

**Overall:** **33 accepted, 0 rejected, 0 pending candidate files, 21
keep-synthetic, 2 pending workstreams.** No candidate was accepted solely on a
gatherer's claim: all 33 source files were independently retrieved and
hash-matched, all 33 outputs were independently hashed/probed/peak-checked, and
the keys/mallets root notes and transpositions were independently measured.
The remaining work is licence-register/NOTICE/metadata integration, the Celeste
and Wurlitzer evidence conditions, tuning-metadata corrections, lossy upgrades,
and the two unaudited workstreams.

---

## 15. Strings, brass and vocals — audit

### 15.1 Snapshot and scope

`strings-brass-vocals` delivered **20 WAVs**: **17 core targets** plus **3
optional string-ensemble one-shots**. The 18th core target,
`core.instruments.pizzicato-g2`, is **coordinated external** and is covered by the
keys/mallets workstream; it is not duplicated here and is not double-counted.

Snapshot audited:

| Artefact | SHA-256 |
|---|---|
| `samples/incoming/strings-brass-vocals/manifest.json` | `6f0f83e9058ebf438985a78720437938c5182b59688b3eb367421f9ad1a5842a` |
| `samples/incoming/strings-brass-vocals/README.md` | `612dd7a950c2a0c6882730c1d23d70df22ad76f5dc009ae3610b941479f9ae37` |
| All 20 delivered WAVs (aggregate) | `e555a745ee4ebf26fa1b3d52f9705548496bd72cb283d56fc9a92c28590af01a` |

The `pizzicato-g2` coordination hash in the strings manifest is
`21ec952c17a762249a16ac6c7c970d1f6c680432ce7430219d69250366a44a00`, which
matches both the keys/mallets manifest and the actual
`keys-mallets/audio/pluck/pizzicato-g2.wav` file. The strings workstream did
not duplicate the asset id.

**Independent gates run:** 20/20 output SHA-256 and file size; 20/20
`ffprobe` (`pcm_s24le`, 48 kHz, mono, 24-bit, durations match); 20/20
`volumedetect`/`astats` (peak **-1.0 dBFS**, RMS **-10.6 to -19.3 dBFS**, no
clipping, no NaN/Inf); 25 source entries re-downloaded or archive-extracted;
24/25 source SHA-256 match; 17/17 core asset ids and 3/3 optional ids checked in
`generated.ts`; pitch/transposition re-measured; `pizzicato-g2` coordination
re-verified.

### 15.2 Verdict

| Outcome | Count |
|---|---:|
| **ACCEPT** | **20** |
| **REJECT** | **0** |
| **PENDING candidate files** | **0** |
| Core targets delivered | **17 of 17 remaining** (18th is external `pizzicato-g2`) |
| Optional extras | **3** |
| `KEEP_SYNTHETIC` / `BLOCKED` | **0 / 0** |

All 20 files are accepted. Three carry mandatory pre-integration corrections or
advisories: `hey-c3` has a **wrong source hash/duration in the manifest**;
`yeah-c3` is a **glide/shout**, not a stable C3; `brass-stab-c3` is a **layered
composite** of three real VSCO samples, not a single recorded three-player
section. None is a licence failure or a reason to reject the audio.

### 15.3 Per-file result

`†` source-metadata correction required. `‡` pitch-label advisory.
`§` construction/description advisory. `¶` CC-BY attribution required.
`OPT` optional/non-core.

| # | Asset id | Licence | Root / key | Dur (s) | Verdict |
|---:|---|---|---|---:|---|
| 1 | `core.instruments.choir-pad-f3` | CC0-1.0 | F3 | 3.800 | **ACCEPT** |
| 2 | `core.instruments.string-pad-a3` | CC0-1.0 | A3 | 3.800 | **ACCEPT** |
| 3 | `core.instruments.brass-stab-c3` | CC0-1.0 | C3 | 1.300 | **ACCEPT** § |
| 4 | `core.instruments.trumpet-g3` | CC0-1.0 | G3 | 1.800 | **ACCEPT** |
| 5 | `core.instruments.horn-swell-f2` | CC0-1.0 | F2 | 2.700 | **ACCEPT** |
| 6 | `core.vocals.ooh-c3` | CC0-1.0 | C3 | 1.650 | **ACCEPT** |
| 7 | `core.vocals.aah-c3` | CC0-1.0 | C3 | 1.650 | **ACCEPT** |
| 8 | `core.vocals.eh-c3` | CC0-1.0 | C3 | 1.250 | **ACCEPT** |
| 9 | `core.vocals.mm-c3` | CC0-1.0 | C3 | 1.450 | **ACCEPT** |
| 10 | `core.vocals.hey-c3` | CC0-1.0 | C3 register | 0.726 | **ACCEPT** † |
| 11 | `core.vocals.yeah-c3` | CC0-1.0 | C3 register (glide to C#3) | 0.540 | **ACCEPT** ‡ |
| 12 | `core.vocals.oh-c3` | CC0-1.0 | C3 | 1.550 | **ACCEPT** |
| 13 | `core.vocals.ooh-stack-c3` | CC0-1.0 | C3 + G3 fifth | 2.050 | **ACCEPT** |
| 14 | `core.vocals.aah-stack-c3` | CC0-1.0 | C3 + G3 fifth | 2.050 | **ACCEPT** |
| 15 | `core.vocals.breathy-ah-c4` | **CC-BY-4.0** | C4 | 1.650 | **ACCEPT** ¶ |
| 16 | `core.vocals.riff-fmin` | CC0-1.0 | F minor | 1.700 | **ACCEPT** |
| 17 | `core.vocals.riff-amin` | CC0-1.0 | A minor (+4 st) | 1.700 | **ACCEPT** |
| 18 | `optional.strings.violin-ensemble-c4` | CC0-1.0 | C4 | 3.000 | **ACCEPT** OPT |
| 19 | `optional.strings.viola-ensemble-a3` | CC0-1.0 | A3 | 3.000 | **ACCEPT** OPT |
| 20 | `optional.strings.cello-ensemble-a2` | CC0-1.0 | A2 | 3.000 | **ACCEPT** OPT |

All 17 core asset ids exist in `generated.ts`; the 3 optional ids do **not**
exist there, which is correct for non-target extras. The optional files are
clearly marked `optional: true`, listed under “Optional extras (not core target
ids)” in the README, and are excluded from `coreTargetsDelivered: 17`.

### 15.4 Source and licence verification

| Source | Used for | Licence | Evidence checked | Commercial | Raw redistribution | Attribution |
|---|---|---|---:|---:|---|---|
| VSCO 2 Community Edition | strings, brass, optional strings | CC0-1.0 | `vsco-LICENSE-CC0.txt` and `vsco-README.md` match live raw files | Yes | Yes | Not required |
| GameSoundCon 2024 Walla — Shane Vincent | choir pad, crowd vowels/stacks | CC0-1.0 | saved author page + Freesound pack snapshot; live pages match; ZIP `_LICENSE.txt` is CC0 | Yes | Yes | Not required |
| Producer Space — Dance Vocal Shouts / Soulful House Vocals | hey, yeah, riffs | CC0-1.0 | saved Producer Space license page and archive.org metadata; live license page matches CC0 | Yes | Yes | Not required |
| VocalSet v1.1 | breathy-ah-c4 | **CC-BY-4.0** | saved Zenodo record (`license.id = cc-by-4.0`), full CC BY 4.0 legal code, `ATTRIBUTION.md`; live Zenodo API confirms CC BY 4.0 v1.1 | Yes | Yes | **Required** — exact line §15.5 |

No CC-NC, CC-ND, CC-SA-only, music-only EULA, Spotify/demo capture or
commercial sample-pack restriction was found. The VocalSet CC-BY licence
permits commercial use and raw-file redistribution; attribution, a licence
link, and an indication of changes are mandatory.

**Source-hash exception — `core.vocals.hey-c3`:** the manifest records source
`DVS - Hey 3.wav` with `sourceSha256`
`6479cdec7ef8e59ba0bb3db017154b59ad3cc587a65ddb233a11bc357e4a22c2` and
duration **1.935 s**. The current archive.org file is **192,354 bytes**,
**0.725510 s**, and SHA-256
`c6f3cbf3a7ebbf93116794c2f5d89d6c101372a57dd82e37bb0af327136264d1`. Its
MD5 `54c334995b3f898af9e59e9c98004e14` and SHA-1
`999e9fe073bb10caec38d6d532864ff345405537` exactly match the archive.org
metadata snapshot. The delivered `hey-c3` duration is **0.725521 s**, i.e. the
current source, and its pitch/derivation matches. The source is CC0 and the
output is real; the **manifest source hash/duration is wrong** and must be
corrected to the current archive.org values before integration.

**Evidence-completeness note:** the GameSoundCon ZIP’s own `_LICENSE.txt` and
`_README.txt` are not saved in `licenses/`; the saved author-page and Freesound
pack snapshots already establish CC0, but adding the ZIP license/readme
snapshots would close the field-recording evidence chain.

### 15.5 Required CC-BY attribution — VocalSet

This exact block is required in `NOTICE.md`, `src/library/packs/LICENSES.md`,
the app credits surface and the asset metadata:

```markdown
### CC BY 4.0 — VocalSet (core.vocals.breathy-ah-c4)

"VocalSet: A Singing Voice Dataset" by Julia Wilkins, Prem Seetharaman,
Alison Wahl, and Bryan Pardo (ISMIR 2018), DOI 10.5281/zenodo.1203819,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://zenodo.org/records/1203819.
Changes: the recording FULL/female1/long_tones/pp/f1_long_pp_a.wav was edited
for DAWgify — one continuous take was selected, resampled to 48 kHz mono,
pitch-tuned to C4, given a +2 dB high shelf at 6 kHz, trimmed, faded and
peak-normalised. No endorsement by the authors is implied.
```

The manifest `attributionText` is shorter but does include the authors, title,
DOI, licence and modification summary; the block above is the exact text that
should ship in the credits.

### 15.6 Pitch, transposition and processing findings

- **Octave-down strings/brass:** VSCO’s labels are one octave below scientific
  pitch; the files were shifted −1200 cents to the target. Independent f0 checks:
  string pad A3 ≈ 219.9, trumpet G3 ≈ 196.3, horn F2 ≈ 87.6, optional violin C4
  ≈ 261.6, viola A3 ≈ 220.0, cello A2 ≈ 110.2 — all at target.
- **Brass stab:** composite of tenor trombone + F horn at C3 and trumpet at C4;
  output f0 ≈ 130.8–131.2 (C3). The processing chain explicitly says **three
  real brass layers** and lists the three source files. The README’s phrase
  “Real 3-player section” should be read as a three-layer section *voicing*, not
  a single simultaneous three-player recording. Keep the description precise.
- **Crowd vowels/stacks:** ooh/aah/eh/mm/oh are C3 within a few cents; the
  stacks combine a C3 take with a G3 open-fifth transposition of a second real
  take. The fifth is a transposition of a real recording, not a separately sung
  harmony; this is documented.
- **`hey-c3`:** a real shout with a downward glide; independent frame-wise
  median ≈ C3 (≈128.8 Hz), range ≈ A2–D#3. C3-register label is acceptable.
- **`yeah-c3`:** a real shout with a glide; independent frame-wise median ≈
  B2/C3 (≈125.9 Hz), manifest `measured.root` = C#3, range ≈ A2–C#3. It is
  **not a stable C3**, and the label should be treated as a register, not exact
  pitch. Keep the manifest/README caveat; do not present it as a tuned C3.
- **`breathy-ah-c4`:** soft VocalSet “a”; spectral peak ≈ 261.75 Hz in a stable
  later window, target C4 261.63. Good.
- **Riffs:** `riff-fmin` is the real F-minor scat phrase; `riff-amin` is the same
  performance shifted +400 cents. Frame-wise median ratio ≈ 1.263 (+4.0 st),
  confirming the documented +4-semitone shift. No single root pitch is claimed.

### 15.7 Integration issues — strings/brass/vocals

1. **Path mapping:** manifest `file` values are `audio/core.instruments.*.wav`
   and `audio/core.vocals.*.wav`, while `generated.ts` uses
   `pad/…`, `brass/…`, `vocals/…`. Integration must map by **asset id**, not by
   copying the manifest filename. This is a real integration trap.
2. **`hey-c3` source metadata:** correct `sourceSha256` to
   `c6f3cbf3…` and duration to `0.725510` (or re-point to the exact 1.935 s
   source if that was intended). Do not ship the current provenance record.
3. **CC-BY VocalSet:** add the exact §15.5 block to NOTICE/LICENSES/app credits
   and populate `attribution`/`licenseUrl` on the asset.
4. **GameSoundCon evidence:** optionally add the ZIP `_LICENSE.txt` /
   `_README.txt` snapshots.
5. **`yeah-c3`:** keep the “register/glide” wording; do not claim a stable C3.
6. **`brass-stab-c3`:** describe it as a layered real-section voicing, not a
   single recorded three-player take.
7. **Optional strings:** decide whether to add them to the core pack. They have
   no `generated.ts` ids and are correctly marked non-target; do not integrate
   them into the core pack without a separate optional-asset decision.

### 15.8 Strings/brass/vocals verdict

**20 accepted, 0 rejected, 0 pending candidate files.** The 17 remaining core
targets are covered, `pizzicato-g2` is correctly coordinated from keys/mallets
and not double-counted, and the 3 optional string one-shots are clearly
optional/non-target. Conditions: `hey-c3` source metadata correction, VocalSet
CC-BY credit, path mapping, and the `yeah`/brass description advisories.

---

## 16. Loops and organic FX — audit

### 16.1 Snapshot and scope

`loops-fx` delivered **17 ready files**: **9 loops + 8 FX**. The manifest also
records **12 `KEEP_SYNTHETIC`** assets and **1 `BLOCKED`** asset
(`core.fx.shutter-click`).

Snapshot audited:

| Artefact | SHA-256 |
|---|---|
| `samples/incoming/loops-fx/manifest.json` | `48f2e1651fd35bf8c83c2e5f70fecc15e5e4dc1c4268a48b356cbcce31497526` |
| `samples/incoming/loops-fx/README.md` | `6a3ea9bb4283e34a3b8095d29c55596a9f5699031c5ff818000f55bd0b23811a` |
| All 17 delivered WAVs (aggregate) | `2e26115017fae9a9fd0359e781363960bd71e8d20153d4107779784bb285de23` |

**Independent gates run:** 17/17 output SHA-256 and size; 17/17 `ffprobe`
(`pcm_s24le`, 48 kHz, 24-bit; stereo except mono vinyl-crackle/vinyl-pop);
17/17 peak/RMS/clipping/non-silence; 9/9 loop seam and sample-count checks;
source licences and evidence re-checked; BPM/key re-measured; 17 ready + 12
keep + 1 blocked ids checked in `generated.ts`; component hashes spot-checked
across Virtuosity, VSCO, jRhodes, Greg Sullivan and Producer Space; all matched.

### 16.2 Verdict

| Outcome | Count |
|---|---:|
| **ACCEPT** | **17** |
| **REJECT** | **0** |
| **PENDING candidate files** | **0** |
| `KEEP_SYNTHETIC` | **12** |
| `BLOCKED` | **1** (`core.fx.shutter-click`) |
| Optional/non-target ready files | **0** |

All 17 ready files are core target ids; none is an optional/non-target extra.
The 17 break down as 9 core loops and 8 core FX. The 12 synthetic and 1 blocked
assets are core targets retained/blocked, not accepted real replacements.

### 16.3 Output verification

- 17/17 hashes and byte sizes match the manifest.
- 17/17 are `pcm_s24le`, 48 kHz, 24-bit. Channel counts match: stereo for all
  except `vinyl-crackle` and `vinyl-pop`, which are mono because the source is
  mono.
- Durations match the manifest, including the sample-exact loop lengths.
- Peaks range **-1.00 to -13.69 dBFS**; RMS **-18.8 to -34.3 dBFS**; no clipping,
  no silence, no NaN/Inf.
- All 9 loops pass the seam test: `|x[0] − x[end-1]|` is below the 99.9th
  percentile of sample-to-sample deltas; no loop-point clicks.
- The 8 FX are all non-silent, correctly trimmed, and peak-safe.

### 16.4 Licence verification — 10 sources

| Source | Used for | Licence | Evidence checked | Commercial | Raw redistribution | Attribution |
|---|---|---|---:|---:|---|---|
| Virtuosity Drums | 4 drum loops | CC0-1.0 | saved LICENSE/README match live; source components spot-checked | Yes | Yes | Not required |
| VSCO 2 CE | pad, harp melody, impact, metal hit | CC0-1.0 | saved LICENSE/README match live; components spot-checked | Yes | Yes | Not required |
| jRhodes3c | Rhodes chord loop | **CC-BY-4.0** | saved LICENSE/README match live; explicit sample-distribution grant | Yes | Yes | **Required** — §16.5 |
| Greg Sullivan E-Pianos | Wurlitzer chord loop | **CC-BY-3.0** | saved LICENSE/README match live; README grants CC BY 3.0 | Yes | Yes | **Required** — §16.5 |
| Producer Space | vocal chop loop | CC0-1.0 | saved license page + archive metadata; live page matches; three components hash-match | Yes | Yes | Not required |
| qubodup — bamboo swishes | whoosh attack | CC0-1.0 | saved OGA page; live page shows CC0 | Yes | Yes | Not required |
| qubodup — 20 dry-leaf rustles | whoosh body | CC0-1.0 | **OGA page snapshot missing**; live page confirms CC0 | Yes | Yes | Not required |
| Thimras — park ambiences | air sweep | CC0-1.0 | saved OGA page; live page shows CC0 | Yes | Yes | Not required |
| TheSurfboardingGiraffe — Freesound 719879 | vinyl crackle/pop | CC0-1.0 | saved Freesound page + archive FLAC metadata; live page shows CC0; lossless mirror | Yes | Yes | Not required |
| el_mar — TU Delft room | dark drone / room texture | **CC-BY-3.0** | saved Commons file-info JSON; live Commons API confirms CC BY 3.0, author el_mar | Yes | Yes | **Required** — §16.5 |

No NC/ND/SA-only, music-only EULA, Spotify/demo capture or commercial
sample-pack restriction was found. The three CC-BY sources permit commercial use
and raw-file redistribution with attribution.

**Evidence / field-recording gaps:**

- `qubodup — 20 rustles`: the source evidence array contains only
  `licenses/CC0-1.0.txt`; the OpenGameArt page snapshot
  (`oga-20-rustles-dry-leaves.html`) is missing. The live page confirms CC0, so
  this is a fixable evidence gap, not a licence failure. Add the snapshot.
- `el_mar`: the source is the original **OGG Vorbis** upload, not a lossless
  master. It is a real field recording and licence-clear, but the delivered room
  drone is upsampled from a lossy source. Flag as a quality limitation.
- `freesound-719879` is not a lossy preview: the workstream used the Internet
  Archive FLAC mirror. Good.

### 16.5 Required CC-BY attribution — loops/FX

These exact blocks are required in `NOTICE.md`,
`src/library/packs/LICENSES.md`, the app credits surface and the asset
metadata:

```markdown
### CC BY 4.0 — jRhodes3c (core.loops.chord-loop-rhodes-fmin-90)

"jRhodes3c — 1977 Rhodes Mark I Stage 73" samples by Jeffrey Learman,
licensed under Creative Commons Attribution 4.0 International (CC BY 4.0),
https://creativecommons.org/licenses/by/4.0/.
Source: https://github.com/sfzinstruments/jlearman.jRhodes3c.
Changes: individual Rhodes notes were selected, transposed by up to +3
semitones, layered into the Fm9/Dbmaj9 chord loop at 90 BPM, filtered,
gain-staged and rendered to 48 kHz stereo.
No endorsement by Jeffrey Learman or jRhodes3c is implied.
```

```markdown
### CC BY 3.0 — Greg Sullivan's E-Pianos (core.loops.chord-loop-wurli-dmin-84)

"Greg Sullivan's E-Pianos — Wurlitzer EP200" samples by Greg Sullivan,
SFZ mapping by kinwie, licensed under Creative Commons Attribution 3.0
Unported (CC BY 3.0), https://creativecommons.org/licenses/by/3.0/.
Source: https://github.com/sfzinstruments/GregSullivan.E-Pianos.
Changes: individual Wurlitzer notes were selected, transposed by up to one
octave + 2 semitones, layered into the Dm9/Gm9 chord loop at 84 BPM, filtered,
gain-staged and rendered to 48 kHz stereo.
No endorsement by Greg Sullivan or kinwie is implied.
```

```markdown
### CC BY 3.0 — el_mar, TU Delft Library room ambience (core.fx.dark-drone)

"20121112 TU Delft Library, quiet study room - general ambience" by el_mar,
licensed under Creative Commons Attribution 3.0 Unported (CC BY 3.0),
https://creativecommons.org/licenses/by/3.0/.
Source: https://commons.wikimedia.org/wiki/File:20121112_TU_Delft_Library,_quiet_study_room_-_general_ambience_-_SoundCloud_-_el_mar.ogg.
Changes: a 2.8 s section was low-pass filtered, soft-limited, given a slow
swell and rendered as a stereo room-texture drone. No endorsement by el_mar is
implied.
```

The current manifest `attribution` strings and README block do not include the
licence URLs or modification statements in full; replace them with the blocks
above before integration.

### 16.6 Tempo verification

| Loop | Stated BPM | Independent onset-autocorrelation | Result |
|---|---:|---|---|
| `drum-loop-boombap-90` | 90 | strongest peak 90.00 BPM | Confirmed |
| `drum-loop-trap-140` | 140 | 140.62 BPM present; strongest peak 187.5 is a double-time subdivision | Confirmed at stated tempo |
| `drum-loop-house-124` | 124 | 123.63 BPM present; strongest peak 62.15 is half-time | Confirmed at stated tempo |
| `drum-loop-lofi-84` | 84 | strongest peak 83.96 BPM | Confirmed |
| `melody-loop-pluck-amin-92` | 92 | 92.21 BPM peak present | Confirmed |
| `vocal-chop-loop-95` | 95 | 95.34 BPM peak present | Confirmed |
| `chord-loop-rhodes-fmin-90` | 90 | onset envelope weak; no clear 90 BPM peak | Duration/bar length exact; tempo not independently confirmed |
| `chord-loop-wurli-dmin-84` | 84 | onset envelope weak; no clear 84 BPM peak | Duration/bar length exact; tempo not independently confirmed |
| `pad-loop-dusk-80` | 80 | sustained material; no strong onset periodicity | Duration/bar length exact; tempo not independently confirmed |

No loop was found to be at a different tempo. The chord/pad loops are sustained
or softly re-attacked, so onset autocorrelation is weak; their 2-bar durations
are sample-exact. Treat the tempo as **supported by duration/manifest, not
independently audible** for those three. Recommend a musical/manual check before
release.

### 16.7 Key verification

| Loop | Stated key | Independent chroma / low-root evidence | Result |
|---|---|---|---|
| `chord-loop-rhodes-fmin-90` | F minor | top F, G#, C#, D#, C; low root F | Confirmed |
| `chord-loop-wurli-dmin-84` | D minor | D/G/A prominent; low roots G/A/D; consistent with Dm9→Gm9 | Consistent |
| `melody-loop-pluck-amin-92` | A minor | E, A, C, G prominent; low root A | Confirmed |
| `pad-loop-dusk-80` | A minor | A, G, B, E, C; low root A | Confirmed |
| `vocal-chop-loop-95` | C minor | source pack is titled C minor and the three component hashes match; simple chroma is formant-noisy and does not clearly show C | **Not independently confirmed** — manual check advised |

The vocal chop is built from the Producer Space “C minor” pack and the three
source components hash-match the manifest; the chroma result is not strong
enough to call a mismatch. Do not reject it on chroma alone, but verify the key
musically before release. If it is wrong, the likely cause is per-slice f0
detection/resampling, not the licence.

### 16.8 Coverage, KEEP_SYNTHETIC and BLOCKED decisions

- **17 ready** = 9 loops + 8 FX; all 17 are core target ids; no optional
  candidates.
- **12 `KEEP_SYNTHETIC`:**
  - 3 loops: `chord-loop-juno-cmaj-100` (Juno pad), `bass-loop-sub-fmin-90`
    (sub bass), `bass-loop-acid-gmin-124` (303 acid) — explicitly synthetic by
    the plan.
  - 8 FX: `riser-noise`, `riser-tonal`, `downlifter`, `sub-drop`, `tape-stop`,
    `glitch-stutter`, `laser-zap`, `sparkle` — explicitly synthetic/electronic
    effects by the plan.
  - 1 FX: `heartbeat` — **policy exception.** The plan does not explicitly list
    heartbeat as “synthetic by definition”; the workstream kept it synthetic
    because no cleared body-sound recording was sourced. This is not a licence
    failure, but it needs product sign-off or a real recording. Flag as
    **KEEP_SYNTHETIC (policy exception)**.
- **1 `BLOCKED`:** `core.fx.shutter-click` — no lossless, verifiable CC0/PD
  shutter recording was found. This is an honest block; do not substitute a
  synthetic or unverifiable shutter.
- All 30 ids (17 ready + 12 keep + 1 blocked) exist in `generated.ts`.
- **Path mapping:** 16 of 17 ready basenames map directly to the generated
  file path; `room-texture-drone.wav` maps to `core.fx.dark-drone` →
  `fx/dark-drone.wav`. The README documents the rename. Integration must use
  the asset-id mapping, not copy blindly.
- **Content-fit advisories:** `room-texture-drone` is a ventilation room tone,
  not a musical drone; the asset is the “dark drone” replacement and must be
  described as a room texture. `air-sweep` is a filtered park wind gust;
  `whoosh` is a rustle/bamboo composite; `impact-boom` is bass drum + anvil;
  `metal-hit` is an anvil. These are real recordings and acceptable, but the
  descriptions should stay accurate.

### 16.9 Loops/FX verdict

**17 accepted, 0 rejected, 0 pending candidate files; 12 `KEEP_SYNTHETIC`; 1
BLOCKED.** Conditions: exact CC-BY blocks in §16.5, OGA rustle evidence
snapshot, `heartbeat` policy sign-off or real replacement, vocal-chop key check,
chord/pad tempo manual check, and the `dark-drone` path mapping. The blocked
`shutter-click` remains the only core asset without a real replacement.

---

## 17. Keys/mallets refinement — re-audit

### 17.1 Snapshot and fingerprint discrepancy

The current refreshed manifest is:

- `samples/incoming/keys-mallets/manifest.json` SHA-256
  **`dbd3549d860188fe401917d85767e73cff9749ccbb31e9f7c55e55c860de2802`**
- `samples/incoming/keys-mallets/README.md` SHA-256
  `77901a845dcffcdcdfbe95b5bda73b2724e514e603bd162090ea26aa3e0b2a99`
- 18 WAVs aggregate
  `77114338affef5d623775e557a0fb2a14cf02fdc77cd8e69e14cae1d27961f17`

> The hand-off quoted `e45d7a0d6559…`. The current file is **not** that hash;
> it is `dbd3549d…`. This audit covers the current file. If `e45d7a0d6559…`
> is the intended final snapshot, re-run the hash/tuning checks after the file
> is frozen.

### 17.2 Independent gates

- **18/18 output SHA-256 and byte sizes match** the current manifest.
- **18/18 `ffprobe`:** `pcm_s24le`, 48 kHz, mono, 24-bit; durations match.
- **18/18 peak -1.0 dBFS**, RMS matches the manifest, no clipping, no NaN/Inf.
  The new mallet/muted/celesta outputs specifically show peaks -1.000 dB and no
  clipped samples.
- **18/18 source SHA-256 match** the current manifest. The two new sources were
  independently fetched:
  - celesta `https://cdn.freesound.org/previews/420/420489_7287741-hq.mp3` →
    SHA-256 `2c2dd074…`, 48 kHz stereo MP3, 2.1167 s.
  - muted `https://cdn.freesound.org/previews/12/12037_6479-hq.mp3` → SHA-256
    `a74cf420…`, 44.1 kHz mono MP3, 1.6128 s.
- **Asset ids:** all 18 exist in `generated.ts`; all 18 output paths map to the
  existing core paths.
- **Root/tuning:** all 18 residuals are within ±9 cents (max 8.66). New
  measurements: celesta 439.8–440.0 Hz, mallet 349.0–349.2 Hz, muted
  82.4–82.7 Hz, Wurlitzer 165.2 Hz. None is clipped.
- **No pending/reject items.** The manifest’s `audit.status` says 18 accepted;
  the independent gates agree.

### 17.3 Changed items

| Asset | Change | New output SHA-256 | Verification |
|---|---|---|---|
| `core.instruments.celesta-a4` | Replaced SSO Celeste with Freesound 420489 “Medium A” by Macsat-Rd, individual page CC0; lossy HQ preview | `492b0e8e61e20f464acd2e2a2d56efe067cb09dfafce1c28a16fdce46600c13e` | Live/saved page title and CC0 match; source hash `2c2dd0…` matches; output ≈440.0 Hz; 2.1167 s; peak -1.0; no SSO/Sampling Plus dependency |
| `core.instruments.wurlitzer-e3` | Greg Sullivan README snapshot now present and referenced | `9279c58dbebb9b29db718e34e814dc8f4dfa440e0a39c76d38de1a9688df3ff0` | `GregSullivan-E-Pianos-README.md` hash `9f9a7d…` matches live; text grants CC BY 3.0 and requests attribution; output ≈165.2 Hz |
| `core.instruments.mallet-f4` | Pitch-corrected from -2.00 st to -2.13 st | `ac52d9e0621a67f9e9774f8589e91f59d982a9c26448b87ec876e8a9c2b08979` | Source hash `7fd42d…` unchanged; output ≈349.0–349.2 Hz; peak -1.0; no clipping |
| `core.instruments.muted-pluck-e2` | Replaced with Freesound 12037 SpeedY palm-mute, lossy preview, tuned to E2 | `5fc27ba6f7754d554b47c76586af7065929f9b50499fed9b0b3ae85d424084cb` | Source hash `a74cf4…` matches; live/saved page CC0; output ≈82.4–82.7 Hz; peak -1.0; no clipping |

### 17.4 CC-BY attribution — keys refinement

The exact required lines remain the ones in **§12.6**:

- jRhodes3d — Rhodes, CC BY 4.0, with licence URL and modification notice.
- Greg Sullivan’s E-Pianos — Wurlitzer, CC BY 3.0, with licence URL and
  modification notice.

The current per-asset `attributionText` still omits the licence URL and an
explicit modification statement; the README block has the URLs but not the
modifications. Use the §12.6 blocks, not the short manifest strings.

### 17.5 Lossy assets

The refined manifest now flags **7 lossy Freesound previews**:

`vintage-organ-g3`, `celesta-a4`, `music-box-c5`, `koto-a3`,
`clean-chord-g`, `muted-pluck-e2`, `slide-a3`.

All original-WAV download endpoints are login-gated (302 → `/home/login/`), so
the previews are the best available source. They are CC0 and accepted with a
quality flag; replace with lossless originals later if an account becomes
available. The new celesta is still better provenance than the old SSO asset
because its licence is unambiguous.

### 17.6 Keys refinement verdict

**18 accepted, 0 rejected, 0 pending candidate files.** The Celeste conflict is
resolved, the Wurlitzer evidence is now present, and the mallet/muted pitch
corrections are verified without clipping. The only outstanding conditions are
the **manifest fingerprint mismatch** (`dbd3549d…` vs quoted `e45d7a0d6559…`),
the CC-BY NOTICE/metadata integration, and the 7 lossy previews.

---

## 18. Final combined counts, remaining workstreams and blockers

### 18.1 Counts

| Workstream | ACCEPT files | REJECT | PENDING candidate files | KEEP_SYNTHETIC | BLOCKED |
|---|---:|---:|---:|---:|---:|
| Drums | 15 | 0 | 0 | 21 | 0 |
| Keys/mallets (refined) | 18 | 0 | 0 | 0 | 0 |
| Strings/brass/vocals | 20 (17 core + 3 optional) | 0 | 0 | 0 | 0 |
| Loops/FX | 17 | 0 | 0 | 12 | 1 |
| **Total** | **70** | **0** | **0** | **33** | **1** |

**Core asset accounting (120 total):**

- **67 real core replacements:** 15 drums + 18 keys + 17 strings + 17 loops/FX.
- **52 synthetic core assets:** 33 explicit `KEEP_SYNTHETIC` (21 drums + 12
  loops/FX) + 18 plan-listed synth instruments (basses, pads and leads) +
  1 additional `sine-bell-c6` retained synthetic; the sine bell is a policy
  exception because the plan does not explicitly list it.
- **1 BLOCKED:** `core.fx.shutter-click`.
- 67 + 52 + 1 = **120 core assets**.
- **3 optional string extras** are accepted but are **not** part of the 120 core
  assets and must not be counted as core coverage.

**Remaining workstreams: 0.** All four workstreams have delivered. The only
unresolved core asset is the blocked `shutter-click`; the 18 plan-listed synth
instruments and the `sine-bell-c6` exception are synthetic by design, not
pending work.

### 18.2 CC-BY register and exact-line requirement

Six accepted assets require CC BY attribution:

| Asset | Source | Licence | Exact line |
|---|---|---|---|
| `core.instruments.rhodes-c3` | jRhodes3d | CC BY 4.0 | §12.6 |
| `core.instruments.wurlitzer-e3` | Greg Sullivan E-Pianos | CC BY 3.0 | §12.6 |
| `core.vocals.breathy-ah-c4` | VocalSet | CC BY 4.0 | §15.5 |
| `core.loops.chord-loop-rhodes-fmin-90` | jRhodes3c | CC BY 4.0 | §16.5 |
| `core.loops.chord-loop-wurli-dmin-84` | Greg Sullivan E-Pianos | CC BY 3.0 | §16.5 |
| `core.fx.dark-drone` | el_mar / Wikimedia Commons | CC BY 3.0 | §16.5 |

All six permit commercial use and raw-file redistribution; attribution, a
licence link, and a modification notice are mandatory. The lines in §12.6,
§15.5 and §16.5 are the exact text to ship in `NOTICE.md`,
`src/library/packs/LICENSES.md`, the app credits surface, and the asset
`attribution`/`licenseUrl` fields.

### 18.3 Lossy / evidence / quality flags

- **Keys:** 7 Freesound HQ-preview MP3s (organ, celesta, music-box, koto,
  clean-chord, muted, slide). Accepted with quality flags.
- **Loops:** 1 OGG field recording (`el_mar` room ambience) used for
  `dark-drone`; it is the original upload, not a preview, but it is lossy.
- **Strings:** no lossy delivery sources; GameSoundCon/VSCO/Producer Space/
  VocalSet sources are lossless.
- **Evidence gap:** `oga-qubodup-rustle` has no saved OGA page; live page
  confirms CC0. Add the snapshot.
- **GameSoundCon:** ZIP `_LICENSE.txt`/`_README.txt` not saved; page/Freesound
  evidence saved and live-checked. Optional add.
- **Field-recording attribution:** el_mar CC-BY line must be completed as in
  §16.5; OGA/Freesound are CC0 and need no attribution.

### 18.4 Content-fit / tempo / key advisories

- **`glass-bell-c5` (keys)** is tuned water glass, not a struck glass bell.
  Accepted; keep the disclosure and consider a true bell later.
- **`yeah-c3` (strings)** is a shout with a downward glide; median ≈ B2/C3,
  manifest root C#3. Keep the “register/glide” wording; do not claim a stable C3.
- **`brass-stab-c3` (strings)** is a layered three-source brass voicing, not a
  single recorded three-player section; describe accurately.
- **`vocal-chop-loop-95` (loops)** is labelled C minor and its three source
  components are the C-minor Producer Space files; simple chroma does not
  clearly confirm C. Manual key check advised.
- **Chord/pad loops** are sustained/softly re-attacked; tempo is not strongly
  detectable by onset autocorrelation. Durations/bar lengths are exact; manual
  tempo check advised.
- **`heartbeat` (loops)** is `KEEP_SYNTHETIC` as a policy exception; the plan
  does not explicitly list it as inherently synthetic. Product sign-off or a
  real recording is needed.
- **`sine-bell-c6` (instruments)** is not in the plan's explicit keep-synthetic
  list either; it remains synthetic. Product sign-off or a real bell recording
  is needed.
- **`shutter-click` (loops)** remains BLOCKED; no verified real replacement.

### 18.5 Remaining integration blockers (pre-integration snapshot)

> **Superseded by §19 for integration status.** This list was written before
> the 19:56Z integration landed. Items 1–5 below are now largely resolved; §19
> records what landed and what still remains.

1. **`audit:licenses` currently fails with 70 undeclared WAVs** — 15 drums +
   18 keys + 20 strings + 17 loops. Fix by skipping the intake tree or
   declaring the files in `docs/audio-manifest.json`.
2. **Licence register / metadata:** `src/library/packs/LICENSES.md` still says
   only original/CC0/PD; `NOTICE.md`, `src/library/packs/core/manifest.ts` and
   `generated.ts` still say “original”; per-asset `license`, `author`, `source`,
   `sourceUrl`, `attribution` and `licenseUrl` are not populated. The audit
   script now accepts CC-BY/mixed but does not enforce CC-BY attribution fields.
3. **Exact CC-BY credits:** add the six blocks from §12.6, §15.5 and §16.5 to
   NOTICE/LICENSES and the app credits surface.
4. **Regenerate `generated.ts`:** durations, sample rates, sizes, waveform
   peaks and header text for all replaced files. Root notes/keys are already
   correct for most, but verify after the final manifests.
5. **Path mapping:** strings uses `audio/core.*` filenames while generated paths
   are `pad/…`, `brass/…`, `vocals/…`; loops uses `room-texture-drone.wav` for
   `core.fx.dark-drone`. Map by asset id, not by filename.
6. **Source-metadata corrections:** `hey-c3` source hash/duration; OGA rustle
   evidence snapshot; keys fingerprint mismatch (`dbd3549d…` vs quoted
   `e45d7a0d6559…`).
7. **Blocked asset:** source a direct, verifiable CC0/CC-BY shutter recording
   for `core.fx.shutter-click`, or keep it blocked with an explicit product
   decision.
8. **Optional strings:** decide whether the 3 optional string one-shots are
   shipped (they have no core asset ids) or retained as extras only.
9. **Lossy upgrades:** replace the 7 keys previews and the el_mar OGG when
   lossless sources are available.
10. **Final verification:** `npm run typecheck`, library/waveform/duration
    tests, `npm run audit:licenses -- --strict`, and a session-load smoke test.

### 18.6 Final bottom line

**70 accepted files, 0 rejected, 0 pending candidate files, 0 pending
workstreams; 33 explicit KEEP_SYNTHETIC and 1 BLOCKED core asset.** All 120 core
assets are accounted for. No candidate was accepted solely on a gatherer’s
claim: every output was independently hashed/probed/peak-checked, every
available source was independently retrieved or archive-extracted, and every
licence evidence snapshot was checked against the live source. The remaining
work is integration metadata/NOTICE, the six CC-BY credits, the `hey-c3`
metadata correction, the OGA rustle snapshot, the blocked shutter, the optional
strings decision, and lossy-upgrade cleanup.

---

## 19. Post-audit integration note (19:56Z)

After the candidate audit, another agent integrated the accepted material into
the app. I did **not** modify app code, pack audio, sessions or installs; this
section records the integration state for audit continuity.

### 19.1 What landed

- `docs/core-sample-overrides.json` now contains **67 accepted replacements**:
  15 drums, 23 instruments, 12 vocals, 9 loops and 8 FX. The 3 optional string
  one-shots are **not** integrated (correctly non-core).
- Pack audio was converted from the audited 48 kHz/24-bit masters to
  **44.1 kHz/16-bit** bundled WAVs. Each override records both `sha256`
  (bundled file) and `auditedSourceSha256` (the audited intake master).
- Spot-checked overrides: `rhodes-c3`, `celesta-a4`, `muted-pluck-e2`,
  `breathy-ah-c4`, `drum-loop-boombap-90` and `dark-drone` all match their
  bundled file hashes and their audited intake source hashes.
- `generated.ts` now reports **53 original synthesized assets and 67 licensed
  real recordings**; `LICENSES.md` has **61 CC0-1.0 + 3 CC-BY-3.0 +
  3 CC-BY-4.0 + 53 original = 120 rows**; `manifest.ts` supports per-asset
  `license`/`author`/`source`/`sourceUrl`/`attribution`/`licenseUrl`.
- `npm run audit:licenses` now **passes with 0 errors and 0 warnings**
  (198 repo audio files; `samples/` is skipped as review staging).
- The app SampleBrowser shows the per-asset `attribution` and licence fields.

### 19.2 What remains after integration

1. **`NOTICE.md` still has no exact CC-BY credit lines or licence URLs.** It
   points readers to `LICENSES.md`, which does contain the six lines, and the
   app UI shows attribution. But `LICENSES.md` itself says “the app and
   `NOTICE.md` must show them.” Add the six blocks from §12.6, §15.5 and
   §16.5 to `NOTICE.md` (or add a full “CC BY credits” section there).
2. **Strings `hey-c3` source metadata is still wrong** in
   `samples/incoming/strings-brass-vocals/manifest.json`: it still records
   `sourceSha256 = 6479cdec…` and duration 1.935 s, while the current
   archive.org file is `c6f3cbf3…` / 0.725510 s. The integrated override uses
   the audited output, but the incoming provenance record must be corrected.
3. **OGA rustle evidence page is still missing:** only
   `oga-swish-bamboo.html` and `oga-park-ambiences.html` are saved. Live OGA
   confirms `20 rustles (dry leaves)` is CC0; add
   `oga-20-rustles-dry-leaves.html`.
4. **`heartbeat` and `sine-bell-c6` are still synthetic policy exceptions.**
   The plan does not explicitly list either as inherently synthetic. Get
   product sign-off or source real recordings.
5. **Vocal chop key / chord-pad tempo advisories remain.** The vocal chop is
   labelled C minor and its source components are the C-minor pack, but simple
   chroma did not clearly confirm C; chord/pad tempos are duration-supported but
   not strongly onset-detectable. Do a musical/manual check.
6. **`shutter-click` remains BLOCKED.** The pack still has the synthetic
   original; no verified CC0/CC-BY field recording was sourced.
7. **Optional strings remain unintegrated.** Decide whether the 3 optional
   one-shots ship as extras; they have no core asset ids.
8. **Lossy sources remain:** 7 keys Freesound HQ previews and the el_mar OGG
   room source. Accepted with flags; upgrade when lossless sources are
   available.
9. **Keys fingerprint mismatch:** the current keys manifest is
   `dbd3549d…`, not the hand-off’s `e45d7a0d6559…`. Confirm the intended final
   snapshot.
10. **Description precision:** `brass-stab-c3` is a layered three-source
    voicing, not a single recorded three-player take; `yeah-c3` is a
    register/glide shout, not a stable C3. Keep those descriptions accurate.

### 19.3 Integration verdict

The 67 core replacements are integrated; the six spot-checked override hashes
match and the licence audit passes. The candidate-level verdict remains **70 accepted, 0
rejected, 0 pending candidate files, 33 explicit KEEP_SYNTHETIC, 1 BLOCKED**.
The post-integration work is now documentation/compliance cleanup (NOTICE
CC-BY lines, `hey-c3` source record, OGA snapshot), product decisions
(`heartbeat`, optional strings, `shutter-click`), and quality upgrades (lossy
sources, manual key/tempo checks).

---

## 20. Post-integration corrections (2026-12-18T20:05Z)

This section records the final corrections made after §19. The candidate
verdicts are unchanged: **70 accepted files, 0 rejected, 0 pending candidates,
33 explicit KEEP_SYNTHETIC, 1 BLOCKED**.

### 20.1 Resolved items

1. **NOTICE.md CC-BY credits.** Added the six exact blocks from §12.6, §15.5
   and §16.5 (Rhodes one-shot, Wurlitzer one-shot, VocalSet, Rhodes loop,
   Wurlitzer loop, el_mar room drone), with licence URLs and modification
   notices. `LICENSES.md` also carries the attribution lines, and the Library
   Pack Manager has a third-party credits panel plus per-asset provenance.
2. **`hey-c3` source metadata.** Corrected to the current archive.org file:
   SHA-256 `c6f3cbf3a7ebbf93116794c2f5d89d6c101372a57dd82e37bb0af327136264d1`,
   192,354 bytes, 0.725510 s. The delivered output already matched this file.
3. **OGA rustle evidence.** Saved
   `samples/incoming/loops-fx/licenses/evidence/oga-20-rustles-dry-leaves.html`
   and added it to the `oga-qubodup-rustle` source register.
4. **Synthetic sign-off.** `core.fx.heartbeat` is documented as a synthetic
   sub-rhythm product decision, and `core.instruments.sine-bell-c6` as an
   inherently synthetic sine bell, in `docs/SAMPLE-SOURCING-PLAN.md`.
5. **Optional strings.** The 3 optional string one-shots are accepted extras
   and are **not** integrated; they have no core asset ids.
6. **Description precision.** `brass-stab-c3` now describes a three-layer
   brass voicing assembled from three real recordings, not a single
   simultaneous three-player take.
7. **Key/tempo advisories.** The vocal-chop loop remains labelled C minor
   because its three source components are the C-minor Producer Space files.
   Chord/pad loop durations and bar lengths are exact; their sustained attacks
   do not give a strong onset-autocorrelation tempo peak, so no tempo claim
   beyond the documented BPM is made.
8. **Keys fingerprint.** The final audited keys manifest is
   `dbd3549d860188fe401917d85767e73cff9749ccbb31e9f7c55e55c860de2802`
   (the earlier quoted `e45d7a0d6559…` was a pre-refinement snapshot).

### 20.2 Final frozen hashes

| Artefact | SHA-256 |
|---|---|
| `samples/incoming/keys-mallets/manifest.json` | `dbd3549d860188fe401917d85767e73cff9749ccbb31e9f7c55e55c860de2802` |
| `samples/incoming/strings-brass-vocals/manifest.json` | `13093e7235ecfea713e59f2d053d86095dd3eb64693c8d3af11131c7b34e4164` |
| `samples/incoming/loops-fx/manifest.json` | `895e5c8f5de71240c1b76263586fe4ab005488d0b4c006f889dc9846ba0d0254` |
| `docs/core-sample-overrides.json` | `1aa635186c6c39a826e363abc5b4d3ccade16b9d1cfb3598b1c10cc04c83bab1` |
| `src/library/packs/core/generated.ts` | `bc0f565f67b1a213decbd971c557411025cee86c3e8dd68f0ece614046c016b6` |

### 20.3 Final pack and gates

- **120 core audio files:** 53 original synthesized + 67 real recordings
  (61 CC0, 3 CC BY 3.0, 3 CC BY 4.0). Pack size **23.36 MB**, under the 30 MB
  shipping budget.
- **Still synthetic by design:** 33 explicit `KEEP_SYNTHETIC` assets plus 19
  plan-listed synth-only instruments. **Still blocked:** `shutter-click`.
- **Lossy quality flags:** 7 keys Freesound HQ previews and the el_mar OGG room
  source; all licence-clear and upgradeable later.
- `npm run audit:licenses -- --strict`: **PASS**, 0 errors / 0 warnings.
- `npm run verify`: **PASS** — typecheck, unit/library/browser/multisample/
  instruments, render, creative, autotune, full UI, UX, 432 QA checks, licence
  audit and benchmark budgets.
