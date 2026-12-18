# Pro extras: notation, video, multichannel and controller workspaces

Status: shipping in the Spotify-native CrateLab build. No Rust/native audio
backend, no cloud marketplace and no collaboration service is involved.

The **Score** tab and the **Pro** tab (Video, Surround / Ambisonic, Loop
Library, Controllers) are normal React surfaces inside the existing Web Audio
app. Everything below is implemented with browser APIs plus the local CrateLab
Hub when it is online.

## Score / notation

The Score tab derives an engraved score from the live arrangement through the
same Standard MIDI File exporter used by **Export MIDI**:

- `src/notation/scoreModel.ts` — score model, key spelling, duration
  decomposition, SMF ↔ score conversion.
- `src/notation/scoreLayout.ts` — deterministic staff/measure/note geometry
  shared by the editor, SVG export and print.
- `src/notation/scoreSvg.ts` — vector engraving (treble, bass, alto and
  percussion clefs, key/time signatures, ledger lines, stems/flags, dots, ties,
  measure numbers and markers).
- `src/notation/scoreEdit.ts` — immutable add/edit/delete/transpose/quantize and
  apply-to-arrangement.
- `src/notation/musicxml.ts` — MusicXML 4.0 partwise export.

What the editor does:

- Click a staff to add a note at the snapped grid and staff pitch; click a note
  target to select it.
- Edit pitch, start beat, duration, velocity, voice and part name in the
  inspector or with arrow keys. Delete removes the selected note.
- Zoom, choose measures per system, change the grid, transpose a part,
  quantize starts/lengths, refresh from the arrangement and apply edits back.
- Playhead readout (bar/beat), dirty-state badge and warnings from import.

Apply behaviour is deliberately honest:

- Synth parts rewrite `synthSteps` on the source track; drum parts rewrite the
  source `drumGrid`; imported parts without a track id create new NovaSynth or
  drum tracks.
- Sampler parts are derived from slice/key mappings, not a note list. Applying
  notation to a sampler part is skipped with a warning rather than silently
  writing `synthSteps` that the sampler never plays.
- The arrangement edits on a 16th-note grid; off-grid notes are reported when
  applied.

Exports and round-trip:

- **MIDI** writes a format-1 SMF with conductor key/time/tempo/marker events and
  one track per part. It is byte-compatible with `export_midi`.
- **MusicXML** writes divisions, key, meter, clefs, voices, rests/forwards,
  ties, accidentals, dots, markers and percussion parts for MuseScore,
  Finale, Dorico and Sibelius. Tempo changes are written as directions/sound
  events per measure.
- **SVG** is the exact same geometry as the editor, suitable for print or
  hand-off. **Print** opens the browser print dialog with that SVG.
- Variable-BPM projects keep their tempo map through score creation and MIDI
  export; the score header reports the BPM range. MusicXML writes a tempo
  direction whenever a measure starts at a new tempo.

## Video sync

Video is imported locally in **Pro → Video**; the file is stored as a Blob in
the dedicated `cratelab_video_v1` IndexedDB database. Only metadata (name,
duration, resolution, measured fps, offset, mute/volume) is written into the
project session, so project JSON stays small and the picture never leaves the
machine.

- `probeVideoFile` reads duration/dimensions through a hidden `<video>`.
- `detectVideoPlayback` plays the file muted for ~1 s, measures real frame
  cadence with `requestVideoFrameCallback` (falling back to the manual FPS
  control when unavailable) and probes for a real audio track. No audio track
  is claimed unless the browser reports one.
- `VideoSyncEngine` keeps the picture locked to the transport on rAF. It seeks
  hard on jumps/pauses, applies tiny playback-rate corrections for small drift
  and re-seeks above two frames. Both fixed BPM and the project tempo map are
  supported, so accelerando/ritardando stay in sync.
- Offset can be nudged by frame/second or typed; frame rate can be a broadcast
  standard or a custom value. The timeline scrubs the transport and shows
  markers/timecode.

Delivery is **audio for picture**, not video re-encoding:

- `export_video_audio` renders the arrangement master and writes a 24-bit
  Broadcast-WAVE file with a `bext` time reference, cue points from arrangement
  markers (sample offsets relative to the first audio sample, while the BWF
  time reference places that sample on the video timeline), and CSV/JSON frame
  sheets.
- CrateLab does not re-encode or modify the picture; bring the WAV + cue sheet
  into the NLE.

## Multichannel and ambisonic WAV

`src/audio/multichannelWav.ts` implements real RIFF/WAVE I/O:

