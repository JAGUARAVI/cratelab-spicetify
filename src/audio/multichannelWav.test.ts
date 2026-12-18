import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AMBISONIC_NOTE,
  CHANNEL_LAYOUTS,
  ambisonicGains,
  decodeAmbisonicToStereo,
  decodeWav,
  downmixLayoutToStereo,
  encodeMultichannelWav,
  encodePointSource,
  encodeStereoToAmbisonic,
  getChannelLayout,
  layoutFromChannelMask,
  multichannelWavFromStereo,
  parseWavHeader,
  rotateFirstOrder,
  upmixStereoToLayout,
} from "./multichannelWav";

const SR = 48000;

function tone(frames: number, frequency: number, amplitude = 0.5): Float32Array {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / SR);
  return out;
}

function rms(channel: Float32Array): number {
  let sum = 0;
  for (const value of channel) sum += value * value;
  return Math.sqrt(sum / Math.max(1, channel.length));
}

describe("channel layouts and masks", () => {
  it("defines standard WAVE speaker masks", () => {
    const byId = Object.fromEntries(CHANNEL_LAYOUTS.map((layout) => [layout.id, layout]));
    assert.equal(byId.stereo.mask, 0x3);
    assert.equal(byId.quad.mask, 0x33);
    assert.equal(byId["5.1"].mask, 0x3f);
    assert.equal(byId["7.1"].mask, 0x63f);
    assert.equal(byId["5.1.4"].mask, 0x2d03f);
    assert.equal(byId["7.1.4"].mask, 0x2d63f);
    assert.equal(byId["ambisonic-1"].mask, 0);
    assert.equal(byId["ambisonic-1"].ambisonic?.order, 1);
    assert.equal(byId["ambisonic-3"].channels, 16);
    assert.match(AMBISONIC_NOTE, /Dolby Atmos/);
    assert.match(AMBISONIC_NOTE, /not available/i);
  });

  it("resolves layouts from masks and custom channel counts", () => {
    assert.equal(layoutFromChannelMask(0x3f, 6).id, "5.1");
    assert.equal(layoutFromChannelMask(0, 4).id, "ambisonic-1");
    assert.equal(layoutFromChannelMask(0, 9).id, "ambisonic-2");
    assert.equal(layoutFromChannelMask(0, 16).id, "ambisonic-3");
    assert.equal(getChannelLayout("nope").id, "stereo");
    const custom = getChannelLayout("custom:3");
    assert.equal(custom.channels, 3);
    assert.equal(custom.speakers.length, 3);
  });
});

