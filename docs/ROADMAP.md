# Roadmap

CrateLab 1.0 ships the complete local production loop: sample, arrange, mix,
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
- 126-asset original sample library with a full browser and imports.
- Command palette, onboarding, help, shortcuts, tips, templates and
  accessibility options.
- 104-tool MCP server, project validation, benchmark and licence audit.
- Pre-master performance render cache, ready map, track freeze and versioned
  named sessions with legacy IndexedDB migration.
- Score/notation editor with MIDI + MusicXML round-trip, frame-accurate local
  video sync and audio-for-video delivery, multichannel/surround and open AmbiX
  ambisonic WAV export, local loop library and Web MIDI controller presets.

## Next

- Windows and macOS capture backends.
- Optional FLAC/MP3 delivery with a bundled encoder.
- Audio warp and time-stretch that is phase-vocoder safe.
- A plugin bridge for WAM/VST-style instruments.
- Mobile and tablet layouts.
- AI stem remixing and bassline generation inside the DAW.

## Non-goals

- Bundling commercial sample packs or Spotify-captured audio.
- Shipping the Les Fleurs demo as redistributable content.
- Opening the local hub to a network interface.
- Dolby Atmos object authoring, RMU rendering or certification/encoding.
- Cloud collaboration, accounts and hosted sample marketplaces.
