import React, { useEffect, useRef } from "react";
import * as ReactDOMClient from "react-dom/client";
import { AppShell } from "./ui/AppShell";
import cssText from "./ui/styles.css";

/**
 * Spicetify mounts a custom app's `render()` element inside the active route.
 * Navigating to Home/Search/Library unmounts that route tree, which would
 * destroy the studio, stop playback and disconnect the Hub.
 *
 * To keep CrateLab alive across Spotify navigation we own a single persistent
 * DOM container + React root outside the route tree. `PersistentSlot` only
 * moves that container into the current route slot while CrateLab is visible
 * and parks it offscreen (still mounted, still playing) when the user visits
 * another Spotify tab.
 */

function injectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById("cratelab-styles")) return;
  const style = document.createElement("style");
  style.id = "cratelab-styles";
  style.textContent = cssText;
  document.head.appendChild(style);
}

let mountedContainer: HTMLDivElement | null = null;
let parkingLot: HTMLDivElement | null = null;
let rootInstance: { unmount?: () => void } | null = null;

function ensureParkingLot(): HTMLDivElement {
  if (parkingLot && parkingLot.isConnected) return parkingLot;
  const el = document.createElement("div");
  el.id = "cratelab-parking";
  el.setAttribute("aria-hidden", "true");
  el.style.cssText = [
    "position:fixed",
    "left:-20000px",
    "top:0",
    "width:1400px",
    "height:900px",
    "visibility:hidden",
    "pointer-events:none",
    "overflow:hidden",
    "z-index:-1",
  ].join(";");
  document.body.appendChild(el);
  parkingLot = el;
  return el;
}

function ensureMounted(): HTMLDivElement | null {
  if (typeof document === "undefined") return null;
  injectStyles();
  if (mountedContainer) return mountedContainer;

  const container = document.createElement("div");
  container.id = "cratelab-persistent-root";
  container.style.cssText = "width:100%;height:100%;min-height:calc(100vh - 90px);display:flex;flex-direction:column;";
  ensureParkingLot().appendChild(container);
  mountedContainer = container;

  const spicetifyDom = (globalThis as any).Spicetify?.ReactDOM;
  const createRoot =
    (ReactDOMClient as any).createRoot ||
    (ReactDOMClient as any).default?.createRoot ||
    spicetifyDom?.createRoot;

  if (typeof createRoot === "function") {
    const root = createRoot(container);
    rootInstance = root;
    root.render(React.createElement(AppShell));
  } else if (spicetifyDom && typeof spicetifyDom.render === "function") {
    // Older Spicetify ReactDOM fallback (legacy renderer). Still keeps the tree
    // mounted because we never unmount from this root on route changes.
    spicetifyDom.render(React.createElement(AppShell), container);
    rootInstance = {
      unmount: () => {
        try {
          spicetifyDom.unmountComponentAtNode?.(container);
        } catch {}
      },
    };
  } else {
    // Last-resort diagnostic if the host runtime is unexpectedly missing ReactDOM.
    container.textContent = "CrateLab could not initialise its React runtime.";
    console.error("[CrateLab] ReactDOM runtime not available");
  }
  return container;
}

const PersistentSlot: React.FC = () => {
  const slotRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = ensureMounted();
    const slot = slotRef.current;
    if (!container || !slot) return;
    if (container.parentNode !== slot) slot.appendChild(container);
    return () => {
      // Route is leaving CrateLab. Park the live tree instead of unmounting it
      // so audio playback, transport, selected tab and Hub connection survive.
      if (container.parentNode && container.parentNode !== parkingLot) {
        try {
          ensureParkingLot().appendChild(container);
        } catch {}
      }
    };
  }, []);

  return (
    <div
      ref={slotRef}
      className="cl-persistent-slot"
      style={{
        width: "100%",
        height: "100%",
        minHeight: "calc(100vh - 90px)",
        display: "flex",
        flexDirection: "column",
      }}
    />
  );
};

/**
 * Spicetify Custom App global render() entry point.
 */
export function render() {
  injectStyles();
  return React.createElement(PersistentSlot);
}

// Expose render globally for Spicetify's CustomApp loader
(globalThis as any).render = render;