- `WAVE_FORMAT_EXTENSIBLE` with the standard speaker masks for mono, stereo,
  quad, 5.1, 7.1, 5.1.4 and 7.1.4.
- 16-bit PCM, 24-bit PCM and 32-bit float; Broadcast-WAVE (`bext`) metadata and
  cue/LIST markers.
- Speaker layouts are a documented matrix upmix from the stereo master:
  L/R direct, center from the mid component, LFE from an 80 Hz low-pass,
  surrounds from delayed side/difference energy, and height channels with a
  high-band lift. This is not a claim of discrete object stems.
- Open AmbiX B-format: ACN channel order, SN3D normalization, 1st–3rd order,
  channel mask 0. `decodeAmbisonicToStereo` and `downmixLayoutToStereo` provide
  real monitoring fold-down, including first-order yaw rotation.
- The parser/decode path reads masks, layouts, samples, `bext`, cue names and
  LIST/INFO fields, so exported files can be verified and folded back down.

### Dolby Atmos limitation

**Dolby Atmos object authoring, RMU rendering and Dolby certification/encoding
are proprietary and are NOT available in CrateLab.** The ambisonic path is open
AmbiX, not Atmos. Do not describe CrateLab exports as Atmos-certified or as
Dolby Atmos objects. The UI and MCP schema state this explicitly.

## Local loop library

The Loop Library is local-only; there is no marketplace, account or network
sync.

- Files or whole folders are imported, decoded to measure duration/sample
  rate/channels, hashed with SHA-256 and stored as metadata + original Blob in
  IndexedDB (`cratelab_loops_v1`).
- Duplicate content is skipped by hash, not filename.
- BPM/key/tags are inferred from common library filenames and editable;
  favourites, tag filters, text search and sorting are persisted.
- Preview uses a looped local Blob URL (revoked on stop/unmount). **To project**
  decodes the stored audio and loads it through the normal sampler/slice path;
  a known loop BPM updates the project tempo.

## MIDI controller presets

**Pro → Controllers** is a real Web MIDI host:

- Presets for generic 8-knob/8-pad controllers, Novation Launchkey, Akai MPK
  mini, Arturia MiniLab and Korg nanoKONTROL2. They are editable starting maps,
  not vendor-certified mappings.
- Web MIDI access is requested from the button gesture. Device names are shown,
  and the matching preset can be selected automatically.
- Learn captures the next CC/note for any binding and persists the override in
  local storage. Reset returns to the preset.
- Messages drive transport (play/stop/record/rewind), selected-track
  volume/pan/send/filter, master volume/dim, slices and drum lanes. A live
  monitor shows the last CC/note, channel, value and device.
- A single shared Web MIDI service owns input handlers. Unmapped notes still
  play the sampler keyboard/selected slice for playing; mapped pads are handled
  by the preset action so a note never double-triggers the same slice, and
  note-off releases the matching voice.
- When Web MIDI or a device is unavailable, the UI says so instead of faking a
  connection.

## Agent/MCP surface

The 111-tool MCP server adds:

- `get_score`, `export_score`
- `get_video_state`, `set_video_sync`, `export_video_audio`
- `get_channel_layouts`, `export_multichannel`
- `list_loops`, `load_loop`
- `list_controller_presets`

All destructive/creative commands route through the running UI and fail closed
with `FEATURE_UNAVAILABLE` when the required state (for example a loaded video)
does not exist. `get_channel_layouts` states the Atmos limitation in its
payload.

## Tests

- `src/notation/notation.test.ts` — key spelling, duration decomposition, SMF
  round-trip (notes/key/meter/markers/tempo map), score layout, SVG,
  MusicXML, editor operations and sampler-part apply guard.
- `src/video/video.test.ts` — frame rates/drop-frame timecode, fixed-BPM and
  tempo-map mapping, drift planning, sync engine, session sanitising and the
  BWF/CSV/JSON delivery package.
- `src/audio/multichannelWav.test.ts` — masks, extensible/float encoding,
  decode round-trip, ambisonic encode/decode, up/downmix and `bext` coding
  history.
- `src/library/loopLibrary.test.ts` and
  `src/library/loopLibrary.persistence.test.ts` — metadata inference, filtering
  and real IndexedDB import/update/delete/dedupe.
- `src/midi/controllerPresets.test.ts` — parsing, learn, scaling, presets and
  settings persistence.
- `tests/pro-extras.test.tsx` and `scripts/test-pro-ui.mjs` — SSR and headless
  browser smoke coverage of the Score and Pro workspaces, including real layout
  styles.
