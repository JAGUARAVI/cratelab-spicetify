import React from "react";
import { AppShell } from "./ui/AppShell";
import cssText from "./ui/styles.css";

function injectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById("cratelab-styles")) return;
  const style = document.createElement("style");
  style.id = "cratelab-styles";
  style.textContent = cssText;
  document.head.appendChild(style);
}

/**
 * Spicetify Custom App global render() entry point.
 */
export function render() {
  injectStyles();
  return React.createElement(AppShell);
}

// Expose render globally for Spicetify's CustomApp loader
(globalThis as any).render = render;
