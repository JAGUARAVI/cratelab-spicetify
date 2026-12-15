// Type declarations for Spicetify global runtime inside Spotify Desktop

declare namespace Spicetify {
  const React: typeof import("react");
  const ReactDOM: typeof import("react-dom");

  namespace CosmosAsync {
    function get(url: string, headers?: Record<string, string>): Promise<any>;
    function post(url: string, body?: any, headers?: Record<string, string>): Promise<any>;
  }

  namespace Player {
    const data: {
      item?: {
        uri: string;
        name: string;
        artists?: Array<{ name: string; uri: string }>;
        album?: {
          name: string;
          images?: Array<{ url: string }>;
        };
        duration?: { milliseconds: number };
      };
      isPaused?: boolean;
      timestamp?: number;
    } | null;
    function getProgress(): number;
    function getDuration(): number;
    function isPlaying(): boolean;
    function play(): void;
    function pause(): void;
    function togglePlay(): void;
    function next(): void;
    function back(): void;
    function seek(ms: number): void;
    function setVolume(vol: number): void;
    function getVolume(): number;
    function playUri(uri: string, context?: any, options?: any): Promise<void>;
    function addEventListener(event: string, cb: (e?: any) => void): void;
    function removeEventListener(event: string, cb: (e?: any) => void): void;
  }

  namespace Platform {
    const History: {
      push(path: string | { pathname: string; state?: any }): void;
      location: { pathname: string; state?: any };
    };
  }

  namespace ContextMenu {
    class Item {
      constructor(
        name: string,
        onClick: (uris: string[]) => void,
        shouldAdd?: (uris: string[]) => boolean,
        icon?: string
      );
      register(): void;
    }
  }

  namespace Playbar {
    class Button {
      constructor(
        label: string,
        icon: string,
        onClick: () => void,
        disabled?: boolean,
        active?: boolean
      );
      register(): void;
      deregister(): void;
    }
  }

  const Mousetrap:
    | {
        prototype?: {
          stopCallback?: (e: KeyboardEvent, element: Element, combo: string) => boolean;
        };
        stopCallback?: (e: KeyboardEvent, element: Element, combo: string) => boolean;
      }
    | undefined;

  function showNotification(message: string, isError?: boolean, ms?: number): void;
  function getAudioData(uri?: string): Promise<{
    track?: {
      tempo?: number;
      key?: number;
      mode?: number;
      time_signature?: number;
      duration?: number;
    };
    beats?: Array<{ start: number; duration: number; confidence: number }>;
    bars?: Array<{ start: number; duration: number; confidence: number }>;
    sections?: Array<{
      start: number;
      duration: number;
      loudness?: number;
      tempo?: number;
      key?: number;
      mode?: number;
    }>;
  }>;
}

interface Window {
  Spicetify?: typeof Spicetify;
  __CRATELAB_LAUNCH_TRACK__?: {
    uri: string;
    name: string;
    artist: string;
    coverUrl?: string;
    durationMs?: number;
  };
}
