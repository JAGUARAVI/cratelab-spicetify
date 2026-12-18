import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import readline from "node:readline";
import { spawn } from "node:child_process";

const root = process.cwd();
const serverPath = path.join(root, "src/mcp/cratelab-mcp-server.mjs");
const appShellPath = path.join(root, "src/ui/AppShell.tsx");

// ---------- helpers ---------------------------------------------------------

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => resolve(body));
  });
}

function startFakeHub() {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (url.pathname === "/agent/state" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ uiConnected: true, bpm: 96, capabilities: { midiExport: { available: true } } }));
      return;
    }
    if (url.pathname === "/agent/command" && req.method === "POST") {
      const raw = await readBody(req);
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      calls.push(body);
      if (body.args && body.args.simulateNoUi) {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "No CrateLab UI is currently connected." }));
        return;
      }
      if (body.action === "export_project_json") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            filename: "test.cratelab.json",
            projectJson: '{"schemaVersion":4,"tracks":[]}',
            bytes: 31,
            assets: 0,
            embeddedAudio: false,
          })
        );
        return;
      }
      if (body.action === "export_stems") {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            code: "FEATURE_UNAVAILABLE",
            feature: "Stem export",
            hint: "Use bounce_beat_wav",
            details: { capability: "stems" },
            error: "Stem export is not available in this build.",
          })
        );
        return;
      }
      if (body.args && body.args.simulateTimeout) {
        // Intentionally never respond; MCP server's AbortController must fire.
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          echo: body.action,
          args: body.args,
          routedTarget: body.target || null,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end("not found");
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, calls, port: server.address().port });
    });
  });
}

function startMcpServer(hubUrl) {
  const child = spawn(process.execPath, [serverPath], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, CRATELAB_HUB_URL: hubUrl },
  });
  const waiters = new Map();
  let nextId = 1;
  let stderr = "";
  child.stderr.on("data", (d) => (stderr += d.toString()));
  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && waiters.has(msg.id)) {
      const { resolve, reject, timer } = waiters.get(msg.id);
      waiters.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message || "JSON-RPC error"));
      else resolve(msg.result);
    }
  });
  return {
    child,
    stderr: () => stderr,
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    rpc(method, params, timeout = 8000) {
      const id = nextId++;
      const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`RPC timeout: ${method}`));
        }, timeout);
        waiters.set(id, { resolve, reject, timer });
        child.stdin.write(`${payload}\n`);
      });
    },
    raw(line) {
      child.stdin.write(`${line}\n`);
    },
    stop() {
      rl.close();
      child.kill();
      return new Promise((resolve) => child.once("exit", resolve));
    },
  };
}

function extractTools() {
  const src = fs.readFileSync(serverPath, "utf8");
  const start = src.indexOf("const TOOLS = [");
  const end = src.indexOf("\n];", start);
  return [...src.slice(start, end).matchAll(/\n    name: "([^"]+)"/g)].map((m) => m[1]);
}

function extractHandlers() {
  const src = fs.readFileSync(appShellPath, "utf8");
  return [...src.matchAll(/\n          case "([^"]+)":/g)].map((m) => m[1]);
}

// ---------- shared fixtures ------------------------------------------------

let hub;
let mcp;
const BASELINE_TOOLS = [
  "get_studio_state",
  "search_spotify",
  "play_spotify_track",
  "control_spotify_playback",
  "get_spotify_track_sections",
  "sync_spotify_track",
  "capture_spotify_audio",
  "load_demo_sample",
  "analyze_slices",
  "listen_and_analyze",
  "auto_slice",
  "edit_slice",
  "batch_edit_slices",
  "set_playback_speed",
  "trigger_slice",
  "play_sequence",
  "stop_audio",
  "add_daw_track",
  "update_daw_track",
  "remove_daw_track",
  "set_arrangement",
  "set_drum_pattern",
  "set_synth_pattern",
  "set_groove",
  "bounce_beat_wav",
  "export_slice_wav",
  "isolate_stems",
  "load_drum_kit",
  "toggle_live_fx",
  "apply_fx_preset",
  "add_fx_node",
  "update_fx_node",
  "remove_fx_node",
  "select_fx_bus",
  "update_fx_bus",
  "add_fx_bus",
  "remove_fx_bus",
  "add_mod_controller",
  "update_mod_controller",
  "remove_mod_controller",
  "connect_fx_nodes",
  "set_tab",
];

