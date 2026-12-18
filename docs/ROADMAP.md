# Roadmap

DAWgify 1.0 ships the complete local production loop: sample, arrange, mix,
deliver and agent control inside Spotify Desktop.

## Shipped in 1.0

- Spotify capture, vocal isolation and hardware-style slicing.
- Multi-sample tracks and timeline clips with live/offline parity.
- NovaSynth, six drum kits and custom kit import.
- MIDI import/export, piano roll, drawn automation and markers.
- Mix console with EQ3, compressor, sidechain, sends, master chain, LUFS
  metering and A/B snapshots.
- Fusion node FX, multiple FX buses and MOD controllers.
- WAV master, range and stem delivery.
- 126-asset sample library (original synthesis plus accepted CC0/CC BY real
  recordings) with a full browser and imports.
- Command palette, onboarding, help, shortcuts, tips, templates and
  accessibility options.
- 111-tool MCP server, project validation, benchmark and licence audit.
- Pre-master performance render cache, ready map, track freeze and versioned
  named sessions with legacy IndexedDB migration.
- Score/notation editor with MIDI + MusicXML round-trip, frame-accurate local
  video sync and audio-for-video delivery, multichannel/surround and open AmbiX
  ambisonic WAV export, local loop library and Web MIDI controller presets.
- Sampler mapping/granular mode, non-destructive WSOLA/phase-vocoder tools,
  patterns/scenes, group buses/VCAs/routing matrix and PDC, composition/groove
  tools, automation recording/clips/macros/modulation, dynamics and creative FX,
  wavetable/granular/FM instruments with real CC0 content, MIDI CC learn/MPE/
  clock, sample intelligence and collection tools, WAV/FLAC/Opus/AAC delivery,
  take lanes/comping/folders/crossfades and variable-BPM tempo maps.

## Next

- Windows and macOS capture backends.
- Optional MP3 delivery only if a licence-compatible in-browser encoder is
  vendored (LAME is LGPL and is not currently bundled).
- Automatic audio warp of clips to the global tempo map (offline time-stretch
  tools and tempo-aware beat events already ship).
- A plugin bridge for WAM/VST-style instruments.
- Mobile and tablet layouts.
- AI stem remixing and bassline generation inside the DAW.

## Non-goals

- Bundling commercial sample packs or Spotify-captured audio.
- Shipping the Les Fleurs demo as redistributable content.
- Opening the local hub to a network interface.
- Dolby Atmos object authoring, RMU rendering or certification/encoding.
- Cloud collaboration, accounts and hosted sample marketplaces.
