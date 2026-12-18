import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_VIDEO_SYNC,
  VideoElementLike,
  VideoSyncEngine,
  beatAtFrame,
  beatToVideoSeconds,
  frameAtBeat,
  framesToTimecode,
  isDropFrameRate,
  measureVideoFrameRate,
  planVideoSync,
  secondsToTimecode,
  snapFrameRate,
  timecodeToFrames,
  videoSecondsToBeat,
} from "./videoSync";
import {
  buildVideoExportPackage,
  buildVideoSyncPlan,
  videoSyncCsv,
  videoSyncJson,
} from "./videoExport";
import {
  createVideoClip,
  sanitizeVideoClip,
  sanitizeVideoSession,
  videoDurationLabel,
  videoResolutionLabel,
} from "./videoModel";
import { parseWavHeader } from "../audio/multichannelWav";

describe("video frame rates and timecode", () => {
  it("snaps measured rates to broadcast standards", () => {
    assert.equal(snapFrameRate(29.968), 29.97);
    assert.equal(snapFrameRate(23.98), 23.976);
    assert.equal(snapFrameRate(59.91), 59.94);
    assert.equal(snapFrameRate(12.5), 12.5);
    assert.equal(isDropFrameRate(29.97), true);
    assert.equal(isDropFrameRate(59.94), true);
    assert.equal(isDropFrameRate(30), false);
  });

  it("converts non-drop timecode both ways", () => {
    assert.equal(framesToTimecode(0, 30), "00:00:00:00");
    assert.equal(framesToTimecode(30 * 61 + 12, 30), "00:01:01:12");
    assert.equal(timecodeToFrames("00:01:01:12", 30), 30 * 61 + 12);
    assert.equal(secondsToTimecode(2.5, 25), "00:00:02:12");
    assert.throws(() => timecodeToFrames("nope", 25), /Invalid timecode/);
  });

  it("converts drop-frame timecode with the standard minute skips", () => {
    assert.equal(framesToTimecode(1799, 29.97, true), "00:00:59;29");
    assert.equal(framesToTimecode(1800, 29.97, true), "00:01:00;02");
    assert.equal(framesToTimecode(17982, 29.97, true), "00:10:00;00");
    assert.equal(timecodeToFrames("00:01:00;02", 29.97, true), 1800);
    assert.equal(timecodeToFrames("00:10:00;00", 29.97, true), 17982);
    // Round-trip a spread of drop-frame positions.
    for (const frame of [0, 100, 1800, 3597, 17982, 107892]) {
      const tc = framesToTimecode(frame, 29.97, true);
      assert.equal(timecodeToFrames(tc, 29.97, true), frame, tc);
    }
  });
});

describe("beat/video mapping", () => {
  it("maps beats to video seconds and frames with offsets", () => {
    assert.equal(beatToVideoSeconds(4, { bpm: 120 }), 2);
    assert.equal(beatToVideoSeconds(4, { bpm: 120, offsetSec: 1.5 }), 3.5);
    assert.equal(videoSecondsToBeat(3.5, { bpm: 120, offsetSec: 1.5 }), 4);
    assert.equal(frameAtBeat(4, { bpm: 120, fps: 25, offsetSec: 0.5 }), 63);
    assert.ok(Math.abs(beatAtFrame(63, { bpm: 120, fps: 25, offsetSec: 0.5 }) - 4) < 0.05);
    assert.equal(beatToVideoSeconds(0, { bpm: 120, offsetSec: -2 }), -2);
  });

  it("integrates a variable tempo map instead of assuming one BPM", () => {
    const tempoMap = [
      { beat: 0, bpm: 120, curve: "step" as const },
      { beat: 4, bpm: 60, curve: "step" as const },
    ];
    const options = { bpm: 120, tempoMap, totalBeats: 8 };
    assert.ok(Math.abs(beatToVideoSeconds(4, options) - 2) < 1e-9);
    assert.ok(Math.abs(beatToVideoSeconds(8, options) - 6) < 1e-9);
    assert.ok(Math.abs(videoSecondsToBeat(6, options) - 8) < 1e-9);
    assert.equal(frameAtBeat(8, { ...options, fps: 10 }), 60);
    assert.ok(Math.abs(beatAtFrame(60, { ...options, fps: 10 }) - 8) < 1e-9);

    const element = new FakeVideo();
    const engine = new VideoSyncEngine({ ...options, fps: 30, element });
    engine.updateTransport(8, false, 0);
    assert.ok(Math.abs(element.currentTime - 6) < 1e-9, `engine time ${element.currentTime}`);
    assert.ok(Math.abs(engine.current.beat - 8) < 1e-6);
  });

  it("plans seek/play corrections instead of constant seeking", () => {
    const perfect = planVideoSync({ playing: true, currentTime: 2, desiredTime: 2, fps: 30 });
    assert.equal(perfect.seekTo, null);
    assert.equal(perfect.rate, 1);
    assert.equal(perfect.play, true);
    const drift = planVideoSync({ playing: true, currentTime: 2.02, desiredTime: 2.06, fps: 30 });
    assert.equal(drift.seekTo, null);
    assert.ok(drift.rate > 1);
    const big = planVideoSync({ playing: true, currentTime: 0, desiredTime: 2, fps: 30 });
    assert.equal(big.seekTo, 2);
    const paused = planVideoSync({ playing: false, currentTime: 0, desiredTime: 2, fps: 30 });
    assert.equal(paused.seekTo, 2);
    assert.equal(paused.play, false);
    assert.equal(paused.pause, true);
  });
});