const NEW_TOOLS = [
  "get_capabilities",
  "get_runtime_stats",
  "get_project_summary",
  "validate_project",
  "list_sample_packs",
  "search_samples",
  "get_sample_info",
  "load_sample",
  "assign_sample_to_track",
  "add_sample_clip",
  "export_midi",
  "import_midi",
  "set_automation",
  "get_automation",
  "add_marker",
  "list_markers",
  "remove_marker",
  "set_channel_strip",
  "get_mix_report",
  "export_stems",
  "list_templates",
  "apply_template",
  "list_saved_sessions",
  "save_named_session",
  "load_named_session",
  "delete_named_session",
  "export_project_json",
  "load_project_json",
  "select_track",
  "get_render_status",
  "render_performance_mix",
  "set_playback_mode",
  "clear_render_cache",
  "freeze_track",
  "unfreeze_track",
  "set_automation_mode",
  "set_automation_clip",
  "create_macro",
  "set_macro",
  "remove_macro",
  "set_mod_route",
  "remove_mod_route",
  "link_parameter",
  "remove_parameter_link",
  "get_chord_track",
  "set_chord_track",
  "generate_chords",
  "detect_chords",
  "save_chord_set",
  "arpeggiate",
  "strum_notes",
  "note_repeat",
  "quantize_notes",
  "humanize_notes",
  "set_note_expression",
  "fit_notes_to_scale",
  "extract_groove",
  "apply_groove",
  "list_grooves",
  "set_drum_dynamics",
  "get_score",
  "export_score",
  "get_channel_layouts",
  "export_multichannel",
  "get_video_state",
  "set_video_sync",
  "export_video_audio",
  "list_loops",
  "load_loop",
  "list_controller_presets",
];

before(async () => {
  hub = await startFakeHub();
  mcp = startMcpServer(`http://127.0.0.1:${hub.port}`);
});

after(async () => {
  if (mcp) await mcp.stop();
  if (hub) await new Promise((resolve) => hub.server.close(resolve));
});

// ---------- protocol / schema tests ---------------------------------------

test("initialize advertises tools/resources/prompts and capability guidance", async () => {
  const result = await mcp.rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "cratelab-tests", version: "1.0.0" },
  });
  assert.equal(result.serverInfo.name, "cratelab-mcp");
  assert.equal(result.serverInfo.version, "2.1.0");
  assert.equal(result.protocolVersion, "2024-11-05");
  assert.deepEqual(Object.keys(result.capabilities).sort(), ["prompts", "resources", "tools"]);
  assert.match(result.instructions, /get_capabilities/);
  assert.match(result.instructions, /FEATURE_UNAVAILABLE/);
});

test("tools/list exposes the full deterministic, well-formed catalog", async () => {
  const { tools } = await mcp.rpc("tools/list", {});
  assert.equal(tools.length, extractTools().length);
  assert.deepEqual(tools.map((t) => t.name), extractTools());
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
  for (const tool of tools) {
    assert.match(tool.name, /^[a-z][a-z0-9_]*$/);
    assert.ok(tool.description && tool.description.length >= 20, `${tool.name} description`);
    assert.equal(tool.inputSchema.type, "object");
    assert.equal(typeof tool.inputSchema.properties, "object");
    for (const required of tool.inputSchema.required || []) {
      assert.ok(required in tool.inputSchema.properties, `${tool.name}.${required} must exist in properties`);
    }
    for (const [key, prop] of Object.entries(tool.inputSchema.properties)) {
      assert.ok(prop && typeof prop === "object", `${tool.name}.${key} schema`);
      if (prop.enum) assert.ok(Array.isArray(prop.enum) && prop.enum.length > 0, `${tool.name}.${key} enum`);
      if (prop.type === "number" || prop.type === "integer") {
        assert.equal(typeof prop.minimum === "number" || typeof prop.minimum === "undefined", true);
      }
    }
  }
  for (const name of NEW_TOOLS) assert.ok(tools.some((t) => t.name === name), `missing ${name}`);
  for (const name of BASELINE_TOOLS) {
    assert.ok(tools.some((t) => t.name === name), `existing tool removed: ${name}`);
  }
  for (const name of [...BASELINE_TOOLS, ...NEW_TOOLS]) {
    assert.ok(tools.some((t) => t.name === name), `missing catalog tool ${name}`);
  }
});

test("MCP tool list and AppShell handlers have exact parity", () => {
  const tools = extractTools();
  const handlers = extractHandlers();
  assert.equal(handlers.length, tools.length, `handlers=${handlers.length} tools=${tools.length}`);
  assert.deepEqual(tools.filter((t) => !handlers.includes(t)), [], "tools without handlers");
  assert.deepEqual(handlers.filter((h) => !tools.includes(h)), [], "handlers without tools");
  assert.equal(new Set(handlers).size, handlers.length, "duplicate case labels would shadow handlers");
});

