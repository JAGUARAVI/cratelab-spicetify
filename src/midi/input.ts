/**
 * Web MIDI input attachment.
 *
 * This module is a thin browser adapter: it requests MIDI access, forwards raw
 * bytes to the router, keeps the input list hot-plug aware and exposes device
 * state for the MIDI panel. Everything musical lives in the pure router.
 */

export interface MidiInputDevice {
  id: string;
  name: string;
  manufacturer: string;
  state: "connected" | "disconnected";
}

export interface MidiInputCallbacks {
  onMessage: (data: Uint8Array, timestamp: number, device: MidiInputDevice) => void;
  onDevicesChanged?: (devices: MidiInputDevice[]) => void;
  onError?: (message: string) => void;
  onReady?: (devices: MidiInputDevice[]) => void;
}

export interface MidiInputHandle {
  stop: () => void;
  devices: () => MidiInputDevice[];
  isReady: () => boolean;
  error: () => string | null;
}

export function isWebMidiAvailable(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.requestMIDIAccess === "function";
}

function describe(input: MIDIInput): MidiInputDevice {
  return {
    id: input.id,
    name: input.name || "MIDI input",
    manufacturer: input.manufacturer || "",
    state: input.state,
  };
}

/**
 * Starts listening to every available MIDI input. Returns a handle immediately;
 * access is requested asynchronously. Calling stop() before the permission
 * prompt resolves is safe and detaches any listeners created later.
 */
export function startWebMidiInput(callbacks: MidiInputCallbacks): MidiInputHandle {
  let access: MIDIAccess | null = null;
  let stopped = false;
  let ready = false;
  let error: string | null = null;
  let devices: MidiInputDevice[] = [];
  const attached = new Map<string, (event: MIDIMessageEvent) => void>();

  const refresh = () => {
    if (!access) return;
    const next: MidiInputDevice[] = [];
    for (const input of access.inputs.values()) next.push(describe(input));
    devices = next;
    callbacks.onDevicesChanged?.(devices);
  };

  const attachAll = () => {
    if (!access || stopped) return;
    for (const input of access.inputs.values()) {
      if (attached.has(input.id)) continue;
      const handler = (event: MIDIMessageEvent) => {
        if (stopped || !event.data) return;
        const device = describe(input);
        callbacks.onMessage(event.data, event.timeStamp || performance.now(), device);
      };
      input.onmidimessage = handler;
      attached.set(input.id, handler);
    }
    // Detach listeners for devices that disappeared.
    for (const [id, handler] of attached) {
      if (access.inputs.has(id)) continue;
      const input = access.inputs.get(id);
      if (input) input.onmidimessage = null;
      attached.delete(id);
    }
    refresh();
  };

  if (!isWebMidiAvailable()) {
    error = "Web MIDI is not available in this browser";
    queueMicrotask(() => callbacks.onError?.(error!));
    return {
      stop: () => undefined,
      devices: () => [],
      isReady: () => false,
      error: () => error,
    };
  }

  navigator
    .requestMIDIAccess({ sysex: false })
    .then((midiAccess) => {
      if (stopped) return;
      access = midiAccess;
      ready = true;
      access.onstatechange = () => attachAll();
      attachAll();
      callbacks.onReady?.(devices);
    })
    .catch((reason: unknown) => {
      error = reason instanceof Error ? reason.message : String(reason);
      callbacks.onError?.(`MIDI access denied: ${error}`);
    });

  return {
    stop: () => {
      stopped = true;
      if (access) {
        access.onstatechange = null;
        for (const input of access.inputs.values()) {
          if (attached.has(input.id)) input.onmidimessage = null;
        }
      }
      attached.clear();
    },
    devices: () => devices.slice(),
    isReady: () => ready,
    error: () => error,
  };
}
