# CrateLab Agent / MCP & QA Workstream

Status: implemented on the `wt-daw-agentqa` worktree (workstream F in
[`DAW-ROADMAP.md`](DAW-ROADMAP.md#5-parallel-workstreams)).

This document is the operator checklist for everything the agent/MCP and QA
workstream owns: the 64-tool MCP server, the parity/capability contract, the
zero-dependency test suite, benchmarks, licence audit and the parts of QA that
still need a live Spotify/Chromium session.

---

## 1. What ships

| Area | Tools / files |
|---|---|
| Capability & project introspection | `get_capabilities`, `get_project_summary`, `get_runtime_stats`, `validate_project` |
| Sample catalogue | `list_sample_packs`, `search_samples`, `get_sample_info`, `load_sample` |
| Multi-sample clips | `assign_sample_to_track`, `add_sample_clip` (capability-gated) |
| MIDI | `export_midi`, `import_midi` + `src/midi/smf.ts` |
| Automation & markers | `set_automation`, `get_automation`, `add_marker`, `list_markers`, `remove_marker` |
| Mixer / stems | `set_channel_strip`, `get_mix_report`, `export_stems` (capability-gated) |
| Templates | `list_templates`, `apply_template` |
| Protocol hardening | schema validation, `INVALID_ARGUMENT`, `UNKNOWN_TOOL`, `TIMEOUT`, `target` routing, structured error passthrough |
| QA | `npm test`, `npm run bench`, `npm run audit:licenses` |

The server reports version **2.1.0** and advertises the live tool list at
`cratelab://tool-catalog`. `initialize.instructions`, `cratelab://agent-guide`
and `.agents/skills/cratelab-producer/SKILL.md` are generated/updated together
with the tools.

---

## 2. Commands

```bash
npm test                    # unit + integration + build smoke
npm run typecheck           # tsc --noEmit
npm run build               # all distributables
npm run bench               # full benchmark
npm run bench -- --quick    # fast benchmark
npm run bench -- --json     # machine-readable report
npm run bench -- --assert   # exit 1 on budget regressions
npm run audit:licenses      # licence/provenance audit
npm run audit:licenses -- --strict   # warnings become failures
npm run verify              # typecheck + tests + strict audit + benchmark budgets
npm run test:coverage       # Node experimental coverage
```

`npm test` bundles `tests/**/*.test.ts` with the existing esbuild devDependency
and runs everything with Node's built-in test runner. No test framework or
runtime dependency is installed.

---

## 3. Test matrix

| File | Covers |
|---|---|
| `tests/unit/timing.test.ts` | bar/beat clamps, BPM↔seconds, quantize grids, loop bounds, loop wrap mapping, swing (odd 16ths), MOD wave/custom curve evaluation, transport re-export parity |
| `tests/unit/master-and-wav.test.ts` | 16-bit WAV RIFF header, interleaving, DC/clipping fixtures, master DC-blocker + limiter spec, live/offline master-chain drift guard, fresh-context runtime census |
| `tests/unit/bounce-smoke.test.ts` | executes the real offline bounce against a minimal Web Audio mock: master chain, sampler voice scheduling, valid WAV output, silent empty arrangement |
| `tests/unit/smf.test.ts` | SMF encode/decode round-trip, tempo/time signature, running status, note-on-vel-0, malformed/truncated/SMPTE files, base64, arrangement→SMF, SMF→synth/drums |
| `tests/unit/catalog-validation.test.ts` | catalogue uniqueness/licences, search ranking/filters/limits, kit lanes, bundled-file declarations, templates, capability flags, structured errors, project validation errors/warnings |
| `tests/unit/slicer.test.ts` | keyboard layouts, equal/BPM slicing bounds, stable ordinals, drum presets |
| `tests/unit/persistence.test.ts` | autosave mirror round-trip + audio stripping, corrupt/legacy sessions, per-track projects, user FX chains, IndexedDB-unavailable failure modes, JSON losslessness |
| `tests/unit/indexeddb-persistence.test.ts` | real IndexedDB path against an in-memory mock: save/load/list/delete, audio+marker round-trip, stale-write guard, quota failure, unopenable DB |
| `tests/integration/mcp-parity.test.mjs` | spawns the stdio server; initialize/tools/resources/prompts; schema well-formedness; exact tool↔AppShell handler parity; argument validation; unknown tools; `FEATURE_UNAVAILABLE` passthrough; `target` routing; missing UI; timeout; malformed stdin |
| `tests/integration/build-smoke.test.mjs` | runs the real build; verifies app/extension/popout/hub/MCP artefacts, manifest, server syntax, tool count in the dist copy, zero runtime dependencies |

### Parity contract

`tests/integration/mcp-parity.test.mjs` extracts `TOOLS[].name` from
`src/mcp/cratelab-mcp-server.mjs` and every `case "..."` in the AppShell agent
handler, then asserts:

- equal counts and equal sets (no tool without handler, no handler without tool);
- no duplicate case labels (a duplicate would silently shadow a handler);
- every tool has a description, object schema and valid `required` keys;
- enums are non-empty and numeric bounds are declared where present;
- capability-gated handlers call `featureUnavailable(...)`;
- `agentBridge.ts` forwards `code`, `feature`, `hint` and `details`.

Add a tool in both places or the suite fails.

### Integration tests that skip gracefully

Feature-level integration is written against `get_capabilities` and
`FEATURE_UNAVAILABLE`: when another workstream (library, multi-sample,
arrangement, mixer) is not merged, the capability assertions and structured
error tests still pass. When a gated handler is replaced by a real
implementation, update:

1. `AGENT_CAPABILITIES` in `src/agent/capabilities.ts`;
2. the fallback test/description in `src/mcp/cratelab-mcp-server.mjs`;
3. the handler's capability branch in `src/ui/AppShell.tsx`;
4. the capability-gated assertion set in the parity test.

---

## 4. Benchmarks & budgets

`npm run bench` measures the pure layers that agents and the DAW depend on,
plus Node event-loop idle latency and memory. Real Web Audio work is reported
as **unavailable** rather than approximated.

| Metric | Budget | Latest (quick, Node 26) |
|---|---|---|
| scheduling math (200k ops) | < 1500 ms | ~23 ms full / ~4.6 ms quick |
| scheduling grid (4000 iterations) | < 1500 ms | ~54 ms full / ~11 ms quick |
| bounce voice plan (20 bars, 8 tracks) | < 1000 ms | ~10 ms full (448 voices) |
| SMF encode+parse (2000 notes) | < 500 ms | ~2.6 ms |
| WAV encode 60 s stereo | < 2000 ms | ~66 ms (165 MB/s) |
| project validation | < 50 ms/run | ~0.014 ms |
| persistence JSON round-trip | < 20 ms/run | ~0.07 ms |
| Node idle p95 lag | < 50 ms | ~4 ms |
| heap used | < 512 MB | ~7 MB |

Run the full benchmark for release qualification and record the numbers in the
changelog. `--assert` is intended for CI/release gates.

### Measurements that require the real renderer

These are **not** faked in Node; run them manually in Spotify Desktop or the
popout with DevTools:

1. **Idle CPU** — mount CrateLab, play nothing, 60 s DevTools Performance trace.
   Budget: < 5% average on the reference machine, no long tasks.
2. **Playback CPU** — 8-track arrangement, 16 bars, Fusion bus + NovaSynth:
   no dropped frames in the Performance monitor and no audio glitches.
3. **Bounce time** — 20-bar song via `bounce_beat_wav`: < 1.5× song duration (the benchmark's `bounce.voice-plan` covers scheduling overhead only).
4. **Audio node count** — Chrome DevTools → WebAudio panel; ensure voices and
   per-track buses are disposed after stop/seek (node count returns to baseline).
5. **Memory** — Chrome memory heap snapshot before/after 10 play/stop cycles;
   no unbounded growth.

---

## 5. Regression checklist

Run before merging any workstream or releasing:

- [ ] `npx tsc --noEmit` clean.
- [ ] `npm run build` clean; app, extension, popout, Hub and MCP server present.
- [ ] `npm test` green (currently 79 tests).
- [ ] `npm run audit:licenses` PASS; no undeclared audio.
- [ ] `npm run bench -- --assert` PASS.
- [ ] `tools/list` count matches AppShell cases and `cratelab://tool-catalog`.
- [ ] `get_capabilities` still describes the build honestly.
- [ ] Every gated tool returns `FEATURE_UNAVAILABLE` with `feature` + `hint` and
      leaves project state untouched.
- [ ] MIDI round-trip: synth/drum export → import keeps note count and tempo.
- [ ] Markers/automation survive named session save/load and autosave reload.
- [ ] Session restore keeps audio, arrangement, FX buses, controllers, markers.
- [ ] `validate_project` is clean (or only expected warnings) for template output.
- [ ] Live vs bounce parity spot-check: master chain, mute/solo, swing, loop.
- [ ] Manual renderer checks from §4 recorded.

---

## 6. Known limitations / remaining risks

| Risk | Status / mitigation |
|---|---|
| Full library browser and per-track/per-clip samples not merged | Capability-gated; tests expect `FEATURE_UNAVAILABLE`; merge notes in §3 |
| Drawn automation lanes not merged | MOD controllers ship; `points[]` is rejected with a hint |
| Per-channel EQ/compressor strips and stem export not merged | `set_channel_strip` reports `unsupported`; `export_stems` is gated; use master bounce |
| Real UI idle/playback CPU cannot run headless | Manual DevTools checklist in §4 |
| Demo MP3 derives from Spotify-captured audio | Marked `documentation-demo`, `redistributable:false`; audit warns; not in sample packs |
| Drum-kit WAV provenance lives on the local install | Marked `user-import`; audit notes that kits must never be bundled/redistributed |
| Hub/UI must be open for stateful tools | MCP returns a clear missing-UI error; `get_studio_state` reports `uiConnected` |
| `max 32 bars` / 4/4 only | Validated and documented; no silent truncation |
| AppShell remains a large render surface | Out of scope for this workstream; transport meters already throttled |

---

## 7. Licence policy enforced by the audit

Only `CC0-1.0`, `public-domain`, `original` and `user-import` are valid asset
licences. `documentation-demo` is allowed only for non-redistributable
documentation audio. Every repo audio file must be declared in
`src/agent/builtin-library.json`. See [`AUDIO-LICENSES.md`](AUDIO-LICENSES.md).