test("resources include the live tool catalog and agent guide", async () => {
  const { resources } = await mcp.rpc("resources/list", {});
  const uris = resources.map((r) => r.uri);
  for (const uri of ["cratelab://state", "cratelab://fx-catalog", "cratelab://agent-guide", "cratelab://tool-catalog"]) {
    assert.ok(uris.includes(uri), `missing ${uri}`);
  }
  const catalog = await mcp.rpc("resources/read", { uri: "cratelab://tool-catalog" });
  const parsed = JSON.parse(catalog.contents[0].text);
  assert.equal(parsed.count, extractTools().length);
  assert.equal(parsed.tools.length, extractTools().length);
  const guide = await mcp.rpc("resources/read", { uri: "cratelab://agent-guide" });
  assert.match(guide.contents[0].text, /FEATURE_UNAVAILABLE/);
  assert.match(guide.contents[0].text, /import_midi/);
  assert.match(guide.contents[0].text, /validate_project/);
  const state = await mcp.rpc("resources/read", { uri: "cratelab://state" });
  assert.equal(JSON.parse(state.contents[0].text).uiConnected, true);
});

test("prompts/list and prompts/get provide producer workflows", async () => {
  const { prompts } = await mcp.rpc("prompts/list", {});
  assert.deepEqual(prompts.map((p) => p.name).sort(), ["flip-spotify-track", "live-fx-remix"]);
  const prompt = await mcp.rpc("prompts/get", { name: "flip-spotify-track", arguments: { query: "Les Fleurs" } });
  assert.match(prompt.messages[0].content.text, /Les Fleurs/);
  await assert.rejects(
    mcp.rpc("prompts/get", { name: "missing-prompt" }),
    /Unknown prompt/
  );
});

test("malformed JSON on stdin does not kill the server", async () => {
  mcp.raw("{this is not json");
  const pong = await mcp.rpc("ping", {});
  assert.deepEqual(pong, {});
});

// ---------- argument validation edge cases --------------------------------

test("invalid arguments fail fast with INVALID_ARGUMENT and never reach the UI", async () => {
  const before = hub.calls.length;
  const cases = [
    { name: "set_tab", arguments: { tab: "nowhere" }, field: /tab/ },
    { name: "search_samples", arguments: { limit: "lots" }, field: /limit/ },
    { name: "load_sample", arguments: { sampleId: "x", lane: "bogus" }, field: /lane/ },
    { name: "add_marker", arguments: { name: "x", beat: -1 }, field: /beat/ },
  ];
  for (const item of cases) {
    const result = await mcp.rpc("tools/call", { name: item.name, arguments: item.arguments });
    assert.equal(result.isError, true, `${item.name} rejects invalid args`);
    const payload = JSON.parse(result.content[0].text);
    assert.equal(payload.code, "INVALID_ARGUMENT", `${item.name} code`);
    assert.match(payload.error, item.field, `${item.name} names the bad field`);
  }

  assert.equal(hub.calls.length, before, "validation must short-circuit before the hub");
});

test("unknown tools return UNKNOWN_TOOL without a hub round-trip", async () => {
  const before = hub.calls.length;
  const result = await mcp.rpc("tools/call", { name: "definitely_not_a_tool", arguments: {} });
  assert.equal(result.isError, true);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.code, "UNKNOWN_TOOL");
  assert.equal(hub.calls.length, before);
});

// ---------- hub integration edge cases ------------------------------------

test("structured FEATURE_UNAVAILABLE errors survive the hub boundary", async () => {
  const result = await mcp.rpc("tools/call", { name: "export_stems", arguments: { format: "wav24" } });
  assert.equal(result.isError, true);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.ok, false);
  assert.equal(payload.code, "FEATURE_UNAVAILABLE");
  assert.equal(payload.feature, "Stem export");
  assert.equal(payload.hint, "Use bounce_beat_wav");
  assert.deepEqual(payload.details, { capability: "stems" });
});

test("target routing is forwarded as a control field, not as feature args", async () => {
  const before = hub.calls.length;
  const result = await mcp.rpc("tools/call", {
    name: "get_project_summary",
    arguments: { target: "web" },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls.length, before + 1);
  const call = hub.calls[hub.calls.length - 1];
  assert.equal(call.target, "web");
  assert.equal(call.action, "get_project_summary");
  assert.equal("target" in call.args, false);
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.routedTarget, "web");
});

test("listen_and_analyze keeps its feature target argument (not confused with routing)", async () => {
  const before = hub.calls.length;
  const result = await mcp.rpc("tools/call", {
    name: "listen_and_analyze",
    arguments: { target: "sample", saveWav: false },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls.length, before + 1);
  const call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "listen_and_analyze");
  assert.equal(call.args.target, "sample");
  assert.equal(call.args.saveWav, false);
});

test("no-connected-UI errors are surfaced as a tool error, not a crash", async () => {
  const result = await mcp.rpc("tools/call", {
    name: "stop_audio",
    arguments: { simulateNoUi: true },
  });
  assert.equal(result.isError, true);
  const payload = JSON.parse(result.content[0].text);
  assert.match(payload.error, /No CrateLab UI/);
  const pong = await mcp.rpc("ping", {});
  assert.deepEqual(pong, {});
});

