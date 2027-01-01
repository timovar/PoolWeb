/**
 * Inline SVG icon helpers for dynamically configured pool features.
 */

import type { Feature } from "./protocol";

/**
 * Creates a decorative 24×24 inline SVG icon heuristically matched to a feature's enum name or
 * display label, falling back to a generic power icon when no keyword matches.
 * @param feature - Underlying controller feature enum name (e.g. `HEAT_BOOST`, `AUX1`).
 * @param name - Human-readable feature display name (e.g. `"Light"`, `"Jets"`).
 * @returns Newly created `<svg class="toggle-icon">` element marked `aria-hidden="true"`.
 */
export function createFeatureIconSvg(feature: Feature, name: string): SVGSVGElement {
  const lower = `${feature} ${name}`.toLowerCase();
  let paths: string;

  if (lower.includes("light")) {
    paths = '<path d="M9 18h6"/><path d="M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V16h8v-1.3A7 7 0 0 0 12 2Z"/>';
  } else if (lower.includes("jet")) {
    paths = '<path d="M3 12h13"/><path d="M13 8l4 4-4 4"/><path d="M6 7h6"/><path d="M6 17h6"/>';
  } else if (lower.includes("spill") || lower.includes("fall") || lower.includes("fountain")) {
    paths = '<path d="M4 6h10a4 4 0 0 1 4 4v8"/><path d="M4 10h8a2 2 0 0 1 2 2v6"/><path d="M12 18h8"/>';
  } else if (lower.includes("blow") || lower.includes("air")) {
    paths = '<path d="M9.59 4.59A2 2 0 1 1 11 8H2"/><path d="M12.59 19.41A2 2 0 1 0 14 16H2"/><path d="M17.73 7.73A2.5 2.5 0 1 1 19.5 12H2"/>';
  } else if (lower.includes("heat") || lower.includes("boost")) {
    paths = '<path d="M12 2c1 3 5 5.2 5 10a5 5 0 1 1-10 0c0-2.5 1.3-4.6 3-6.5.2 1.8 1.2 2.8 2 3.2-.3-2.3.1-4.6 0-6.7Z"/>';
  } else {
    paths = '<path d="M12 2v8"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>';
  }

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "toggle-icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.innerHTML = paths;
  return svg;
}