class FakeVideo implements VideoElementLike {
  currentTime = 0;
  paused = true;
  playbackRate = 1;
  duration = 300;
  playCalls = 0;
  pauseCalls = 0;
  play() {
    this.playCalls++;
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
  }
}

describe("VideoSyncEngine", () => {
  it("seeks on attach/paused transport and plays during playback", () => {
    const element = new FakeVideo();
    const engine = new VideoSyncEngine({ fps: 30, bpm: 120, offsetSec: 0.5, element });
    engine.updateTransport(4, true, 1000);
    assert.ok(Math.abs(element.currentTime - 2.5) < 1e-9);
    assert.equal(element.playCalls, 1);
    assert.equal(element.paused, false);

    element.currentTime = 2.5;
    engine.tick(1500); // half a second later, expected 3.0
    assert.ok(engine.lastDriftFrames < 0);
    assert.equal(engine.seekCount >= 1, true);

    engine.updateTransport(8, false, 2000);
    assert.ok(Math.abs(element.currentTime - 4.5) < 1e-9);
    assert.equal(element.paused, true);
    assert.ok(element.pauseCalls >= 1);
    assert.equal(engine.current.frame, Math.round(4.5 * 30));
  });

  it("rate-corrects small drift and honours offset/fps changes", () => {
    const element = new FakeVideo();
    const engine = new VideoSyncEngine({ fps: 30, bpm: 120, element });
    engine.updateTransport(2, true, 0);
    element.currentTime = 0.95;
    engine.tick(100); // expected 1.1s -> 4.5 frames behind -> seek
    assert.ok(engine.lastDriftFrames <= 0);
    element.currentTime = 1.03;
    engine.tick(1000); // expected 2.0s -> big drift -> seek
    assert.ok(Math.abs(element.currentTime - 2) < 1e-9);
    engine.setOffset(1);
    engine.setFps(25);
    assert.equal(engine.settings.offsetSec, 1);
    assert.equal(engine.settings.fps, 25);
    engine.destroy();
    assert.equal(engine.settings.offsetSec, 1);
  });

  it("reports blocked playback instead of pretending it played", () => {
    const element = new FakeVideo();
    element.play = () => {
      throw new Error("NotAllowedError");
    };
    const messages: string[] = [];
    const engine = new VideoSyncEngine({ element, onError: (message) => messages.push(message) });
    engine.updateTransport(1, true, 0);
    assert.ok(messages.some((message) => /blocked/i.test(message)));
  });
});

