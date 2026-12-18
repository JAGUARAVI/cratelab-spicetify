# Real-sample sourcing tracker

Started: 2026-12-19

Plan: `docs/SAMPLE-SOURCING-PLAN.md`

| Workstream | Session | Output | Status |
|---|---|---|---|
| Real drums | ses_d757397e4ffelEMKIpD5H14ZFP | `samples/incoming/drums` | running |
| Keys, mallets, guitar, upright | ses_d757397e3ffeD48dS3was95Kxp | `samples/incoming/keys-mallets` | running |
| Strings, brass, real vocals | ses_d757397e1ffelalGWq3jhrqXit | `samples/incoming/strings-brass-vocals` | running |
| Loops, organic FX, vocal loops | ses_d757397e0ffePFVkaphtXhAPGg | `samples/incoming/loops-fx` | running |

## Acceptance gates

1. Licence permits commercial use and redistribution of raw samples.
2. Source URL, author, licence URL, attribution and SHA-256 recorded.
3. File passes ffprobe, non-silence, peak/clipping checks.
4. Intended DAWgify asset id and root/BPM/lane metadata are mapped.
5. Independent licence audit completed before replacing pack audio.
6. Generated pack, manifest, NOTICE and licence audit updated.
7. Session compatibility preserved (stable asset ids where possible).
