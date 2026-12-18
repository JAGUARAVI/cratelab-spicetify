# MIDI controllers, MPE and clock sync

Status: implemented on `feature/complete-instruments-midi` (workstream C5).

This layer adds real controller performance on top of the existing MIDI
import/export, piano roll and Auto-Tune MIDI scale snap. It uses Web MIDI in the
browser; there is no native backend.

## Files

| File | Purpose |
| --- | --- |
| `src/midi/messages.ts` | Raw message parser + monitor labels (notes, CC, bend, pressure, program, clock, transport, song position, SysEx). |
| `src/midi/controllers.ts` | CC mapping model, value curves, controller presets (generic, MPE, Launchkey, MPK mini mk3, nanoKONTROL2). |
| `src/midi/mappingStore.ts` | Validated, persisted mapping/MPE/clock/snap state with a Learn workflow. |
| `src/midi/mpe.ts` | Lower/upper-zone member channels and per-note bend/pressure/slide tracking. |
| `src/midi/clock.ts` | 24-PPQN tempo estimation, START/STOP/CONTINUE and song position. |
| `src/midi/monitor.ts` | Bounded monitor ring shared by the panel and diagnostics. |
| `src/midi/router.ts` | Routes one event to notes/expression/CC/transport; applies Auto-Tune note snap. |
| `src/midi/input.ts` | Web MIDI access, hot-plug input attachment and teardown. |
| `src/ui/MidiPanel.tsx` | Device list, controller preset, MPE, clock, note snap, CC learn table and monitor. |

## What happens to incoming MIDI

- **Notes** play the selected track. Synth/instrument tracks use
  `DawTransport.triggerLiveMidiNote()`; sampler tracks keep the existing
  chromatic/slice note mapping. Drum tracks map GM pad notes (36 kick, 38
  snare, 42 closed hat …) to the CrateLab lanes. Note-off releases the live
  voice (or sampler gate). If the selected track is muted or another track is
  soloed, nothing is heard — the mixer rules win.
- **Pitch bend** on a normal channel applies to every live voice on that
  channel. In an MPE zone, member-channel bend is per-note (default range ±48
  semitones, configurable 1–96).
- **Channel pressure / poly aftertouch** drive per-voice expression gain. MPE
  pressure is per note. MPE slide/timbre (CC 74 by default) offsets the voice
  filter.
- **CCs** are matched to the persisted mapping table. Learn binds the next CC
  from any channel (or a chosen channel) to a macro, instrument parameter, track
  parameter or transport action, and wins over an existing assignment.
- **Program change** loads the mapped bundled instrument (GM programme map) on
  the selected instrument track when possible.
- **Clock** estimates tempo from pulse spacing. START/CONTINUE/STOP can start
  and stop the transport; song position seeks the playhead.
- **Auto-Tune snap** is preserved and extended: when enabled, incoming note-ons
  run through `snapAutotuneMidiNote()` with the panel's key/scale, strength and
  range. Notes outside the range are left untouched, exactly like the
  piano-roll Auto-Tune MIDI tools.

## Controller presets

Presets are starting points, not magic detection. Learn is the authoritative
way to bind a device whose CCs differ.

| Preset | CC basis |
| --- | --- |
| Generic MIDI Controller | CC 1 mod, 7 volume, 10 pan, 11 expression, 71 resonance, 74 cutoff, 91 reverb send |
| Generic MPE Controller | MPE lower zone, 15 members, ±48 st, per-note pressure/slide |
| Novation Launchkey 25/37 | rotary 1–8 = CC 21–28, master slider CC 7, mod CC 1 |
| Akai MPK mini mk3 | factory knobs K1–K8 = CC 70–77, joystick Y = CC 1 |
| Korg nanoKONTROL2 | factory CC scene: faders 0–7, knobs 16–23, transport 41–46 |

Mapping state persists under `cratelab_midi_mappings_v1` (CC, channel, target,
range, curve, label, MPE/clock config and snap settings). Invalid/corrupt
storage falls back to the Generic preset. Channel-specific assignments win over
"any channel" ones.

## Honest limitations

- **Clock is tempo-follow, not sample-accurate slave sync.** Web MIDI delivers
  clock bytes with timestamps but no scheduling callback, so CrateLab derives
  BPM from pulse spacing (median over a window, smoothed) and applies it to the
  project tempo / transport. Jitter is filtered but a hardware-locked phase
  relationship is not possible without a native audio clock.
- MIDI CC performance adjusts parameters live; it is not recorded into the
  automation lanes. Use drawn automation for repeatable moves.
- MPE assumes the conventional one-note-per-member-channel contract. A second
  note-on on the same member channel replaces the previous note (hardware
  behaviour).
- Web MIDI availability depends on the browser build. Spotify Desktop/Chromium
  exposes it; if permission is denied the panel reports the exact error and
  keeps the rest of the DAW working.
- SysEx is not used or transmitted (`requestMIDIAccess({ sysex: false })`).

## Verification

```bash
node scripts/test.mjs          # tests/midi/controllers.test.ts + MIDI UI SSR test
npm run typecheck
npm run build
```

Covered: parser edge cases, labels/monitor ring, controller preset integrity,
curves/ranges, sanitisation, learn/persistence/reload, channel priority, MPE
per-note bend/pressure/slide and note replacement, clock BPM/jitter/transport,
CC routing, learn precedence, non-MPE bend/aftertouch, Auto-Tune note snap and
the panel's rendered controls/empty states.
