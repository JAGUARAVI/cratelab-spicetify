/**
 * Audited model registry for the neural Auto-Tune research path.
 *
 * The registry deliberately contains metadata only. Weights are downloaded by
 * `research/neural-autotune/fetch-models.mjs` into the ignored
 * `research/neural-autotune/models/` directory. Nothing in this file imports a
 * runtime or a model, so the shipping bundle stays unchanged.
 *
 * Audit date: 2026-12-18.
 */

import { NeuralModelDescriptor } from "./types";

export const SWIFTF0_MODEL: NeuralModelDescriptor = {
  id: "swiftf0",
  kind: "f0",
  version: "upstream-main-2026-12-18",
  url: "https://raw.githubusercontent.com/lars76/swift-f0/main/swift_f0/model.onnx",
  sha256: "6385e8c2ebc3872e82c9ff5946228de44cd3be77a750ea53698b7dbfe94b0a22",
  bytes: 135090,
  licence: {
    name: "MIT",
    spdx: "MIT",
    url: "https://github.com/lars76/swift-f0/blob/main/LICENSE",
    commercialUse: true,
    notes:
      "Repository code and the shipped ONNX weights are MIT (Copyright 2025-2026 Lars Nieradzik). The training repository is also MIT.",
  },
  input:
    "audio float32 [1, samples] at 16 kHz; fmin/fmax float32 scalars. Outputs pitch float64 [1, frames] and confidence float32 [1, frames] at 16 ms hop (256 samples).",
  output: "Per-frame F0 in Hz plus calibrated voicing confidence.",
  browser: {
    runtime: "onnxruntime-web",
    minRuntimeVersion: "1.20.0",
    executionProviders: ["wasm", "webgpu"],
    runtimeAssetMB: 15,
  },
  researchOnly: false,
  requiresNonCommercialOptIn: false,
};

export const CHIAKI_VOCODER: NeuralModelDescriptor = {
  id: "chiaki-vocoder-2026.12.1",
  kind: "vocoder",
  version: "2026.12.1",
  url:
    "https://github.com/chiakich/chiaki-vocoder/releases/download/v2026.12.1/chiaki_vocoder_2026.12.1.onnx",
  sha256: "3880a7bf207da0f02b1f33c5db790f00e62a1cf15789d80298a3652e1fed71eb",
  bytes: 56762629,
  licence: {
    name: "Apache License 2.0",
    spdx: "Apache-2.0",
    url: "https://github.com/chiakich/chiaki-vocoder/blob/main/LICENSE",
    commercialUse: true,
    notes:
      "Weights explicitly Apache-2.0 (NOTICE.txt). Trained on VocalSet (CC BY 4.0), NIT SONG070 F001 (CC BY 3.0) and the author's own recordings. Attribution required: 'Chiaki-Vocoder by Chiaki.C, Apache-2.0'. The voicebank/recordings are not included.",
  },
  input:
    "mel float32 [1, frames, 128] natural-log Slaney mel (44.1 kHz, FFT/window 2048, hop 512, 40-16000 Hz) and f0 float32 [1, frames] in Hz (0 for unvoiced).",
  output: "waveform float32 [1, frames * 512] at 44.1 kHz.",
  browser: {
    runtime: "onnxruntime-web",
    minRuntimeVersion: "1.20.0",
    executionProviders: ["wasm", "webgpu"],
    runtimeAssetMB: 29,
  },
  researchOnly: false,
  requiresNonCommercialOptIn: false,
};