describe("video session model and export package", () => {
  it("sanitizes clips and session state", () => {
    const clip = sanitizeVideoClip({
      id: "vid-1",
      name: "Spot",
      fileName: "spot.mp4",
      durationSec: 62.5,
      width: 1920,
      height: 1080,
      fps: 23.98,
      offsetSec: 4,
      volume: 4,
    });
    assert.ok(clip);
    assert.equal(clip!.fps, 23.98);
    assert.equal(clip!.volume, 1);
    assert.equal(videoResolutionLabel(clip!), "1920×1080");
    assert.equal(videoDurationLabel(clip!), "1:02");
    assert.equal(sanitizeVideoClip({ name: "no id" }), null);
    assert.equal(sanitizeVideoSession(null).clip, null);
    const made = createVideoClip(
      new File([new Uint8Array(10)], "clip.mov", { type: "video/quicktime" }),
      { name: "clip", fileName: "clip.mov", durationSec: 12, width: 1280, height: 720, fps: 25, hasAudio: true }
    );
    assert.equal(made.fileName, "clip.mov");
    assert.equal(made.offsetSec, 0);
    assert.equal(DEFAULT_VIDEO_SYNC.fps, 30);
  });

  it("builds a frame-accurate sync sheet and BWF audio package", () => {
    const plan = buildVideoSyncPlan({
      bpm: 120,
      bars: 4,
      markers: [
        { beat: 0, name: "Intro", kind: "section" },
        { beat: 8, name: "Drop", kind: "section" },
      ],
      fps: 25,
      offsetSec: 1,
      videoDurationSec: 8,
      timeSignature: { numerator: 4, denominator: 4 },
    });
    assert.equal(plan.totalBeats, 16);
    assert.equal(plan.durationSec, 9);
    assert.equal(plan.startFrame, 25);
    assert.equal(plan.endFrame, 225);
    assert.deepEqual(
      plan.markers.map((m) => [m.name, m.beat, m.frame, m.timecode]),
      [
        ["Intro", 0, 25, "00:00:01:00"],
        ["Drop", 8, 125, "00:00:05:00"],
      ]
    );
    assert.ok(plan.warnings.some((w) => /longer than the video/.test(w)));

    const mapPlan = buildVideoSyncPlan({
      bpm: 120,
      bars: 2,
      markers: [{ beat: 6, name: "Ritard", kind: "marker" }],
      fps: 10,
      timeSignature: { numerator: 4, denominator: 4 },
      tempoMap: [
        { beat: 0, bpm: 120, curve: "step" },
        { beat: 4, bpm: 60, curve: "step" },
      ],
    });
    assert.ok(Math.abs(mapPlan.durationSec - 6) < 1e-9, `map duration ${mapPlan.durationSec}`);
    assert.equal(mapPlan.markers[0].frame, 40);
    assert.equal(mapPlan.markers[0].timecode, "00:00:04:00");

    const csv = videoSyncCsv(plan);
    assert.match(csv, /Name,Kind,Beat,Video Seconds,Frame,Timecode/);
    assert.match(csv, /Drop,section,8\.0000,5\.0000,125,00:00:05:00/);
    const json = JSON.parse(videoSyncJson(plan));
    assert.equal(json.markers[1].name, "Drop");

    const frames = 100;
    const left = new Float32Array(frames).fill(0.2);
    const right = new Float32Array(frames).fill(0.1);
    const pkg = buildVideoExportPackage({
      left,
      right,
      sampleRate: 48000,
      plan,
      bitDepth: 24,
      fileNameBase: "My Song",
    });
    assert.equal(pkg.fileNameBase, "My_Song");
    assert.match(pkg.csv, /Intro/);
    const parsed = parseWavHeader(pkg.wav);
    assert.equal(parsed.channels, 2);
    assert.equal(parsed.sampleRate, 48000);
    assert.equal(parsed.bitDepth, 24);
    assert.equal(parsed.bext?.timeReferenceSamples, 48000);
    assert.deepEqual(
      parsed.markers.map((m) => [m.name, m.sample]),
      [
        ["Intro", 0],
        ["Drop", 192000],
      ]
    );
    assert.match(parsed.bext?.description || "", /audio-for-video/i);
  });

  it("flags negative offsets and keeps markers honest", () => {
    const plan = buildVideoSyncPlan({
      bpm: 100,
      bars: 2,
      markers: [{ beat: 0, name: "Start", kind: "marker" }],
      fps: 30,
      offsetSec: -1.5,
    });
    assert.equal(plan.startFrame, -45);
    assert.ok(plan.startTimecode.startsWith("00:00:00"));
    assert.ok(plan.warnings.some((w) => /before the song/.test(w)));
    const pkg = buildVideoExportPackage({
      left: new Float32Array(10),
      right: new Float32Array(10),
      sampleRate: 48000,
      plan,
      bitDepth: 16,
    });
    const parsed = parseWavHeader(pkg.wav);
    assert.equal(parsed.bext?.timeReferenceSamples ?? 0, 0);
    assert.equal(parsed.markers.length, 0, "negative cue points are not written");
  });
});