describe("multichannel WAV encoding", () => {
  it("writes an extensible 24-bit 5.1 file with the correct mask and decodes", () => {
    const frames = 512;
    const layout = getChannelLayout("5.1");
    const channels = [
      tone(frames, 220),
      tone(frames, 330),
      tone(frames, 440),
      tone(frames, 60),
      tone(frames, 550),
      tone(frames, 660),
    ];
    const bytes = encodeMultichannelWav({
      channels,
      sampleRate: SR,
      layout,
      bitDepth: 24,
      metadata: {
        description: "5.1 test",
        markers: [
          { name: "Intro", sample: 128 },
          { name: "Drop", sample: 384 },
        ],
      },
    });
    const parsed = parseWavHeader(bytes);
    assert.equal(parsed.extensible, true);
    assert.equal(parsed.channels, 6);
    assert.equal(parsed.mask, 0x3f);
    assert.equal(parsed.layout.id, "5.1");
    assert.equal(parsed.bitDepth, 24);
    assert.equal(parsed.sampleRate, SR);
    assert.equal(parsed.frames, frames);
    assert.equal(parsed.formatTag, 1);
    assert.equal(parsed.markers.length, 2);
    assert.deepEqual(parsed.markers.map((m) => [m.name, m.sample]), [["Intro", 128], ["Drop", 384]]);
    assert.equal(parsed.info.ISFT, "CrateLab");
    assert.match(parsed.bext?.codingHistory || "", /M=6ch/);
    assert.match(parsed.bext?.codingHistory || "", /W=24/);
    assert.match(parsed.bext?.codingHistory || "", /F=48000/);
    const decoded = decodeWav(bytes);
    assert.equal(decoded.channels.length, 6);
    for (let c = 0; c < 6; c++) {
      let maxDiff = 0;
      for (let i = 0; i < frames; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(decoded.channels[c][i] - channels[c][i]));
      }
      assert.ok(maxDiff < 1e-3, `channel ${c} max diff ${maxDiff}`);
    }
  });

  it("writes 32-bit float and stereo files with the expected headers", () => {
    const frames = 128;
    const left = tone(frames, 200);
    const right = tone(frames, 300);
    const floatBytes = encodeMultichannelWav({
      channels: [left, right],
      sampleRate: SR,
      layout: getChannelLayout("stereo"),
      bitDepth: 32,
    });
    const floatParsed = parseWavHeader(floatBytes);
    assert.equal(floatParsed.bitDepth, 32);
    assert.equal(floatParsed.formatTag, 3);
    assert.equal(floatParsed.extensible, true);
    const floatDecoded = decodeWav(floatBytes);
    assert.ok(Math.abs(floatDecoded.channels[0][10] - left[10]) < 1e-6);

    const pcmBytes = encodeMultichannelWav({
      channels: [left, right],
      sampleRate: SR,
      layout: getChannelLayout("stereo"),
      bitDepth: 16,
    });
    const pcmParsed = parseWavHeader(pcmBytes);
    assert.equal(pcmParsed.extensible, false);
    assert.equal(pcmParsed.formatTag, 1);
    assert.equal(pcmParsed.bitDepth, 16);
    assert.equal(pcmParsed.mask, 0x3);
    assert.equal(pcmParsed.layout.id, "stereo");
  });

  it("writes ambisonic B-format with channel mask 0 and detects the order", () => {
    const frames = 256;
    const channels = Array.from({ length: 4 }, (_, c) => tone(frames, 100 + c * 40, 0.3));
    const bytes = encodeMultichannelWav({
      channels,
      sampleRate: SR,
      layout: getChannelLayout("ambisonic-1"),
      bitDepth: 24,
    });
    const parsed = parseWavHeader(bytes);
    assert.equal(parsed.mask, 0);
    assert.equal(parsed.layout.id, "ambisonic-1");
    assert.equal(parsed.layout.ambisonic?.normalization, "SN3D");
    assert.equal(parsed.layout.ambisonic?.ordering, "ACN");
    assert.equal(parsed.layout.ambisonic?.format, "AmbiX");
  });

  it("rejects mismatched channel counts instead of silently truncating", () => {
    assert.throws(
      () =>
        encodeMultichannelWav({
          channels: [tone(10, 100)],
          sampleRate: SR,
          layout: getChannelLayout("5.1"),
          bitDepth: 24,
        }),
      /expects 6 channels/
    );
    assert.throws(
      () => encodeMultichannelWav({ channels: [tone(10, 100)], sampleRate: 0, layout: getChannelLayout("mono") }),
      /sample rate/
    );
  });
});