test("wedged hub commands abort with a TIMEOUT error instead of hanging", async () => {
  const slowWithCap = spawn(process.execPath, [serverPath], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, CRATELAB_HUB_URL: `http://127.0.0.1:${hub.port}`, CRATELAB_MCP_TIMEOUT_MS: "500" },
  });
  // Reuse the same JSON-RPC plumbing as startMcpServer, but on our capped child.
  const rl = readline.createInterface({ input: slowWithCap.stdout, crlfDelay: Infinity });
  const waiters = new Map();
  let nextId = 1;
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.id !== undefined && waiters.has(msg.id)) {
      const { resolve, timer } = waiters.get(msg.id);
      waiters.delete(msg.id);
      clearTimeout(timer);
      resolve(msg.result);
    }
  });
  const rpc = (method, params) => {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout test RPC timeout")), 10000);
      waiters.set(id, { resolve, timer });
      slowWithCap.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  };
  try {
    const result = await rpc("tools/call", { name: "get_studio_state", arguments: { simulateTimeout: true } });
    assert.equal(result.isError, true);
    const payload = JSON.parse(result.content[0].text);
    assert.equal(payload.code, "TIMEOUT");
    assert.match(payload.error, /timed out/);
  } finally {
    rl.close();
    slowWithCap.kill();
    await new Promise((resolve) => slowWithCap.once("exit", resolve));
  }
});

test("automation recording, clip, macro and modulation tools forward correctly", async () => {
  let result = await mcp.rpc("tools/call", {
    name: "set_automation_mode",
    arguments: { mode: "touch" },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "set_automation_mode");
  assert.equal(hub.calls[hub.calls.length - 1].args.mode, "touch");

  result = await mcp.rpc("tools/call", {
    name: "set_automation_mode",
    arguments: { mode: "bogus" },
  });
  assert.equal(result.isError, true);

  result = await mcp.rpc("tools/call", {
    name: "set_automation_clip",
    arguments: {
      trackId: "trk-synth-1",
      param: "volume",
      startBeat: 4,
      lengthBeats: 4,
      repeats: 2,
      points: [
        { beat: 0, value: 0.2, curve: "linear" },
        { beat: 4, value: 1, curve: "ease" },
      ],
    },
  });
  assert.equal(result.isError, false);
  const clipCall = hub.calls[hub.calls.length - 1];
  assert.equal(clipCall.action, "set_automation_clip");
  assert.equal(clipCall.args.repeats, 2);
  assert.equal(clipCall.args.points.length, 2);

  result = await mcp.rpc("tools/call", {
    name: "create_macro",
    arguments: { name: "Tone", value: 0.4 },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.name, "Tone");

  result = await mcp.rpc("tools/call", {
    name: "set_macro",
    arguments: {
      name: "Tone",
      targets: [{ trackId: "trk-synth-1", param: "filterCutoff", min: 200, max: 6000, curve: "log" }],
    },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.targets[0].curve, "log");

  result = await mcp.rpc("tools/call", {
    name: "set_mod_route",
    arguments: {
      targetTrackId: "trk-synth-1",
      targetParam: "volume",
      source: { type: "lfo", wave: "pump", rateBeats: 4 },
      amount: 0.5,
      mode: "multiply",
    },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.mode, "multiply");

  result = await mcp.rpc("tools/call", {
    name: "link_parameter",
    arguments: {
      sourceTrackId: "trk-synth-1",
      sourceParam: "volume",
      targetTrackId: "trk-synth-1",
      targetParam: "send",
      amount: 0.3,
    },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.targetParam, "send");

  result = await mcp.rpc("tools/call", { name: "remove_mod_route", arguments: {} });
  assert.equal(result.isError, true);
  result = await mcp.rpc("tools/call", { name: "remove_parameter_link", arguments: {} });
  assert.equal(result.isError, true);
});

test("composition tools forward their parameters and validate required fields", async () => {
  let result = await mcp.rpc("tools/call", {
    name: "generate_chords",
    arguments: {
      progression: "jazz-251",
      key: "C",
      scale: "major",
      bars: 8,
      seventh: true,
      rhythm: "pulse",
      seed: "parity",
    },
  });
  assert.equal(result.isError, false);
  let call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "generate_chords");
  assert.equal(call.args.progression, "jazz-251");
  assert.equal(call.args.seed, "parity");

  result = await mcp.rpc("tools/call", {
    name: "generate_chords",
    arguments: { rhythm: "bogus" },
  });
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).code, "INVALID_ARGUMENT");

  result = await mcp.rpc("tools/call", {
    name: "apply_groove",
    arguments: {
      trackId: "trk-synth-1",
      template: {
        id: "inline",
        name: "Inline",
        sizeCells: 4,
        cells: [{ offsetSteps: 0.1, velocity: 0.8, hits: 1 }],
      },
      strength: 0.6,
    },
  });
  assert.equal(result.isError, false);
  call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "apply_groove");
  assert.equal(call.args.template.cells.length, 1);

  result = await mcp.rpc("tools/call", { name: "set_drum_dynamics", arguments: {} });
  assert.equal(result.isError, true);
  assert.equal(JSON.parse(result.content[0].text).code, "INVALID_ARGUMENT");

  result = await mcp.rpc("tools/call", {
    name: "set_drum_dynamics",
    arguments: { lane: "kick", step: 2, velocity: 0.4 },
  });
  assert.equal(result.isError, false);
  call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "set_drum_dynamics");
  assert.equal(call.args.lane, "kick");
  assert.equal(call.args.velocity, 0.4);
});

