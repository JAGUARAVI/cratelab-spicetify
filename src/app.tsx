import React, { useEffect, useRef } from "react";
import * as ReactDOMClient from "react-dom/client";
import { AppShell } from "./ui/AppShell";
import { migrateLegacyIndexedDatabases, migrateLegacyLocalStorageBrandKeys } from "./store/brandMigration";
import cssText from "./ui/styles.css";

/**
 * Spicetify mounts a custom app's `render()` element inside the active route.
 * Navigating to Home/Search/Library unmounts that route tree, which would
 * destroy the studio, stop playback and disconnect the Hub.
 *
 * To keep DAWgify alive across Spotify navigation we own a single persistent
 * DOM container + React root outside the route tree. `PersistentSlot` only
 * moves that container into the current route slot while DAWgify is visible
 * and parks it offscreen (still mounted, still playing) when the user visits
 * another Spotify tab.
 */

migrateLegacyLocalStorageBrandKeys();

function injectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById("dawgify-styles")) return;
  const style = document.createElement("style");
  style.id = "dawgify-styles";
  style.textContent = cssText;
  document.head.appendChild(style);
}

let mountedContainer: HTMLDivElement | null = null;
let parkingLot: HTMLDivElement | null = null;
let rootInstance: { unmount?: () => void } | null = null;

function ensureParkingLot(): HTMLDivElement {
  if (parkingLot && parkingLot.isConnected) return parkingLot;
  const el = document.createElement("div");
  el.id = "dawgify-parking";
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
  container.id = "dawgify-persistent-root";
  container.style.cssText = "width:100%;height:100%;min-height:0;display:flex;flex-direction:column;";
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
    // Wait for the one-time legacy IndexedDB copy before any library/loop/video
    // module can open the new database names.
    void migrateLegacyIndexedDatabases().finally(() => {
      if (mountedContainer === container) root.render(React.createElement(AppShell));
    });
  } else if (spicetifyDom && typeof spicetifyDom.render === "function") {
    // Older Spicetify ReactDOM fallback (legacy renderer). Still keeps the tree
    // mounted because we never unmount from this root on route changes.
    void migrateLegacyIndexedDatabases().finally(() => {
      spicetifyDom.render(React.createElement(AppShell), container);
    });
    rootInstance = {
      unmount: () => {
        try {
          spicetifyDom.unmountComponentAtNode?.(container);
        } catch {}
      },
    };
  } else {
    // Last-resort diagnostic if the host runtime is unexpectedly missing ReactDOM.
    container.textContent = "DAWgify could not initialise its React runtime.";
    console.error("[DAWgify] ReactDOM runtime not available");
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
      // Route is leaving DAWgify. Park the live tree instead of unmounting it
      // so audio playback, transport, selected tab and Hub connection survive.
      if (container.parentNode && container.parentNode !== parkingLot) {
        try {
          ensureParkingLot().appendChild(container);
        } catch {}
      }
    };
  }, []);

  // Spicetify themes can turn `main-view-container` into a scroll-through layout
  // where 100% height resolves to the whole document and the inner workspace
  // never scrolls (breaking sticky transport/ruler). Measure the actual scroll
  // viewport and the floating now-playing bar instead of trusting 100%.
  useEffect(() => {
    const slot = slotRef.current;
    if (!slot) return;

    let frame = 0;
    const findScrollNode = (): HTMLElement | null => {
      let node = slot.parentElement;
      while (node) {
        const style = window.getComputedStyle(node);
        if (/(auto|scroll)/.test(style.overflowY) && node.clientHeight > 0) return node;
        node = node.parentElement;
      }
      return null;
    };

    const measure = () => {
      const scrollNode = findScrollNode();
      const bar = document.querySelector<HTMLElement>(".Root__now-playing-bar");
      const slotRect = slot.getBoundingClientRect();
      let height = scrollNode?.clientHeight || window.innerHeight;
      if (bar) {
        const top = scrollNode ? scrollNode.getBoundingClientRect().top : slotRect.top;
        const barRect = bar.getBoundingClientRect();
        // A floating player bar overlaps the scroll viewport; keep the studio
        // above it so the workspace can scroll internally and sticky headers work.
        if (barRect.top > top + 120 && barRect.top <= window.innerHeight + 1) {
          height = Math.min(height, barRect.top - top);
        }
      }
      const fitted = Math.max(240, Math.floor(height));
      slot.style.height = `${fitted}px`;
      slot.style.minHeight = "0";
      slot.style.flex = "0 0 auto";
    };

    const schedule = () => {
      if (frame) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };

    schedule();
    // Themes/Spicetify apply layout CSS after mount; re-measure after late layout.
    const timers = [120, 600, 1800].map((ms) => window.setTimeout(schedule, ms));
    window.addEventListener("resize", schedule);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    const scrollNode = findScrollNode();
    if (scrollNode) observer?.observe(scrollNode);
    if (document.body) observer?.observe(document.body);
    if (document.documentElement) observer?.observe(document.documentElement);
    const bar = document.querySelector<HTMLElement>(".Root__now-playing-bar");
    if (bar) observer?.observe(bar);
    const mainView = document.querySelector<HTMLElement>(".main-view-container");
    if (mainView) observer?.observe(mainView);
    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(schedule)
        : null;
    mutationObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    if (document.body) {
      mutationObserver?.observe(document.body, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    }
    return () => {
      if (frame) cancelAnimationFrame(frame);
      timers.forEach((timer) => window.clearTimeout(timer));
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);

  return (
    <div
      ref={slotRef}
      className="cl-persistent-slot"
      style={{
        width: "100%",
        height: "100%",
        minHeight: 0,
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
