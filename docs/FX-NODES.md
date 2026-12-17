# Fusion FX Nodes — manual

CrateLab's **Node FX** tab is a modular FX-bus chain. Each FX bus owns a graph:

```text
Sampler In ──▶ [ nodes / parallel branches ] ──▶ Master Out ──▶ song mix
```

Tracks routed to the bus send their **wet** signal into `Sampler In`. `Master Out`
is the **bus return**; its Master parameter is not the song master fader. Tracks
routed to `Dry` bypass the bus entirely. The mixer's per-track **send** control
sets the dry/wet split into the bus and can be automated with the `send` lane.

The in-app reference lives at **Help → FX Nodes** (the `?` help drawer). The
parameters, ranges, defaults and options below mirror the catalog used by the UI
and engine (`src/audio/NodeDefinitions.ts`).

## Graph basics

- **Add a node:** open Node FX, choose the active bus, then add a node from the
  palette or a preset chain.
- **Patch:** drag an output dot (right side) to an input dot (left side). One
  output can fan out to multiple inputs.
- **Two-input nodes:** `Wet/Dry Merge` exposes Input A (upper-left) and Input B
  (lower-left).
- **Edit:** click a node and use the Node Inspector for live parameter changes.
- **Bypass:** the LED in the node header compares processed and unprocessed sound.
- **Delete:** the × in the node header removes the node and heals the cable
  between its neighbours.
- **Meters** are pass-through. A meter can sit on a branch without feeding
  `Master Out`.
- **Graphs are per FX bus.** Select another bus to edit a different chain.
- **No feedback loops:** connect nodes in a forward direction. If you need a
  repeated sound, use a delay/feedback parameter, not a graph loop.

## Signal flow and level hygiene

1. Start at `Sampler In`.
2. Trim before drive: use `Gain / Pan` before `Tape / Tube Sat` or `Punch Comp`
   when their effect depends on input level.
3. Filter before space: remove rumble/mud before reverb or delay so the tail
   does not amplify it.
4. Finish at `Master Out`. Keep **Soft Limiter** on unless you deliberately want
   clipping.
5. Compensate level with `Gain / Pan`, a merge's **Out Gain**, or the bus fader.

## Dry/wet inside effects vs. parallel processing

There are three different dry/wet controls in CrateLab:

1. **Effect Wet Mix** — inside `Convolver Reverb`, `Ping-Pong Delay`, `Juno
   Chorus`, `Jet Flanger`, `Psychedelic Phaser`, `Tape / Tube Sat`,
   `Ring Modulator` and `Auto-Tune (Live)`. Use this for the simplest blend.
2. **Wet/Dry Merge** — a routing node with two inputs and an equal-power A/B
   blend. Use it when the dry and wet paths are separate chains.
3. **Track send** — the mixer's channel send splits dry → master and wet → FX
   bus. Use it to control how much of a track enters the FX bus at all.

### Using the Wet/Dry Merge

```text
                         ┌── dry ──────────────────────▶ Input A ─┐
Sampler In ── split ─────┤                                          ├─▶ next node ─▶ Master Out
                         └── Filter ─▶ Comp ─▶ Reverb ─▶ Input B ──┘
```

1. Patch the source to **Input A** (upper-left). This is the dry path.
2. Patch the source through the processing chain to **Input B** (lower-left).
3. Patch the merge output onward.
4. Set **A ↔ B**:
   - `0` = A only
   - `0.25` = mostly dry
   - `0.5` = equal-power blend
   - `0.75` = mostly wet
   - `1` = B only
5. Trim with **Out Gain**.

`A ↔ B` is equal-power (`gainA = cos(balance × π/2)`,
`gainB = sin(balance × π/2)`). At `0.5` each input is about −3 dB before summing.
If the two inputs carry identical audio, expect comb filtering or a level
increase; keep one path truly dry and the other genuinely processed.

## Node catalog

### Routing & I/O

| Node | Inputs → Output | What it does |
|---|---|---|
| **Sampler In** (`IN`) | 0 → 1 | The wet signal entering this FX bus. |
| **Master Out** (`OUT`) | 1 → 0 | Bus return to the song. **Master** 0–1.5× (default 0.9); **Soft Limiter** on. |
| **Gain / Pan** (`GAIN`) | 1 → 1 | Utility trim and stereo placement. **Gain** 0–2×; **Pan** −1…1. |
| **Wet/Dry Merge** (`MRG`) | 2 → 1 | Parallel blend. Input A upper-left, Input B lower-left. **A ↔ B** 0–1; **Out Gain** 0–1.5×. |
| **Scope / FFT** (`VIS`) | 1 → 1 | Pass-through analyser. **View** = Oscilloscope or Spectrum FFT. No effect on sound. |

### Space & Modulation