test("agent handlers implement multi-sample, stems and drawn automation for real", () => {
  const src = fs.readFileSync(appShellPath, "utf8");
  for (const tool of [
    "assign_sample_to_track",
    "add_sample_clip",
    "export_stems",
    "set_automation",
    "get_automation",
    "validate_project",
  ]) {
    assert.ok(src.indexOf(`case "${tool}"`) >= 0, `${tool} handler exists`);
  }
  const automation = src.slice(src.indexOf('case "set_automation"'), src.indexOf('case "get_automation"'));
  assert.match(automation, /points/);
  assert.doesNotMatch(automation, /featureUnavailable\(/);
});

test("the agent bridge serializes structured error fields to the hub", () => {
  const src = fs.readFileSync(path.join(root, "src/bridge/agentBridge.ts"), "utf8");
  for (const field of ["code", "feature", "hint", "details"]) {
    assert.match(src, new RegExp(`${field}: String\\(e\\.${field}\\)|\\{ ${field}:`), `bridge must forward ${field}`);
  }
  assert.match(src, /ok: false/);
});

test("state snapshots expose capabilities, catalogue metadata and markers", () => {
  const src = fs.readFileSync(appShellPath, "utf8");
  assert.match(src, /capabilities: AGENT_CAPABILITIES/);
  assert.match(src, /catalogVersion:/);
  assert.match(src, /markers: s\.markers/);
  assert.match(src, /markers: d\.markers/);
  assert.match(src, /getRuntimeStats\(\)/);
  assert.match(src, /sanitizeLoadedArrangement/);
  assert.match(src, /setMarkers\(sanitized\.markers\)/);
});


test("session, project-file, track selection and slice label tools forward correctly", async () => {
  const os = await import("node:os");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cratelab-mcp-test-"));
  const projectPath = path.join(tmpDir, "roundtrip.cratelab.json");
  const exportedPath = path.join(tmpDir, "exported.cratelab.json");
  try {
    // edit_slice forwards ordinal + keyBinding
    let result = await mcp.rpc("tools/call", {
      name: "edit_slice",
      arguments: { sliceIndex: 0, ordinal: 5, keyBinding: "z" },
    });
    assert.equal(result.isError, false);
    let call = hub.calls[hub.calls.length - 1];
    assert.equal(call.action, "edit_slice");
    assert.equal(call.args.ordinal, 5);
    assert.equal(call.args.keyBinding, "z");
    // invalid ordinal fails fast at schema validation
    const before = hub.calls.length;
    result = await mcp.rpc("tools/call", {
      name: "edit_slice",
      arguments: { sliceIndex: 0, ordinal: 0 },
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).code, "INVALID_ARGUMENT");
    assert.equal(hub.calls.length, before);

    // auto_slice forwards trackId
    result = await mcp.rpc("tools/call", {
      name: "auto_slice",
      arguments: { mode: "equal", count: 8, trackId: "trk-sampler-b" },
    });
    assert.equal(result.isError, false);
    call = hub.calls[hub.calls.length - 1];
    assert.equal(call.action, "auto_slice");
    assert.equal(call.args.trackId, "trk-sampler-b");

    // select_track forwards trackId
    result = await mcp.rpc("tools/call", { name: "select_track", arguments: { trackId: "trk-sampler-b" } });
    assert.equal(result.isError, false);
    call = hub.calls[hub.calls.length - 1];
    assert.equal(call.action, "select_track");
    assert.equal(call.args.trackId, "trk-sampler-b");

    // session save/load/list/delete forward names/ids
    result = await mcp.rpc("tools/call", { name: "save_named_session", arguments: { name: "Live Test" } });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].args.name, "Live Test");
    result = await mcp.rpc("tools/call", { name: "load_named_session", arguments: { name: "Live Test" } });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].args.name, "Live Test");
    result = await mcp.rpc("tools/call", {
      name: "load_named_session",
      arguments: { name: "Live Test", version: 2 },
    });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].args.version, 2);
    result = await mcp.rpc("tools/call", { name: "delete_named_session", arguments: { id: "sess-1" } });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].args.id, "sess-1");
    result = await mcp.rpc("tools/call", {
      name: "delete_named_session",
      arguments: { name: "Live Test", allVersions: true },
    });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].args.allVersions, true);
    result = await mcp.rpc("tools/call", { name: "list_saved_sessions", arguments: {} });
    assert.equal(result.isError, false);
    assert.equal(hub.calls[hub.calls.length - 1].action, "list_saved_sessions");

    // export_project_json writes to disk and suppresses projectJson by default
    result = await mcp.rpc("tools/call", {
      name: "export_project_json",
      arguments: { outputPath: exportedPath, includeAudio: false },
    });
    assert.equal(result.isError, false);
    const exportPayload = JSON.parse(result.content[0].text);
    assert.equal(exportPayload.outputPath, exportedPath);
    assert.equal("projectJson" in exportPayload, false);
    assert.equal(fs.readFileSync(exportedPath, "utf8"), '{"schemaVersion":4,"tracks":[]}');

    // load_project_json reads filePath and forwards JSON text (not the path)
    fs.writeFileSync(projectPath, '{"schemaVersion":4,"id":"x","tracks":[]}');
    result = await mcp.rpc("tools/call", {
      name: "load_project_json",
      arguments: { filePath: projectPath },
    });
    assert.equal(result.isError, false);
    call = hub.calls[hub.calls.length - 1];
    assert.equal(call.action, "load_project_json");
    assert.equal(call.args.json, '{"schemaVersion":4,"id":"x","tracks":[]}');
    assert.equal("filePath" in call.args, false);

    // unreadable path returns INVALID_ARGUMENT without hitting the hub
    const beforeBad = hub.calls.length;
    result = await mcp.rpc("tools/call", {
      name: "load_project_json",
      arguments: { filePath: path.join(tmpDir, "missing.json") },
    });
    assert.equal(result.isError, true);
    assert.equal(JSON.parse(result.content[0].text).code, "INVALID_ARGUMENT");
    assert.equal(hub.calls.length, beforeBad);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