export const PC_NSF_HIFIGAN: NeuralModelDescriptor = {
  id: "pc-nsf-hifigan-44.1k-hop512-128bin-2025.02",
  kind: "vocoder",
  version: "2025.02",
  url:
    "https://github.com/openvpi/vocoders/releases/download/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02/pc_nsf_hifigan_44.1k_hop512_128bin_2025.02.oudep",
  sha256: "b297c0c790dbcfe6b2123d87cc20bf8718969f91ffa3170a198c8fb53686155d",
  bytes: 56616643,
  licence: {
    name: "CC BY-NC-SA 4.0",
    spdx: "CC-BY-NC-SA-4.0",
    url: "https://github.com/openvpi/vocoders/releases/tag/pc-nsf-hifigan-44.1k-hop512-128bin-2025.02",
    commercialUse: false,
    notes:
      "PC-NSF-HiFiGAN by OpenVPI / DiffSinger Community Vocoders. The repository code is AGPL-3.0; the model weights are separately published under CC BY-NC-SA 4.0 by the release statement. Only the ONNX weights are used here, never the AGPL code. Shipping or automatic download from a commercial product requires an explicit user-facing notice before purchase/subscription. The SHA-256 above is the ONNX file inside the .oudep archive, not the archive itself.",
  },
  input:
    "mel float32 [1, frames, 128] natural-log Slaney mel (44.1 kHz, hop 512, 128 bins, 40-16000 Hz) and f0 float32 [1, frames] in Hz.",
  output: "waveform float32 [1, frames * 512] at 44.1 kHz.",
  browser: {
    runtime: "onnxruntime-web",
    minRuntimeVersion: "1.20.0",
    executionProviders: ["wasm", "webgpu"],
    runtimeAssetMB: 29,
  },
  researchOnly: true,
  requiresNonCommercialOptIn: true,
};

/**
 * Models evaluated as research references but not integrated. Keeping the
 * blockers in code avoids accidental "we could just drop this in" claims.
 */
export interface NeuralReferenceAudit {
  name: string;
  paper: string;
  licence: string;
  weights: string;
  commercialUse: "yes" | "no" | "unclear" | "not-released";
  integrated: false;
  blocker: string;
}

export const NEURAL_REFERENCE_AUDIT: NeuralReferenceAudit[] = [
  {
    name: "Diff-Pitcher",
    paper: "WASPAA 2023, diffusion pitch controller + BigVGAN",
    licence: "Hugging Face model card declares MIT",
    weights: "Higobeatz/Diff-Pitcher on Hugging Face (checkpoints)",
    commercialUse: "yes",
    integrated: false,
    blocker:
      "Diffusion + BigVGAN inference is far outside a browser real-time/offline budget and the code is research-grade PyTorch; no ONNX export or pinned browser runtime. Used only as a naturalness reference in the paper review.",
  },
  {
    name: "BERT-APC",
    paper: "arXiv 2511.20006 (2025)",
    licence: "Demo repository MIT; no model licence published",
    weights: "No released inference checkpoint found",
    commercialUse: "unclear",
    integrated: false,
    blocker:
      "Only a demo page is public; the MusicBERT checkpoint and pitch-correction head are not released. The note-level context idea is implemented deterministically in `notes.ts` without copying unlicensed weights.",
  },
  {
    name: "StylePitcher",
    paper: "ICASSP 2026",
    licence: "No repository licence found",
    weights: "Not released",
    commercialUse: "unclear",
    integrated: false,
    blocker: "No public code/weights at audit time.",
  },
  {
    name: "PitchFlower",
    paper: "2025 flow-based neural audio codec with pitch control",
    licence: "CC BY-NC-SA 4.0",
    weights: "diegotg343/PitchFlower on Hugging Face",
    commercialUse: "no",
    integrated: false,
    blocker:
      "Non-commercial weights and PyTorch flow matching; not used in the shipping path and not needed for the vocoder experiment because Chiaki/PC-NSF already cover the pitch-controllable contract.",
  },
  {
    name: "PC-DDSP (CombSub)",
    paper: "2023-2026, pitch-controllable DDSP vocoder",
    licence: "Code MIT; pretrained weights not audited/published under a clear commercial licence",
    weights: "No pin-able commercially licensed checkpoint found",
    commercialUse: "unclear",
    integrated: false,
    blocker:
      "The repository is training code; a reproducible, licence-clear inference checkpoint was not available at audit time. The browser harness can load any ONNX vocoder with the same mel/f0 contract.",
  },
  {
    name: "Neurodyne",
    paper: "Interspeech 2025",
    licence: "No released inference code/weights found",
    weights: "None",
    commercialUse: "unclear",
    integrated: false,
    blocker: "Research reference only; no public implementation.",
  },
];

export const AUDITED_MODELS: NeuralModelDescriptor[] = [
  SWIFTF0_MODEL,
  CHIAKI_VOCODER,
  PC_NSF_HIFIGAN,
];

export function getModelDescriptor(id: string): NeuralModelDescriptor | undefined {
  return AUDITED_MODELS.find((model) => model.id === id);
}

export function modelIsAllowed(
  model: NeuralModelDescriptor,
  allowNonCommercial: boolean
): boolean {
  return model.licence.commercialUse || allowNonCommercial;
}
