# Take lanes, comping and arrangement depth

Workstream C7. Everything here is Spotify-native Web Audio: no Rust/native
backend, no VST host, no server-side rendering.

## What shipped

| Area | Data | Behaviour |
| --- | --- | --- |
| Track folders | `TrackFolder[]` + `DawTrack.folderId` | Nestable folders, collapse/expand, folder mute/solo propagates to descendant tracks without mutating child flags. |
| Take lanes | `DawTrack.takeLanes: TakeLane[]` | A lane stores recorded/imported `Take`s on the beat timeline and one `activeTakeId`. |
| Comping | `TakeLane.comp: CompSegment[]` | Drag-to-comp paints a take over a beat range. Overlapping selections are trimmed or split; adjacent segments on the same take merge. |
| Comp crossfade | `CompSegment.crossfadeSec` / `TakeLane.crossfadeSec` | Equal-power overlap built by extending both takes into their source tails (never a zero-sum butt join). |
| Track crossfades | `DawTrack.crossfades: Crossfade[]` | Overlapping clips automatically get an equal-power crossfade; the explicit record can shorten it. |
| Clip envelopes | `SampleClip.envelope: ClipEnvelopePoint[]` | Drawn gain points, positions in beats relative to the clip. Live and offline render through the same `clipGainPoints`. |
| Region gain | `SampleClip.regionGain` | Per-clip gain multiplier (0..2) folded into the shared clip gain. |
| Fade shape | `SampleClip.fadeCurve` | `linear`, `equalPower` or `sCurve`; curve fades are sampled at 8 points because Web Audio ramps are linear. |
| Ripple editing | `arrangement/ripple.ts` | Delete/insert a beat range and close/open the gap. Clips, takes and comps are split, not destructively trimmed; orphan crossfades are pruned. |
| Capture/import | `samples/takeRecorder.ts` + take-lane file input | `getUserMedia` + `MediaRecorder` microphone capture decoded into a project asset, or an imported audio file, becomes an editable take. |

## Resolution pipeline

```
record/import ──► Take (assetId, beat bounds, source offset)
      │
      ├── active take (no comp) ─┐
      └── comp segments ─────────┴──► resolveTakeLaneClips()
                                         │  ordinary SampleClip[]
track.clips ─────────────────────────────┤
                                         ▼
                            applyCrossfades() (effectiveClips)
                                         │
                    ┌────────────────────┴────────────────────┐
                    ▼                                         ▼
        DawTransport live scheduler               MixerEngine offline bounce
                    │                                         │
                    └────────────► ClipVoice + clipGainPoints ◄┘
```

`effectiveClips(track, bpm, playbackSpeed)` is the single source of truth. It is
cached per immutable track object (and BPM/varispeed variant), so the 20 ms live
scheduler does not re-resolve comps every tick. Live playback, arrangement
bounce, stems, track freeze, render-cache fingerprints and sidechain hit
extraction all call it.

## Audio semantics

- **Beats vs seconds.** Timeline edits use beats; source offsets use seconds.
  Comp clips convert with the project tempo and take rate, so BPM changes and
  varispeed re-resolve without mutating audio.
- **Equal power.** A fade-in uses `sin(x·π/2)` and a fade-out its mirror, so
  `in² + out² = 1` through the overlap. This is verified in unit and browser
  render tests.
- **De-click.** A 1.5 ms attack and 4 ms release are enforced even with no
  configured fades, so butt-joined clips cannot click.
- **Region gain and envelope multiply** into the same gain envelope used by
  live and offline voices.

## Folder semantics

Folder mute/solo is derived at playback time (`getAudibleTracks`), not written
into child tracks. Unmuting a folder therefore restores every child's own
mute/solo state. Collapsed folders hide child rows in the UI but do not affect
audio. Folder nesting is cycle-safe; dangling parent/folder ids are repaired on
load.

## Persistence and undo

- Session schema is now **v5**. Older sessions migrate unchanged; take assets
  get placeholder metadata and are decoded from the saved blob cache.
- Folders, take lanes, takes, comps, crossfades, clip envelopes, region gain
  and fade curves all round-trip through the filesystem session store and the
  synchronous localStorage mirror.
- Every take/folder/mute/crossfade/comp/ripple edit is undoable. Continuous
  gestures (clip drags, envelope drags, crossfade resize) coalesce into one
  undo entry per gesture.

## Browser limitations (documented, not mocked)

- Microphone capture requires `getUserMedia`, `MediaRecorder` and
  `decodeAudioData`. When the host browser blocks them the UI reports the
  feature as unavailable; no silent/dummy take is created.
- Recording is input capture (microphone or a loopback/virtual input exposed as
  a microphone). Capturing Spotify's protected playback still uses the existing
  local bridge capture path; it is not re-implemented here.
- Audio is not auto-warped to the tempo map. A take's playback rate follows its
  transpose and song varispeed, exactly like a sample clip.

## Tests

- `tests/unit/takes-comping.test.ts` — comp resolution/merge/clamp, comp
  painting, crossfade detection/clamping, equal-power sum, region gain +
  envelope, folder rows/mute/solo/nesting/sanitize, ripple delete/insert and
  persistence migration/mirror round-trip.
- `tests/render-harness.ts` — take-lane comps render the selected takes
  (frequency check), region gain/envelope attenuate the bounce, folder mute
  removes child tracks from the offline mix.
- `scripts/test-takes-ui.mjs` — real Firefox test: WAV drop into clips,
  crossfade overlay, envelope point insertion, take import, drag-to-comp,
  ripple toggle, folder create/mute/collapse/expand.