test("render cache and track freeze tools validate, route and document their semantics", async () => {
  let before = hub.calls.length;
  let result = await mcp.rpc("tools/call", { name: "get_render_status", arguments: {} });
  assert.equal(result.isError, false);
  assert.equal(hub.calls.length, before + 1);
  assert.equal(hub.calls[hub.calls.length - 1].action, "get_render_status");

  result = await mcp.rpc("tools/call", {
    name: "render_performance_mix",
    arguments: { mode: "sections", quality: "draft", chunkBars: 2, wait: false },
  });
  assert.equal(result.isError, false);
  let call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "render_performance_mix");
  assert.deepEqual(call.args, { mode: "sections", quality: "draft", chunkBars: 2, wait: false });

  result = await mcp.rpc("tools/call", { name: "set_playback_mode", arguments: { mode: "performance" } });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "set_playback_mode");
  assert.equal(hub.calls[hub.calls.length - 1].args.mode, "performance");

  result = await mcp.rpc("tools/call", { name: "clear_render_cache", arguments: {} });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "clear_render_cache");

  result = await mcp.rpc("tools/call", {
    name: "freeze_track",
    arguments: { trackId: "trk-synth-1", quality: "studio", wait: true },
  });
  assert.equal(result.isError, false);
  call = hub.calls[hub.calls.length - 1];
  assert.equal(call.action, "freeze_track");
  assert.equal(call.args.trackId, "trk-synth-1");
  assert.equal(call.args.quality, "studio");

  result = await mcp.rpc("tools/call", {
    name: "unfreeze_track",
    arguments: { trackId: "trk-synth-1" },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "unfreeze_track");
  assert.equal(hub.calls[hub.calls.length - 1].args.trackId, "trk-synth-1");

  // Invalid enums/ranges/missing required fields fail fast without touching the hub.
  before = hub.calls.length;
  const invalid = [
    { name: "render_performance_mix", arguments: { mode: "loop" }, field: /mode/ },
    { name: "render_performance_mix", arguments: { quality: "ultra" }, field: /quality/ },
    { name: "render_performance_mix", arguments: { chunkBars: 0 }, field: /chunkBars/ },
    { name: "render_performance_mix", arguments: { chunkBars: 17 }, field: /chunkBars/ },
    { name: "set_playback_mode", arguments: {}, field: /mode/ },
    { name: "set_playback_mode", arguments: { mode: "cached" }, field: /mode/ },
    { name: "freeze_track", arguments: {}, field: /trackId/ },
    { name: "freeze_track", arguments: { trackId: "t", quality: "ultra" }, field: /quality/ },
    { name: "unfreeze_track", arguments: {}, field: /trackId/ },
  ];
  for (const item of invalid) {
    const bad = await mcp.rpc("tools/call", { name: item.name, arguments: item.arguments });
    assert.equal(bad.isError, true, `${item.name} rejects invalid args`);
    const payload = JSON.parse(bad.content[0].text);
    assert.equal(payload.code, "INVALID_ARGUMENT", `${item.name} code`);
    assert.match(payload.error, item.field, `${item.name} names the bad field`);
  }
  assert.equal(hub.calls.length, before, "invalid render tool args must not reach the hub");

  // Schemas spell out the modes/options and the rendered playback contracts.
  const { tools } = await mcp.rpc("tools/list", {});
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
  assert.deepEqual(byName.render_performance_mix.inputSchema.properties.mode.enum, ["full", "sections"]);
  assert.deepEqual(byName.render_performance_mix.inputSchema.properties.quality.enum, ["draft", "studio"]);
  assert.equal(byName.render_performance_mix.inputSchema.properties.chunkBars.maximum, 16);
  assert.deepEqual(byName.set_playback_mode.inputSchema.required, ["mode"]);
  assert.deepEqual(byName.set_playback_mode.inputSchema.properties.mode.enum, ["live", "performance"]);
  assert.deepEqual(byName.freeze_track.inputSchema.required, ["trackId"]);
  assert.equal("quality" in byName.freeze_track.inputSchema.properties, true);
  assert.deepEqual(byName.unfreeze_track.inputSchema.required, ["trackId"]);
  assert.match(byName.render_performance_mix.description, /render cache/i);
  assert.match(byName.freeze_track.description, /fader\/pan\/FX routing/);

  // Session schemas expose version selection and whole-group deletion.
  assert.ok("version" in byName.load_named_session.inputSchema.properties);
  assert.ok("version" in byName.delete_named_session.inputSchema.properties);
  assert.ok("allVersions" in byName.delete_named_session.inputSchema.properties);
  assert.match(byName.save_named_session.description, /version/i);
  assert.match(byName.list_saved_sessions.description, /version/i);

  const guide = await mcp.rpc("resources/read", { uri: "cratelab://agent-guide" });
  assert.match(guide.contents[0].text, /render_performance_mix/);
  assert.match(guide.contents[0].text, /pre-master/);
  assert.match(guide.contents[0].text, /pre-routing/);
  assert.match(guide.contents[0].text, /freeze_track/);
  assert.match(guide.contents[0].text, /set_playback_mode/);
  assert.match(guide.contents[0].text, /allVersions/);
});