| Node | Key parameters | Notes |
|---|---|---|
| **Convolver Reverb** (`REV`) | **Space** (Stadium Hall, Vintage Plate, Midnight Cave, Ethereal Shimmer, Spring Tank); **Decay** 0.3–8 s; **Pre-Delay** 0–0.15 s; **Damping** 0–1; **Wet Mix** 0–1 | Convolution reverb. Damping darkens the tail. Pre-delay keeps transients clear. |
| **Ping-Pong Delay** (`DLY`) | **Sync** 1/16, 1/8, 3/16 dotted, 1/4, 3/8 dotted, 1/2; **Feedback** 0–0.88; **Hi-Cut** 600–14,000 Hz; **Wet Mix** 0–1 | Tempo-synced stereo ping-pong. |
| **Juno Chorus** (`CHR`) | **Rate** 0.1–6 Hz; **Depth** 0.0005–0.012; **Wet Mix** 0–1 | Stereo chorus; subtle settings widen without smearing. |
| **Jet Flanger** (`FLG`) | **Rate** 0.05–4 Hz; **Depth** 0.0005–0.008; **Feedback** 0–0.85; **Wet Mix** 0–1 | Short modulated delay; high feedback is dramatic. |
| **Psychedelic Phaser** (`PHS`) | **Rate** 0.05–5 Hz; **Center** 200–3,000 Hz; **Sweep** 50–2,000 Hz; **Wet Mix** 0–1 | Four-stage all-pass sweep. |

### Filters & Tone

| Node | Key parameters | Notes |
|---|---|---|
| **SVF Filter** (`FLT`) | **Type** low-pass / high-pass / band-pass / notch; **Cutoff** 60–18,000 Hz; **Resonance** 0.2–16 | One state-variable filter. High Q emphasizes the cutoff. |
| **LFO Auto-Filter** (`AFL`) | **Type** low-pass / band-pass / high-pass; **LFO Rate** 0.05–8 Hz; **Base Hz** 120–6,000; **Depth** 50–4,000 Hz; **Resonance** 0.5–12 | Free-running (not tempo-synced) filter movement. |
| **3-Band EQ** (`EQ3`) | **Low 120 Hz**, **Mid 1.2 kHz**, **High 6.5 kHz**, each −18…+18 dB | Fast broad tone shaping. Cut before boosting. |
| **Vocal / Mid-Side** (`M/S`) | **Center (Vocals)** 0–2×; **Sides (Width)** 0–2×; **Vocal Air HP** 40–800 Hz | True M/S matrix. The high-pass sits on the mid path; raise it to clear low rumble while keeping the centre strong. |
| **Auto-Tune (Live)** (`TUNE`) | **Target Mode** Key + Scale / Chromatic; **Key** 0–11 (C = 0); **Scale**; **Retune Speed** 0–250 ms; **Note Transition** 0–250 ms; **Humanize** 0–1; **Vibrato Preserve** 0–1; **Correction Range** 1–12 st; **Transpose** −12…+12 st; **Tracking** 0–1; **Wet Mix** 0–1 | Monophonic real-time pitch correction using a YIN detector and a pitch-synchronous delay-line shifter. Retune Speed is time to 50% of the target; Note Transition glides between target notes. Chords/polyphony are out of scope. Live mode does not shift formants; use the Studio Auto-Tune path for slice/sample correction. Adds about 512 frames of ScriptProcessor buffering plus a fraction of the detected period of latency. |

### Character & Grit

| Node | Key parameters | Notes |
|---|---|---|
| **Tape / Tube Sat** (`SAT`) | **Circuit** Warm Tape / Triode Tube / Analog Fuzz / Hard Clip; **Drive** 0.05–1; **Tone LP** 1,000–18,000 Hz; **Wet Mix** 0–1 | 2× oversampled waveshaping with a wet/dry blend. |
| **Vinyl & Bitcrush** (`LOFI`) | **Bit Depth** 3–16 bit; **Dust LP** 800–12,000 Hz; **Vinyl Noise** 0–0.5; **Tape Wobble** 0–0.008 | Bitcrusher + low-pass + crackle + wow. Live crackle is gated while the engine is silent; offline bounces keep the full effect. |
| **Ring Modulator** (`RING`) | **Carrier** 20–1,600 Hz; **Wet Mix** 0–1 | Metallic sidebands. Keep Wet Mix low to retain pitch clarity. |
| **Tremolo / AutoPan** (`TRM`) | **Rate** 0.2–16 Hz; **Depth** 0–1; **Auto-Pan** toggle | Auto-Pan on = stereo movement; off = amplitude tremolo. |

### Dynamics

| Node | Key parameters | Notes |
|---|---|---|
| **Punch Comp** (`CMP`) | **Threshold** −50…0 dB; **Ratio** 1–20:1; **Attack** 0.001–0.1 s; **Release** 0.02–0.6 s; **Makeup** 0.5–2.5× | No internal wet/dry. For parallel compression, split the source and blend a compressed B path against a dry A path with Wet/Dry Merge. |
| **Sidechain Pump** (`PUMP`) | **Rate** 1/4, 1/2 or 1/8 beat; **Duck Depth** 0–0.95 | Tempo-synced ducking LFO. It pumps on the chosen division even without a live kick input. |

