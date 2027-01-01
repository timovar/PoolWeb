/**
 * SVG speedometer arc geometry and rendering for the water-temperature thermostat gauge.
 */

import type { Body } from "./protocol";

/** Inclusive temperature range in °F. */
export interface TempRange {
  /** Lower bound in °F (inclusive). */
  readonly min: number;
  /** Upper bound in °F (inclusive). */
  readonly max: number;
}

/** Lower endpoint of the speedometer gauge scale in °F. */
export const MIN_WATER_TEMP = 30;
/** Upper endpoint of the speedometer gauge scale in °F. */
export const MAX_WATER_TEMP = 110;

/** Default highlighted setpoint band on the arc and magnifier scrub range (in °F) per body. */
export const BODY_TEMP_RANGES: Readonly<Record<Body, TempRange>> = {
  SPA: { min: 92, max: 104 },
  POOL: { min: 68, max: 92 },
};

/**
 * SVG speedometer arc geometry within the `336 × 144` viewBox (angles in degrees, measured
 * clockwise from +x so `205°` is upper-left and `335°` is upper-right—a `130°` sweep).
 */
const ARC_CX = 168;
const ARC_CY = 132;
const ARC_R = 112;
const ARC_START_DEG = 205; // Maps to MIN_WATER_TEMP (30°F)
const ARC_END_DEG = 335;   // Maps to MAX_WATER_TEMP (110°F)

/**
 * Clamps `value` to the inclusive range `[min, max]`.
 * @param value - Number to clamp.
 * @param min - Lower bound (inclusive).
 * @param max - Upper bound (inclusive).
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Maps a water temperature (°F), clamped to `[MIN_WATER_TEMP, MAX_WATER_TEMP]`, to an arc angle in degrees. */
function tempToAngle(temp: number): number {
  const ratio = (clamp(temp, MIN_WATER_TEMP, MAX_WATER_TEMP) - MIN_WATER_TEMP)
    / (MAX_WATER_TEMP - MIN_WATER_TEMP);
  return ARC_START_DEG + ratio * (ARC_END_DEG - ARC_START_DEG);
}

/** Converts polar coordinates (`angleDeg` clockwise from +x in SVG space) to Cartesian `(x, y)`. */
function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

/** Builds an SVG path `d` string for a clockwise circular arc from `startDeg` to `endDeg`. */
function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(cx, cy, r, startDeg);
  const end = polarToCartesian(cx, cy, r, endDeg);
  const largeArcFlag = endDeg - startDeg <= 180 ? "0" : "1";
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

/** SVG element handles that make up the speedometer thermostat gauge in `pool.html`. */
export interface GaugeElements {
  /** Static full-range (`30°–110°F`) background track path. */
  readonly arcTrack: SVGPathElement;
  /** Highlighted typical-setpoint band for the active body. */
  readonly arcZone: SVGPathElement;
  /** Foreground fill path representing current water temperature. */
  readonly arcFill: SVGPathElement;
  /** Circular marker dot indicating the current seek temperature. */
  readonly arcTargetMarker: SVGCircleElement;
}

/**
 * Draws the static full-range (`30°–110°F`) background arc track. Call once on startup.
 * @param elements - SVG gauge element references.
 */
export function initGaugeTrack(elements: GaugeElements): void {
  elements.arcTrack.setAttribute("d", describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG, ARC_END_DEG));
}

/**
 * Updates the speedometer gauge for the active body: target-zone band (hidden when unheated),
 * current water-temperature fill (amber while heating, teal otherwise), and target-setpoint
 * marker dot (hidden when unheated or `seekTemp` is `null`).
 * @param elements - SVG gauge element references.
 * @param body - Active body used to select the highlighted target-zone band.
 * @param waterTemp - Current water temperature in °F (clamped to a minimum `0.5°` arc sweep).
 * @param seekTemp - Displayed target temperature in °F, or `null` to hide the target marker.
 * @param heaterOn - Whether the heater is actively running (controls fill color).
 * @param heated - Whether the active body has a heater configured (hides setpoint band & marker if `false`).
 */
export function renderGauge(
  elements: GaugeElements,
  body: Body,
  waterTemp: number,
  seekTemp: number | null,
  heaterOn: boolean,
  heated = true,
): void {
  if (heated) {
    const zone = BODY_TEMP_RANGES[body];
    elements.arcZone.setAttribute(
      "d",
      describeArc(ARC_CX, ARC_CY, ARC_R, tempToAngle(zone.min), tempToAngle(zone.max)),
    );
    elements.arcZone.classList.remove("hidden");
  } else {
    elements.arcZone.classList.add("hidden");
  }

  const fillEnd = Math.max(ARC_START_DEG + 0.5, tempToAngle(waterTemp));
  elements.arcFill.setAttribute("d", describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG, fillEnd));
  elements.arcFill.style.stroke = heated && heaterOn ? "var(--heat-color)" : "var(--cool-color)";

  if (heated && seekTemp !== null) {
    const markerPos = polarToCartesian(ARC_CX, ARC_CY, ARC_R, tempToAngle(seekTemp));
    elements.arcTargetMarker.setAttribute("cx", markerPos.x.toFixed(2));
    elements.arcTargetMarker.setAttribute("cy", markerPos.y.toFixed(2));
    elements.arcTargetMarker.classList.remove("hidden");
  } else {
    elements.arcTargetMarker.classList.add("hidden");
  }
}