test("notation, video, multichannel, loops and controller tools expose their contracts", async () => {
  const { tools } = await mcp.rpc("tools/list", {});
  const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

  assert.deepEqual(byName.export_score.inputSchema.required, ["format"]);
  assert.deepEqual(byName.export_score.inputSchema.properties.format.enum, ["musicxml", "midi", "svg"]);
  assert.ok(byName.set_tab.inputSchema.properties.tab.enum.includes("score"));
  assert.ok(byName.set_tab.inputSchema.properties.tab.enum.includes("pro"));
  assert.ok("includeNotes" in byName.get_score.inputSchema.properties);
  assert.deepEqual(byName.export_multichannel.inputSchema.required, ["layout"]);
  assert.deepEqual(byName.export_multichannel.inputSchema.properties.bitDepth.enum, [16, 24, 32]);
  assert.equal(byName.set_video_sync.inputSchema.properties.volume.maximum, 1);
  assert.deepEqual(byName.load_loop.inputSchema.required, ["id"]);
  assert.match(byName.get_channel_layouts.description, /Dolby Atmos/);
  assert.match(byName.get_channel_layouts.description, /unavailable/);
  assert.match(byName.export_video_audio.description, /FEATURE_UNAVAILABLE|does not re-encode/);
  assert.match(byName.list_loops.description, /no cloud marketplace/);

  let before = hub.calls.length;
  let result = await mcp.rpc("tools/call", { name: "get_score", arguments: { includeNotes: true } });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "get_score");
  assert.equal(hub.calls[hub.calls.length - 1].args.includeNotes, true);

  result = await mcp.rpc("tools/call", {
    name: "export_score",
    arguments: { format: "musicxml", filename: "custom_score.musicxml" },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "export_score");
  assert.equal(hub.calls[hub.calls.length - 1].args.format, "musicxml");
  assert.equal(hub.calls[hub.calls.length - 1].args.filename, "custom_score.musicxml");

  result = await mcp.rpc("tools/call", { name: "get_channel_layouts", arguments: {} });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].action, "get_channel_layouts");

  result = await mcp.rpc("tools/call", {
    name: "export_multichannel",
    arguments: { layout: "ambisonic-1", bitDepth: 24, filename: "scene_ambs.wav" },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.layout, "ambisonic-1");
  assert.equal(hub.calls[hub.calls.length - 1].args.filename, "scene_ambs.wav");

  result = await mcp.rpc("tools/call", { name: "get_video_state", arguments: {} });
  assert.equal(result.isError, false);
  result = await mcp.rpc("tools/call", {
    name: "set_video_sync",
    arguments: { offsetSec: -0.5, fps: 29.97, muted: true, volume: 0.7 },
  });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.offsetSec, -0.5);
  assert.equal(hub.calls[hub.calls.length - 1].args.fps, 29.97);
  result = await mcp.rpc("tools/call", { name: "export_video_audio", arguments: { download: false } });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.download, false);
  result = await mcp.rpc("tools/call", { name: "list_loops", arguments: {} });
  assert.equal(result.isError, false);
  result = await mcp.rpc("tools/call", { name: "load_loop", arguments: { id: "loop-1" } });
  assert.equal(result.isError, false);
  assert.equal(hub.calls[hub.calls.length - 1].args.id, "loop-1");
  result = await mcp.rpc("tools/call", { name: "list_controller_presets", arguments: {} });
  assert.equal(result.isError, false);

  before = hub.calls.length;
  const invalid = [
    { name: "export_score", arguments: {}, field: /format/ },
    { name: "export_score", arguments: { format: "pdf" }, field: /format/ },
    { name: "export_multichannel", arguments: {}, field: /layout/ },
    { name: "export_multichannel", arguments: { layout: "5.1", bitDepth: 20 }, field: /bitDepth/ },
    { name: "set_video_sync", arguments: { fps: 0 }, field: /fps/ },
    { name: "set_video_sync", arguments: { fps: 300 }, field: /fps/ },
    { name: "load_loop", arguments: {}, field: /id/ },
  ];
  for (const item of invalid) {
    const bad = await mcp.rpc("tools/call", { name: item.name, arguments: item.arguments });
    assert.equal(bad.isError, true, `${item.name} rejects invalid args`);
    const payload = JSON.parse(bad.content[0].text);
    assert.equal(payload.code, "INVALID_ARGUMENT", `${item.name} code`);
    assert.match(payload.error, item.field, `${item.name} names the bad field`);
  }
  assert.equal(hub.calls.length, before, "invalid pro-extras args must not reach the hub");

  const guide = await mcp.rpc("resources/read", { uri: "cratelab://agent-guide" });
  assert.match(guide.contents[0].text, /MusicXML/);
  assert.match(guide.contents[0].text, /Dolby Atmos/);
  assert.match(guide.contents[0].text, /export_video_audio/);
  assert.match(guide.contents[0].text, /list_loops/);
});

