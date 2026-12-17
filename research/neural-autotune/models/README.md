# Research model weights

This directory is git-ignored except for this README. Run:

```bash
node research/neural-autotune/fetch-models.mjs
```

to download and SHA-256 verify:

| File | Licence | Commercial |
|---|---|---|
| `swiftf0-model.onnx` | MIT | Yes |
| `chiaki_vocoder_2026.12.1.onnx` | Apache-2.0 | Yes |
| `pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.onnx` | CC BY-NC-SA 4.0 | **No** |
| `SWIFTF0-LICENSE`, `CHIAKI-LICENSE`, `CHIAKI-NOTICE`, `PC-NSF-WEIGHTS-LICENSE.txt` | notice texts | — |

`manifest.json` is written after a successful download with exact sizes and
hashes. The canonical descriptors live in `src/autotune/neural/models.ts`.

Do not add weights to the application bundle. Do not load PC-NSF without the
second non-commercial opt-in.