## Studio chains (presets)

Apply a preset as a starting point, then edit freely:

- **Stadium Soul (Graduation)** — parallel NY punch, vocal air, Juno chorus,
  Stadium Hall and a 1/4 bounce.
- **Midnight Haze (Don Toliver)** — hazy low-pass, tape saturation, ping-pong
  delay, dark cave reverb and half-time pump.
- **Ethereal Vocal Halo** — centre-focused mid/side, shimmer reverb, auto-pan,
  dotted delay and vocal air.
- **SP-404 Vinyl Crate** — SP-404 vinyl, tube warmth, dusty EQ and MPC glue.
- **Ghost Vocal Drill** — radio band-pass, centre focus, ghost cavern, dotted
  echo.
- **Neon Tokyo 1984** — 80s gloss EQ, Juno chorus, plate reverb and silk pan.
- **Psychedelic Acid Swirl** — phaser, LFO filter, spring tank and dub tape
  delay.
- **Clean Dry** — a minimal clean path.

## Recipes

### Parallel compression

```text
Input ──┬──────────────────────────────▶ A
        └── Punch Comp ────────────────▶ B
                                          └─ Merge ─▶ Master Out
```

Blend around `0.35–0.55`. Fast attack softens transients; slower attack preserves
punch.

### Vocal halo

```text
Input ─┬──────────────────────────────▶ A
       └─ Vocal / Mid-Side ─ Reverb ──▶ B
                                         └─ Merge ─▶ Master Out
```

Keep mostly dry (`A ↔ B` around 0.2–0.35). Add a little chorus to the wet branch
for width.

### Dub throw

```text
Input ─ SVF Filter (band-pass) ─ Ping-Pong Delay ─ Convolver Reverb ─ Master Out
```

Use a dotted delay and moderate feedback. The filter keeps the throw from
muddying the dry mix.

### Dusty crate loop

```text
Input ─ Vinyl & Bitcrush ─ 3-Band EQ ─ Punch Comp ─ Master Out
```

Bit depth around 10–12 and subtle crackle is usually enough. Use a parallel
merge if you want to retain the clean transient.

### Pumping pad bus

`Input → Sidechain Pump → Master Out` for full pump, or blend a dry branch
against the pumped branch with Wet/Dry Merge to keep the pad's attack.

### Stereo repair

`Input → Vocal / Mid-Side → 3-Band EQ → Master Out`. Raise Center until the vocal
sits, then widen Sides carefully. Check mono compatibility before delivery.

### Hard-tune vocal

`Input → Auto-Tune (Live) → EQ → Master Out`. Set Target Mode to Key + Scale,
choose the song key/scale, keep Correction Range wide enough for the performance,
and start with Retune Speed around 0–5 ms, Note Transition around 10–30 ms,
Vibrato Preserve around 0.1–0.4 and Humanize low. Raise Retune Speed for natural
correction, or raise Vibrato Preserve to keep expressive movement.

## Agent/MCP control

Relevant MCP tools: `select_fx_bus`, `add_fx_node`, `update_fx_node`,
`remove_fx_node`, `connect_fx_nodes`, `update_fx_bus`, `add_fx_bus`,
`remove_fx_bus`.

Example Wet/Dry Merge wiring:

```js
// Add the merge without auto-splicing it into the main chain.
const merge = await add_fx_node({
  type: "mixer",
  label: "Parallel Merge",
  params: { balance: 0.4, gain: 1 },
  autoWire: false,
});

// Connect dry to Input A and a processed chain to Input B.
await connect_fx_nodes({ fromNodeId: "in", toNodeId: merge.nodeId, toPort: 0 });
await connect_fx_nodes({ fromNodeId: "comp-1", toNodeId: merge.nodeId, toPort: 1 });
await connect_fx_nodes({ fromNodeId: merge.nodeId, toNodeId: "out", toPort: 0 });
```

Use `toPort: 1` only on two-input nodes such as Wet/Dry Merge.

## Troubleshooting

- **No sound:** every path must eventually reach `Master Out`. Check that the
  bus is not muted and that the track is routed to it (`sendToFx` / bus id).
- **Too wet:** lower the effect's **Wet Mix**, the merge's `A ↔ B`, or the track
  send — they are separate controls.
- **Comb filtering / hollow tone:** two identical dry paths are summing. Keep
  one path truly dry or shorten/blend the wet path.
- **Reverb mud:** high-pass/EQ before the reverb, reduce decay, or raise damping.
- **Runaway delay:** lower Feedback (maximum 0.88) or reduce the mix.
- **CPU spikes:** bypass or remove unused branches; meters stop animating when
  off-screen, but the DSP nodes still run unless bypassed/removed.
- **Preset sounds different after editing:** parameters persist per bus and are
  saved with the session. Apply a preset again to reset the graph; save a
  session first if you want to keep your edit.