test("MCP schemas advertise handler aliases, node labels and multi-bar limits", async () => {
  const { tools } = await mcp.rpc("tools/list", {});
  const props = (name) => tools.find((t) => t.name === name).inputSchema.properties || {};
  for (const key of ["sampleId", "id", "name"]) {
    assert.ok(key in props("get_sample_info"), `get_sample_info.${key}`);
    assert.ok(key in props("load_sample"), `load_sample.${key}`);
  }
  assert.ok("types" in props("search_samples"));
  assert.ok("name" in props("import_sample_audio"));
  assert.ok("data" in props("import_midi"));
  assert.ok("countInBars" in props("set_count_in"));
  assert.ok("id" in props("apply_template"));
  assert.ok("id" in props("update_mod_controller"));
  assert.ok("id" in props("remove_mod_controller"));
  assert.ok("id" in props("set_send_return"));
  assert.ok("label" in props("update_fx_node"));
  assert.ok(props("update_daw_track").synthSteps.items.properties.step.maximum >= 511);
  assert.ok(props("set_synth_pattern").steps.items.properties.step.maximum >= 511);
  for (const field of ["slideToMidi", "slideCurve", "pitchCurve"]) {
    assert.ok(field in props("update_daw_track").synthSteps.items.properties, `update_daw_track.synthSteps.${field}`);
    assert.ok(field in props("set_synth_pattern").steps.items.properties, `set_synth_pattern.steps.${field}`);
  }
  assert.deepEqual(props("set_synth_pattern").steps.items.properties.slideCurve.enum, ["linear", "exp", "ease", "late"]);
  assert.equal(props("set_synth_pattern").steps.items.properties.pitchCurve.minItems, 2);
  assert.equal(props("set_synth_pattern").steps.items.properties.pitchCurve.maxItems, 32);
  assert.ok(props("set_drum_pattern").grid.additionalProperties.maxItems >= 512);

  const src = fs.readFileSync(appShellPath, "utf8");
  assert.match(src, /typeof args\.label/);
  assert.match(src, /label: nextLabel/);
  assert.match(src, /resolveEffectiveFxBusId\(t, cur\.fxBuses\)/);
  const validationSrc = fs.readFileSync(path.join(root, "src/agent/validation.ts"), "utf8");
  assert.match(validationSrc, /AUTOMATION_TRACK_MISSING/);
});
