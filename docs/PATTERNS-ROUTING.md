# Patterns, scenes and routing

Status: implemented on the Spotify-native Web Audio engine. No Rust/native
backend, plugin host or driver-level I/O is involved.

## Patterns and clips

- Each track owns a `patterns` library of named, coloured patterns.
  `src/patterns/model.ts` is the pure editing model (create/duplicate/rename/
  remove, content capture, clip validation) used by the UI, MCP and migration.
- `patternClips` place a pattern on the arrangement with `startBeat`, `endBeat`,
  `loop`, `gain`, `velocityScale`, `transposeSemitones` and optional clip-local
  automation. A track with any pattern clip plays patterns instead of its legacy
  `events`/`drumGrid`/`synthSteps` timeline.
- `src/patterns/schedule.ts` is the single hit scheduler. It resolves pattern
  loops, clip overrides, launcher slots and pattern automation, and is shared by
  live playback, render cache, stems, bounces and tests.
- Pattern automation overrides the matching track automation parameter while
  its clip or launcher slot is sounding.

## Scenes and launcher

- `launcher.scenes` is a track × scene slot grid. `quantizeBeats` controls the
  launch/stop boundary; follow actions advance after N bars.
- Launch boundaries are computed in beats, then converted through the tempo
  schedule, so quantized launches stay on the musical grid under ramp/step tempo
  maps.
- Performance mode plays only active launcher slots. Outside performance mode an
  active slot overrides that track's arrangement clip; other tracks keep playing
  their arrangement. Cached performance playback is bypassed while a launcher
  slot is active because the cache is one pre-mixed buffer.
- `launcherPerformance` records the launches/stops that actually fired. Offline
  bounces and stems replay it with the same pure scheduler, so a performance
  renders exactly as heard (including tempo-map timing).
- Scene capture snapshots the launcher grid at the playhead.

## Routing, groups, VCAs and PDC

- `mix.routing` contains `groups`, `vcas`, matrix `connections` and drum
  `laneConnections`. `src/audio/routing.ts` normalizes the graph, rejects group
  cycles, resolves effective gains/taps, propagates mute/solo through VCAs and
  parent buses, and computes delay compensation.
- A source with no explicit matrix connections keeps the legacy unity master
  route. A zero-gain explicit cell deliberately silences that path.
- Group buses have a first-class channel strip (trim/EQ/comp/sends/latency) and
  can feed master or another group. Group stems include tracks and multi-out
  lanes that reach the group through any nested path.
- `ChannelStrip.latencySamples` declares insert/process latency. The resolver
  pads every shorter serial, parallel and nested path so all arrivals at the
  master are sample-aligned. Live playback and offline bounces use the same
  resolved delays.
- Drum multi-out lane connections bypass the instrument fader and feed their
  matrix destination with the lane gain and PDC delay. They are output paths for
  solo/mute propagation and group-stem membership.

## Persistence and compatibility

- Patterns, clips, scenes, launcher settings, groups, VCAs, matrix and lane
  connections live in normal session/project JSON. Older sessions without them
  load unchanged; legacy timelines keep playing until a pattern clip is added.
- The session migration snapshots legacy content into "Pattern 1" only for tracks
  that have no pattern library. Library-only tracks deliberately keep their
  legacy timeline authoritative.
- Performance render fingerprints include pattern clips and routing state.
  Group faders/strips/topology are baked into a pre-master performance cache, so
  editing them invalidates cached sections rather than leaving stale routing
  audio. Track freezes stay pre-routing, so fader/pan/group changes remain live.

## Tests

- `src/patterns/*.test.ts` — model, migration, scheduler and launcher math.
- `src/audio/routing.test.ts` — matrix normalization, nested groups, VCA/mute/
  solo propagation, PDC, multi-out lane delays, snapshots.
- `tests/unit/pattern-render.test.ts` — offline pattern hit timing and swing.
- `tests/render-harness.ts` — real OfflineAudioContext checks for pattern clips,
  scene launch through a tempo map, nested groups, group stems, multi-out lanes
  and live-vs-offline PDC.
- `tests/pattern-ui.test.tsx`, `scripts/test-patterns-ui.mjs` and
  `scripts/test-routing-ui.mjs` — workspace, launcher, group strip, VCA, matrix
  and drum multi-out UI flows.