describe("ambisonic encode and decode", () => {
  it("places a point source by azimuth and decodes it to stereo", () => {
    const frames = 512;
    const source = tone(frames, 440, 0.5);
    const front = encodePointSource(source, { azimuthDeg: 0, order: 1 });
    const right = encodePointSource(source, { azimuthDeg: 90, order: 1 });
    const frontStereo = decodeAmbisonicToStereo(front);
    const rightStereo = decodeAmbisonicToStereo(right);
    // Front: L and R are equal; right: R is louder.
    const frontDiff = Math.abs(rms(frontStereo.left) - rms(frontStereo.right));
    assert.ok(frontDiff < 1e-5, `front should be centred, diff=${frontDiff}`);
    assert.ok(rms(rightStereo.right) > rms(rightStereo.left) * 1.8);
    assert.ok(rms(rightStereo.right) > 0.05);
  });

  it("rotates the first-order field by yaw", () => {
    const frames = 256;
    const source = tone(frames, 300, 0.4);
    const right = encodePointSource(source, { azimuthDeg: 90, order: 1 });
    const rotated = rotateFirstOrder(right, 90);
    // Rotating +90 moves the right source to the front: X=1, Y=0.
    assert.ok(Math.abs(rotated[3][10] - 1 * source[10]) < 1e-5);
    assert.ok(Math.abs(rotated[1][10]) < 1e-6);
    const decoded = decodeAmbisonicToStereo(right, { yawDeg: 90 });
    const diff = Math.abs(rms(decoded.left) - rms(decoded.right));
    assert.ok(diff < 1e-5);
  });

  it("supports second and third order channel counts and gains", () => {
    assert.equal(ambisonicGains(0, 0, 1).length, 4);
    assert.equal(ambisonicGains(0, 0, 2).length, 9);
    assert.equal(ambisonicGains(0, 0, 3).length, 16);
    assert.equal(ambisonicGains(0, 0, 1)[0], 1);
    const second = encodePointSource(new Float32Array(4).fill(1), { order: 2, azimuthDeg: 0 });
    assert.equal(second.length, 9);
    const third = encodePointSource(new Float32Array(4).fill(1), { order: 3, azimuthDeg: 45 });
    assert.equal(third.length, 16);
    const decoded = decodeAmbisonicToStereo(third, { order: 3 });
    assert.equal(decoded.order, 3);
  });

  it("encodes a stereo master to AmbiX and folds it back", () => {
    const frames = 1024;
    const left = tone(frames, 220, 0.4);
    const right = tone(frames, 330, 0.4);
    const bformat = encodeStereoToAmbisonic(left, right, 1);
    assert.equal(bformat.length, 4);
    const back = decodeAmbisonicToStereo(bformat);
    const leftRms = rms(left);
    const rightRms = rms(right);
    // The fold-down keeps both sides audible and in the same rough balance.
    assert.ok(rms(back.left) > leftRms * 0.25);
    assert.ok(rms(back.right) > rightRms * 0.25);
  });
});

describe("surround upmix and downmix", () => {
  it("derives 5.1 channels from a stereo master and folds back", () => {
    const frames = 2048;
    const left = tone(frames, 180, 0.4);
    const right = tone(frames, 260, 0.35);
    const layout = getChannelLayout("5.1");
    const channels = upmixStereoToLayout(left, right, layout, SR);
    assert.equal(channels.length, 6);
    let flDiff = 0;
    for (let i = 0; i < frames; i++) flDiff = Math.max(flDiff, Math.abs(channels[0][i] - left[i]));
    assert.equal(flDiff, 0);
    assert.ok(rms(channels[2]) > 0.05, "center carries the mid extraction");
    assert.ok(rms(channels[3]) > 0.01, "LFE carries the low band");
    assert.ok(rms(channels[4]) > 0.01, "surround has ambience");
    const folded = downmixLayoutToStereo(channels, layout);
    assert.ok(rms(folded.left) > 0.03);
    assert.ok(rms(folded.right) > 0.03);
    // A hard-left source should stay left-heavy after the fold-down.
    const hardLeft = upmixStereoToLayout(left, new Float32Array(frames), layout, SR);
    const foldedHard = downmixLayoutToStereo(hardLeft, layout);
    assert.ok(rms(foldedHard.left) > rms(foldedHard.right) * 1.5);
  });

  it("produces a 7.1.4 file with the standard 12-channel mask", () => {
    const frames = 256;
    const left = tone(frames, 220, 0.3);
    const right = tone(frames, 330, 0.3);
    const layout = getChannelLayout("7.1.4");
    const bytes = multichannelWavFromStereo(left, right, layout, SR, {
      bitDepth: 16,
      metadata: { description: "7.1.4 matrix upmix" },
    });
    const parsed = parseWavHeader(bytes);
    assert.equal(parsed.channels, 12);
    assert.equal(parsed.mask, 0x2d63f);
    assert.equal(parsed.layout.speakers[8], "TFL");
    assert.equal(parsed.layout.speakers[11], "TBR");
    const decoded = decodeWav(bytes);
    assert.ok(rms(decoded.channels[0]) > 0.05);
    assert.ok(rms(decoded.channels[8]) > 0.001);
  });

  it("downmixes an ambisonic file through the stereo decoder", () => {
    const frames = 256;
    const source = tone(frames, 400, 0.4);
    const bformat = encodePointSource(source, { azimuthDeg: -60, order: 1 });
    const folded = downmixLayoutToStereo(bformat, getChannelLayout("ambisonic-1"));
    assert.ok(rms(folded.left) > rms(folded.right));
  });
});
