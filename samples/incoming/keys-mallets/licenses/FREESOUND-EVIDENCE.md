# Freesound evidence — keys-mallets

Each sound page below was fetched on 2026-12-19 and saved as an HTML snapshot in
this folder. Every page displays a **Creative Commons 0 (CC0 1.0)** licence link.
Freesound's original-WAV download endpoint requires a logged-in account
(`302` to `/home/login/`); this workstream therefore used the public HQ preview
MP3 (186–192 kbps) and documents that limitation in `manifest.json`
(`lossyPreviewAssets`). CC0 permits the later substitution of the original WAV
without further clearance.

| Sound ID | Title | Author | Licence | Used for | Snapshot |
| --- | --- | --- | --- | --- | --- |
| 420489 | `Medium A.wav` | Macsat-Rd | CC0 1.0 | `celesta-a4` | `freesound-420489-celesta-A.html` |
| 333759 | `g3.wav` | hammondman | CC0 1.0 | `vintage-organ-g3` | `freesound-333759-hammond-g3.html` |
| 70183 | `MUSIC BOX D 3.wav` | folkman | CC0 1.0 | `music-box-c5` | `freesound-70183-musicbox-D3.html` |
| 223958 | `Koto C4.wav` | --DeletedUser-- | CC0 1.0 | `koto-a3` | `freesound-223958-koto-C4.html` |
| 420954 | `Acoustic Japan Guitar FG-151. G.` | Black_River_Phonogram | CC0 1.0 | `clean-chord-g` | `freesound-420954-acoustic-guitar-G.html` |
| 12037 | `Dist_sng_E_6th_str_pm.wav` | SpeedY | CC0 1.0 | `muted-pluck-e2` | `freesound-12037-palm-mute-E.html` |
| 328880 | `Guitar glissando D3 to A3` | oso79 | CC0 1.0 | `slide-a3` | `freesound-328880-slide-D3-to-A3.html` |

Sound URLs:

- <https://freesound.org/s/420489/>
- <https://freesound.org/s/333759/>
- <https://freesound.org/s/70183/>
- <https://freesound.org/s/223958/>
- <https://freesound.org/s/420954/>
- <https://freesound.org/s/12037/>
- <https://freesound.org/s/328880/>

The Macsat-Rd Celesta pack page is also snapshotted as
`freesound-macsat-celesta-pack-23781.html`. The individual sound page carries the
CC0 link; the pack page is supporting context only.

The previous `E Note_mute.wav` (sound 56120) and the SSO/stamperadam celesta
evidence were removed from the accepted set during the audit follow-up.

## Original-download gate test (2026-12-19)

Every canonical download endpoint was checked with an unauthenticated request:

```
https://freesound.org/people/<author>/sounds/<id>/download/
```

All returned `HTTP/2 302` with `location: /home/login/?next=/people/<author>/sounds/<id>/`.
Therefore no lossless original could be downloaded without a gated login, and the
HQ preview encodes were retained. The exact status/location for each used sound is
also recorded in `manifest.json` as `source.originalDownloadGate`.
