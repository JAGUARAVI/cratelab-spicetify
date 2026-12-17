/**
 * Browser UI test harness for the Auto-Tune panel/tuner.
 *
 * Mounts the real panels with a real Web Audio AnalyserNode fed by an
 * OscillatorNode (a test signal only), then drives the actual controls and
 * asserts the readouts/canvas follow the audio. No production demo data.
 */

import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AutotunePanel } from "../src/ui/AutotunePanel";
import { AUTOTUNE_DEFAULT_PARAMS, AutotuneParams } from "../src/autotune/types";
import { AutotunePitchTracker } from "../src/autotune/tuner";
import css from "../src/ui/styles.css";

type Result = { name: string; ok: boolean; detail: string };
type HarnessApi = {
  setAnalyser: (analyser: AnalyserNode | null) => void;
  getParams: () => AutotuneParams;
};

const results: Result[] = [];
const errors: string[] = [];

function check(name: string, ok: boolean, detail = ""): void {
  results.push({ name, ok: Boolean(ok), detail: String(detail) });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(fn: () => T | null | undefined | false, timeout = 8000): Promise<T> {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      const value = fn();
      if (value) return value as T;
    } catch {}
    await wait(50);
  }
  throw new Error("waitFor timeout");
}

function q<T extends Element = Element>(selector: string): T | null {
  return document.querySelector(selector) as T | null;
}

function qa<T extends Element = Element>(selector: string): T[] {
  return Array.from(document.querySelectorAll(selector)) as T[];
}

function text(selector: string): string {
  return (q(selector)?.textContent || "").trim();
}

function buttonByText(selector: string, label: string): HTMLButtonElement | null {
  return (
    qa<HTMLButtonElement>(selector).find((button) =>
      (button.textContent || "").toLowerCase().includes(label.toLowerCase())
    ) || null
  );
}

function setNativeValue(element: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto =
    element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", {
    bubbles: true,
  }));
}

function canvasInk(canvas: HTMLCanvasElement): number {
  if (!canvas.width || !canvas.height) return 0;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 8 || data[i + 1] !== 10 || data[i + 2] !== 15) ink++;
  }
  return ink;
}

const Harness: React.FC = () => {
  const [params, setParams] = useState<AutotuneParams>({
    ...AUTOTUNE_DEFAULT_PARAMS,
    mode: "scale",
    key: 0,
    scale: "major",
  });
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    (window as unknown as { __autotune: HarnessApi }).__autotune = {
      setAnalyser,
      getParams: () => paramsRef.current,
    };
  }, []);

  return (
    <div className="cl-root" style={{ padding: 12, height: "auto", minHeight: "100vh" }}>
      <div style={{ width: 360, maxWidth: "100%" }}>
        <AutotunePanel params={params} onChange={setParams} analyser={analyser} />
      </div>
    </div>
  );
};

