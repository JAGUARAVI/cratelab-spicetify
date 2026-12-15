/**
 * Lightweight CSS tooltip for dense controls. Native `title` still exists on
 * most controls; this adds an accessible, styled bubble where the label needs
 * more than one short phrase.
 */

import React from "react";

interface TipProps {
  label: string;
  side?: "top" | "bottom";
  className?: string;
  children: React.ReactNode;
}

export const Tip: React.FC<TipProps> = ({ label, side = "top", className, children }) => (
  <span className={`cl-tip cl-tip-${side} ${className || ""}`} data-tip={label}>
    {children}
  </span>
);
