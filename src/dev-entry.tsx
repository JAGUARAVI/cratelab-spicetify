import React from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "./ui/AppShell";
import cssText from "./ui/styles.css";

const style = document.createElement("style");
style.id = "cratelab-styles";
style.textContent = cssText;
document.head.appendChild(style);

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(React.createElement(AppShell));
}