async function main() {
  window.addEventListener("error", (event) => errors.push(String(event.error || event.message)));
  window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));

  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const rootElement = document.getElementById("root");
  if (!rootElement) throw new Error("missing #root");
  createRoot(rootElement).render(<Harness />);

  await waitFor(() => q('[data-testid="autotune-panel"]'));
  check("panel mounts", Boolean(q('[data-testid="autotune-panel"]')));
  check(
    "empty readouts before any audio",
    text('[data-testid="autotune-detected-note"]') === "—" &&
      /Waiting for audio/.test(text('[data-testid="autotune-status"]')),
    `${text('[data-testid="autotune-detected-note"]')} / ${text('[data-testid="autotune-status"]')}`
  );
  check(
    "panel says WAITING until an analyser exists",
    text('[data-testid="autotune-state"]') === "WAITING",
    text('[data-testid="autotune-state"]')
  );
  check("scale keyboard has 12 keys", qa(".cl-autotune-key").length === 12, String(qa(".cl-autotune-key").length));
  check("all six presets render", qa(".cl-autotune-preset").length === 6, String(qa(".cl-autotune-preset").length));
  check(
    "all nine shared params render",
    qa('.cl-autotune-param input[type="range"]').length === 9,
    String(qa('.cl-autotune-param input[type="range"]').length)
  );

  const api = (window as unknown as { __autotune: HarnessApi }).__autotune;
  const Ctor = window.AudioContext;
  if (!Ctor) throw new Error("AudioContext unavailable");
  const ctx = new Ctor({ latencyHint: "interactive" });
  await ctx.resume().catch(() => {});
  if (ctx.state !== "running") throw new Error(`AudioContext stayed ${ctx.state}`);

  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0;
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.value = 440.7;
  const voice = ctx.createGain();
  voice.gain.value = 0.18;
  const silent = ctx.createGain();
  silent.gain.value = 0.0001;
  osc.connect(voice);
  voice.connect(analyser);
  analyser.connect(silent);
  silent.connect(ctx.destination);
  osc.start();
  api.setAnalyser(analyser);

  await wait(700);
  await waitFor(
    () => text('[data-testid="autotune-detected-note"]') === "A4",
    8000
  );
  check(
    "detected note comes from the real analyser",
    text('[data-testid="autotune-detected-note"]') === "A4",
    text('[data-testid="autotune-detected-note"]')
  );
  check(
    "panel switches to LIVE with an analyser",
    text('[data-testid="autotune-state"]') === "LIVE",
    text('[data-testid="autotune-state"]')
  );
  check(
    "target note follows the C major scale",
    text('[data-testid="autotune-target-note"]') === "A4",
    text('[data-testid="autotune-target-note"]')
  );
  const cents = Number.parseFloat(text('[data-testid="autotune-detected-cents"]'));
  const directTracker = new AutotunePitchTracker(ctx.sampleRate, 2048);
  const directFrame = directTracker.update(analyser, api.getParams(), performance.now());
  check(
    "direct tracker agrees with the panel",
    directFrame.voiced && Math.abs(directFrame.cents - cents) < 12,
    `direct=${directFrame.frequency.toFixed(2)}Hz ${directFrame.cents.toFixed(1)}c ctx=${ctx.sampleRate}Hz osc=${osc.frequency.value}Hz panel=${text(
      '[data-testid="autotune-frequency"]'
    )} ${text('[data-testid="autotune-detected-cents"]')}`
  );
  check(
    "detected cents match the 440.7 Hz signal",
    Number.isFinite(cents) && cents > 1 && cents < 5,
    text('[data-testid="autotune-detected-cents"]')
  );
  check(
    "frequency readout is live",
    /^44[01]\.\d Hz$/.test(text('[data-testid="autotune-frequency"]')),
    text('[data-testid="autotune-frequency"]')
  );
  check(
    "in-tune status follows the target",
    /in tune/i.test(text('[data-testid="autotune-status"]')),
    text('[data-testid="autotune-status"]')
  );

  await wait(400);
  const gauge = q<HTMLCanvasElement>('[data-testid="autotune-gauge"]');
  const graph = q<HTMLCanvasElement>('[data-testid="autotune-graph"]');
  check(
    "gauge canvas draws real pixels",
    Boolean(gauge && canvasInk(gauge) > 200),
    gauge ? `${canvasInk(gauge)} ink px` : "missing"
  );
  check(
    "pitch graph draws a scrolling trace",
    Boolean(graph && canvasInk(graph) > 200),
    graph ? `${canvasInk(graph)} ink px` : "missing"
  );

  const hardTune = buttonByText(".cl-autotune-preset", "Hard Tune");
  check("Hard Tune preset button exists", Boolean(hardTune));
  hardTune?.click();
  await waitFor(
    () => q<HTMLInputElement>('input[type="range"][aria-label="Retune speed"]')?.value === "1",
    3000
  );
  check(
    "selecting Hard Tune changes the real retune parameter",
    q<HTMLInputElement>('input[type="range"][aria-label="Retune speed"]')?.value === "1" &&
      hardTune?.getAttribute("aria-pressed") === "true",
    q<HTMLInputElement>('input[type="range"][aria-label="Retune speed"]')?.value || ""
  );

  const dKey = qa<HTMLButtonElement>(".cl-autotune-key").find((button) => button.textContent === "D");
  dKey?.click();
  await waitFor(() => q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value === "2", 3000);
  check(
    "scale keyboard sets the key",
    q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value === "2" &&
      dKey?.getAttribute("aria-pressed") === "true",
    q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value || ""
  );

  const mode = q<HTMLSelectElement>('select[aria-label="Auto-Tune mode"]');
  if (mode) setNativeValue(mode, "chromatic");
  await waitFor(
    () => /Chromatic mode snaps to the nearest of all 12 semitones/.test(text(".cl-autotune-explainer")),
    3000
  );
  check(
    "chromatic mode explanation and keyboard update",
    qa('.cl-autotune-key[data-active="true"]').length === 12 &&
      /Chromatic mode snaps/.test(text(".cl-autotune-explainer")),
    `${qa('.cl-autotune-key[data-active="true"]').length} active keys`
  );

  // Restore scale mode + C key, then verify a preset's transpose drives the target.
  if (mode) setNativeValue(mode, "scale");
  await waitFor(
    () => /Scale snap moves each voiced note/.test(text(".cl-autotune-explainer")),
    3000
  );
  qa<HTMLButtonElement>(".cl-autotune-key").find((button) => button.textContent === "C")?.click();
  await waitFor(
    () =>
      q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value === "0" &&
      q<HTMLSelectElement>('select[aria-label="Auto-Tune mode"]')?.value === "scale",
    3000
  );
  const brightPop = buttonByText(".cl-autotune-preset", "Bright Pop");
  brightPop?.click();
  await waitFor(
    () => text('[data-testid="autotune-target-note"]') === "A#4",
    4000
  );
  check(
    "Bright Pop transpose moves the target readout",
    text('[data-testid="autotune-target-note"]') === "A#4" &&
      brightPop?.getAttribute("aria-pressed") === "true",
    text('[data-testid="autotune-target-note"]')
  );
  check(
    "presets preserve the selected key",
    q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value === "0",
    q<HTMLSelectElement>('select[aria-label="Auto-Tune key"]')?.value || ""
  );

  osc.stop();
  osc.disconnect();
  await waitFor(
    () => text('[data-testid="autotune-detected-note"]') === "—",
    5000
  );
  check(
    "stopping the signal clears the detected note",
    text('[data-testid="autotune-detected-note"]') === "—",
    `${text('[data-testid="autotune-detected-note"]')} / ${text('[data-testid="autotune-status"]')}`
  );

  check("no runtime errors", errors.length === 0, errors.join("; "));
  await ctx.close().catch(() => {});
}

main()
  .catch((error) => {
    check("harness completed", false, String(error));
  })
  .finally(() => {
    fetch("/result", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ok: results.every((result) => result.ok), results }),
    }).catch(() => {});
  });
