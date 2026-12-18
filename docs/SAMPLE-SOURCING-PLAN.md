# Real-sample replacement plan

Goal: replace the DAWgify Core pack's synthetic/procedurally generated recordings
with real royalty-free, public-domain, CC0 or attribution-only (CC-BY) recordings
wherever a real recording is the natural choice. Keep synthesis only where the
sound is inherently synthetic.

## Licence policy

Allowed:

- CC0 1.0 / Public Domain.
- CC-BY 3.0 or 4.0 when attribution is recorded in the manifest and NOTICE.
- Explicit royalty-free licences that **permit redistribution of the raw sample
  files** in an open-source repository and in a bundled application, including
  commercial use.

Not allowed:

- NC, ND or SA-only material unless separately cleared.
- “Royalty-free for music” packs whose EULA forbids redistribution as samples.
- Spotify captures, commercial sample packs, demo recordings, or anything whose
  licence cannot be evidenced.
- Synthetic stand-ins presented as recordings.

Every accepted file needs: source URL, author, licence name + URL, attribution
text, commercial-use permission, redistribution permission, modifications,
SHA-256, sample rate, bit depth, channels, duration, musical key/root/BPM (where
applicable), and the target DAWgify asset id.

## Keep synthetic (inherently electronic)

- 808/sub/sine basses and synthetic basses: `sub-f1`, `reese-g1`, `fm-bass-e1`,
  `acid-g1`, `moog-f1`, `rubber-d1`, `wobble-a1`, `pluck-bass-c2`, `sine-808-a1`.
- Synth pads/leads: `juno-pad-c3`, `warm-pad-c3`, `dark-pad-d2`,
  `shimmer-pad-c4`, `saw-stab-c3`, `square-lead-a3`, `fm-glass-c5`,
  `detuned-lead-f3`, `synth-brass-c3`.
- Synthetic FX where the effect is electronic by definition: risers,
  downlifters, sub drops, glitches, sparkles, tape stop, synthetic drones.
- `core.fx.heartbeat`: kept as a synthetic sub-rhythm effect (product decision;
  a real body recording is less usable as a musical pulse).
- `core.instruments.sine-bell-c6`: a pure sine bell is inherently synthetic.
- `core.fx.shutter-click`: blocked pending a direct, verifiable CC0/CC BY field
  recording; the generated click stays in the pack until then.

## Replace with real recordings

- Acoustic/organic drum kits and percussion; 808/909 kits may remain synthetic
  because those machines are synthesizers, but real CC0 machine samples are
  welcome if provenance is clear.
- Upright bass, Rhodes, Wurlitzer, organ, celesta, mallet, music box, glass
  bell, kalimba, marimba, harp, koto, nylon/muted/slide guitar, pizzicato.
- Choir and string ensembles/pads, trumpet, horn, brass ensemble.
- Real vocal oohs/aahs/hums/hooks/stacked harmonies.
- Loops that represent performed music: drum loops, chord loops, bass loops,
  plucked melody, vocal chop loops, ambient string/pad loops.
- Natural/field-recording FX: vinyl crackle, reversed cymbal, impacts, whooshes,
  room textures, real drones.

## Output layout

```
samples/incoming/<workstream>/
  manifest.json          # one row per candidate file
  audio/                 # 48 kHz WAV, normalised only when documented
  licenses/              # licence text/evidence snapshots
  README.md              # source and replacement notes
```

## Integration

After audit, generate `src/library/packs/core/generated.ts` from accepted files,
update the manifest/licence register, regenerate waveform peaks/durations and
replace only the mapped source assets. Keep asset ids stable where possible so
saved sessions continue to resolve the same instruments/slices.
