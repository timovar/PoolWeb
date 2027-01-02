/**
 * PoolWeb `v2` client entry point: wires DOM controls, status rendering, optimistic
 * seek-temperature synchronization, and the live SSE connection.
 */

import {
  PoolConnection,
  setBodyState,
  setChlorinatorOutput,
  setFeatureState,
  setPreset,
  setSeekTemp,
} from "./api";
import { setupChlorinatorControl } from "./chlorinatorControl";
import { initGaugeTrack, renderGauge } from "./gauge";
import { createFeatureIconSvg } from "./icons";
import { setupPresetControls } from "./presets";
import type {
  ActivePoolStatus,
  Body,
  Feature,
  FeatureConfig,
  HeatSource,
  InactivePoolStatus,
  PoolStatus,
  PresetMap,
  PresetSlot,
  PumpStatus,
  ReachablePoolStatus,
  SystemCondition,
} from "./protocol";
import { setupSeekControl } from "./seekControl";

/** Maximum time (ms) to display an optimistic seek temperature before reverting to server state. */
const PENDING_SYNC_TIMEOUT_MS = 8000;
/** Duration (ms) a transient toast message remains visible before fading out. */
const TOAST_DURATION_MS = 2400;

/** Mutually exclusive top-level screens managed by {@link showView}. */
type ViewName = "loading" | "normal" | "stale" | "disconnected";

/** Runtime binding between a server-configured feature and its dynamically created toggle button. */
interface FeatureControl {
  /** Underlying controller feature enum name. */
  readonly feature: Feature;
  /** Whether the button should be hidden whenever neither body is active. */
  readonly activeOnly: boolean;
  /** Rendered toggle button inside `#featureGrid`. */
  readonly button: HTMLButtonElement;
}

/** An optimistic seek-temperature edit awaiting SSE confirmation from the controller. */
interface PendingSeek {
  /** Body whose setpoint was edited. */
  readonly body: Body;
  /** Optimistic target temperature in °F. */
  readonly temp: number;
  /** Fallback timeout handle that reverts `pendingSeek` if confirmation never arrives. */
  readonly timerId: number;
}

/**
 * Looks up a required DOM element by ID, throwing immediately at startup if absent.
 * @param id - HTML `id` attribute (without leading `#`).
 */
function requireElement<T extends Element>(id: string): T {
  const element = document.getElementById(id);
  if (!element) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return element as unknown as T;
}

/** Cached references to static DOM elements defined in `v2/pool.html`. */
const el = {
  loadingView: requireElement<HTMLElement>("loadingView"),
  normalView: requireElement<HTMLElement>("normalView"),
  staleView: requireElement<HTMLElement>("staleView"),
  disconnectedView: requireElement<HTMLElement>("disconnectedView"),

  airTempBadge: requireElement<HTMLElement>("airTempBadge"),
  heaterBadge: requireElement<HTMLElement>("heaterBadge"),
  heaterBadgeText: requireElement<HTMLElement>("heaterBadgeText"),
  conditionBanner: requireElement<HTMLElement>("conditionBanner"),

  poolButton: requireElement<HTMLButtonElement>("poolButton"),
  spaButton: requireElement<HTMLButtonElement>("spaButton"),

  thermostatCard: requireElement<HTMLElement>("thermostatCard"),
  arcTrack: requireElement<SVGPathElement>("arcTrack"),
  arcZone: requireElement<SVGPathElement>("arcZone"),
  arcFill: requireElement<SVGPathElement>("arcFill"),
  arcTargetMarker: requireElement<SVGCircleElement>("arcTargetMarker"),
  presetBtn0: requireElement<HTMLButtonElement>("presetBtn0"),
  presetBtn1: requireElement<HTMLButtonElement>("presetBtn1"),
  waterTempVal: requireElement<HTMLElement>("waterTempVal"),
  seekRow: requireElement<HTMLElement>("seekRow"),
  seekPill: requireElement<HTMLElement>("seekPill"),
  seekTempVal: requireElement<HTMLElement>("seekTempVal"),
  seekInput: requireElement<HTMLInputElement>("seekInput"),
  etaLine: requireElement<HTMLElement>("etaLine"),
  magnifierPopover: requireElement<HTMLElement>("magnifierPopover"),
  magnifierTrack: requireElement<HTMLElement>("magnifierTrack"),

  inactiveCard: requireElement<HTMLElement>("inactiveCard"),
  inactiveSetpoints: requireElement<HTMLElement>("inactiveSetpoints"),

  featureSection: requireElement<HTMLElement>("featureSection"),
  featureGrid: requireElement<HTMLElement>("featureGrid"),

  pumpCard: requireElement<HTMLElement>("pumpCard"),
  pumpSpeed: requireElement<HTMLElement>("pumpSpeed"),
  pumpPower: requireElement<HTMLElement>("pumpPower"),
  pumpFault: requireElement<HTMLElement>("pumpFault"),

  chlorinatorCard: requireElement<HTMLElement>("chlorinatorCard"),
  chlorinatorHeader: requireElement<HTMLButtonElement>("chlorinatorHeader"),
  chlorinatorSummary: requireElement<HTMLElement>("chlorinatorSummary"),
  chlorinatorSalt: requireElement<HTMLElement>("chlorinatorSalt"),
  chlorinatorAlerts: requireElement<HTMLElement>("chlorinatorAlerts"),
  chlorinatorDrawer: requireElement<HTMLElement>("chlorinatorDrawer"),
  chlorPolicyNote: requireElement<HTMLElement>("chlorPolicyNote"),
  chlorPoolInput: requireElement<HTMLInputElement>("chlorPoolInput"),
  chlorPoolSetBtn: requireElement<HTMLButtonElement>("chlorPoolSetBtn"),
  chlorPoolMinus: requireElement<HTMLButtonElement>("chlorPoolMinus"),
  chlorPoolSlider: requireElement<HTMLInputElement>("chlorPoolSlider"),
  chlorPoolPlus: requireElement<HTMLButtonElement>("chlorPoolPlus"),

  lastFreshDate: requireElement<HTMLElement>("lastFreshDate"),
  reconnectCountdown: requireElement<HTMLElement>("reconnectCountdown"),
  lastServerContact: requireElement<HTMLElement>("lastServerContact"),
  reconnectButton: requireElement<HTMLButtonElement>("reconnectButton"),
  appToast: requireElement<HTMLElement>("appToast"),
};

/** Most recent `PoolStatus` received over SSE, or `null` before the first update arrives. */
let currentState: PoolStatus | null = null;
/** Local timestamp of the last `PoolStatus` update received from the server, or `null` if none yet. */
let lastServerContactDate: Date | null = null;
/** Current per-body temperature presets (°F), updated optimistically on save and synced via SSE. */
let currentPresets: PresetMap | null = null;
/** Last preset map confirmed by the server over SSE, used to revert if a save request fails. */
let confirmedPresets: PresetMap | null = null;
/** Monotonic counter incremented on each preset save/sync to prevent stale failures from reverting newer saves. */
let presetGeneration = 0;
/** Rendered dynamic feature buttons in server-configured display order. */
let featureControls: FeatureControl[] = [];
/** JSON snapshot of the last rendered feature list, used to skip redundant DOM rebuilds. */
let currentFeaturesJson: string | null = null;
/** Active optimistic seek-temperature edit awaiting SSE confirmation, or `null` when synced. */
let pendingSeek: PendingSeek | null = null;
/** Live temperature (°F) previewed during a magnifier drag, or `null` when not dragging. */
let dragPreviewTemp: number | null = null;
/** Auto-dismiss timer handle for the currently visible toast, or `null` if hidden. */
let toastTimer: number | null = null;

/**
 * Shows a brief non-blocking status or error toast, replacing any toast currently visible.
 * @param message - Text to display in the toast pill.
 * @param isError - When `true`, applies error styling.
 */
function showToast(message: string, isError = false): void {
  el.appToast.textContent = message;
  el.appToast.classList.toggle("error", isError);
  el.appToast.classList.add("visible");
  if (toastTimer !== null) {
    window.clearTimeout(toastTimer);
  }
  toastTimer = window.setTimeout(() => {
    el.appToast.classList.remove("visible");
    toastTimer = null;
  }, TOAST_DURATION_MS);
}

/** Displays exactly one top-level screen (`loading`, `normal`, `stale`, or `disconnected`). */
function showView(view: ViewName): void {
  el.loadingView.classList.toggle("hidden", view !== "loading");
  el.normalView.classList.toggle("hidden", view !== "normal");
  el.staleView.classList.toggle("hidden", view !== "stale");
  el.disconnectedView.classList.toggle("hidden", view !== "disconnected");
}

/** Formats a controller {@link SystemCondition} enum value as a human-readable banner label. */
function formatCondition(cond: SystemCondition): string {
  switch (cond) {
    case "SERVICE_MODE": return "Service Mode";
    case "FREEZE_PROTECTION": return "Freeze Protection";
    case "DELAY_IN_PROGRESS": return "Delay in Progress";
  }
}

/** Maps a body's configured heat source and live `heaterOn` state to its header badge label and CSS class. */
function formatHeatBadge(heatSrc: HeatSource, heaterOn: boolean): { text: string; cls: "heating" | "standby" | "neutral" } {
  if (heatSrc === "UNHEATED") {
    return { text: "Unheated", cls: "neutral" };
  }
  const labels: Record<Exclude<HeatSource, "UNHEATED">, string> = {
    HEATER: "Heater",
    SOLAR: "Solar",
    SOLAR_PREF: "Solar Pref",
  };
  const prefix = labels[heatSrc];
  return heaterOn
    ? { text: `${prefix} On`, cls: "heating" }
    : { text: `${prefix} Standby`, cls: "standby" };
}

/** Formats an ISO-8601 timestamp or Unix epoch-seconds value as a short local clock time, or `null` if absent/invalid. */
function formatEta(estimatedSetpointTime: string | number | null): string | null {
  if (estimatedSetpointTime === null) return null;
  const date = typeof estimatedSetpointTime === "number"
    ? new Date(estimatedSetpointTime * 1000)
    : new Date(estimatedSetpointTime);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** Returns the active body's configured heat source. */
function getActiveHeatSource(status: ActivePoolStatus): HeatSource {
  return status.activeBody === "POOL" ? status.poolHeatSource : status.spaHeatSource;
}

/** Returns the active body if it has a heater configured (non-`UNHEATED`), or `null` otherwise. */
function getActiveHeatedBody(status: PoolStatus | null): Body | null {
  if (status === null || status.statusType !== "ActivePoolStatus") return null;
  return getActiveHeatSource(status) === "UNHEATED" ? null : status.activeBody;
}

/** Returns the active body's server-reported seek temperature (°F), or `null` if inactive/unreachable. */
function getServerSeekTemp(status: PoolStatus | null): number | null {
  if (status === null || status.statusType !== "ActivePoolStatus") return null;
  return status.activeBody === "POOL" ? status.poolSeekTemperature : status.spaSeekTemperature;
}

/**
 * Returns the seek temperature (°F) to display, giving precedence to an in-progress drag preview,
 * then an unconfirmed optimistic edit for the active body, and finally the server-reported value.
 */
function getDisplayedSeekTemp(): number | null {
  if (dragPreviewTemp !== null) return dragPreviewTemp;
  if (
    pendingSeek !== null
    && currentState !== null
    && currentState.statusType === "ActivePoolStatus"
    && pendingSeek.body === currentState.activeBody
  ) {
    return pendingSeek.temp;
  }
  return getServerSeekTemp(currentState);
}

/** Cancels any unconfirmed optimistic seek-temperature edit and its fallback timeout. */
function clearPendingSeek(): void {
  if (pendingSeek !== null) {
    window.clearTimeout(pendingSeek.timerId);
    pendingSeek = null;
  }
}

/**
 * Builds the dynamic feature button grid from the server's feature list (no-oping if unchanged),
 * and re-applies the latest reachable pool status if one has already arrived.
 * @param features - Ordered feature list returned by `/pool/features`.
 */
function setFeatures(features: readonly FeatureConfig[]): void {
  const json = JSON.stringify(features);
  if (json === currentFeaturesJson) return;
  currentFeaturesJson = json;

  el.featureGrid.replaceChildren();
  featureControls = [];

  for (const f of features) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toggle-btn feature-btn";
    button.setAttribute("aria-pressed", "false");
    button.append(createFeatureIconSvg(f.feature, f.name));

    const label = document.createElement("span");
    label.className = "toggle-label";
    label.textContent = f.name;
    button.append(label);

    button.addEventListener("click", () => toggleFeature(f.feature));
    el.featureGrid.append(button);
    featureControls.push({ feature: f.feature, activeOnly: f.activeOnly, button });
  }

  if (currentState !== null && currentState.statusType !== "UnreachablePoolStatus") {
    updateFeatureControls(currentState);
  }
}

/**
 * Syncs feature button active states and hides `activeOnly` features whenever neither body is active,
 * collapsing the feature section altogether if no features remain visible.
 */
function updateFeatureControls(poolState: ReachablePoolStatus): void {
  const isActive = poolState.statusType === "ActivePoolStatus";
  let visibleCount = 0;

  for (const fc of featureControls) {
    const visible = isActive || !fc.activeOnly;
    fc.button.classList.toggle("hidden", !visible);
    if (visible) visibleCount++;
    const isOn = poolState.activeFeatures.includes(fc.feature);
    fc.button.classList.toggle("on", isOn);
    fc.button.setAttribute("aria-pressed", String(isOn));
  }

  el.featureGrid.classList.toggle("single-item", visibleCount === 1);
  el.featureSection.classList.toggle("hidden", visibleCount === 0);
}

/** Shows the transient controller-conditions banner when any conditions are active. */
function renderConditions(conditions: readonly SystemCondition[]): void {
  if (conditions.length > 0) {
    el.conditionBanner.textContent = conditions.map(formatCondition).join(" · ");
    el.conditionBanner.classList.remove("hidden");
  } else {
    el.conditionBanner.classList.add("hidden");
  }
}

/** Updates the Pool and Spa body toggle buttons to reflect `activeBody` (or neither if `null`). */
function renderBodyButtons(activeBody: Body | null): void {
  const poolOn = activeBody === "POOL";
  const spaOn = activeBody === "SPA";
  el.poolButton.classList.toggle("on", poolOn);
  el.poolButton.setAttribute("aria-pressed", String(poolOn));
  el.spaButton.classList.toggle("on", spaOn);
  el.spaButton.setAttribute("aria-pressed", String(spaOn));
}

/** Clears any pending optimistic seek edit once confirmed by the server or invalidated by a body/heat change. */
function reconcilePendingSeek(status: ReachablePoolStatus): void {
  if (pendingSeek === null) return;
  if (
    getActiveHeatedBody(status) !== pendingSeek.body
    || getServerSeekTemp(status) === pendingSeek.temp
  ) {
    clearPendingSeek();
  }
}

/**
 * Renders the header heat badge, speedometer gauge, water/seek readouts, preset buttons, and ETA
 * for an active body. When the active body is `UNHEATED`, hides seek controls and preset buttons.
 */
function renderActiveThermostat(status: ActivePoolStatus): void {
  el.thermostatCard.classList.remove("hidden");
  el.inactiveCard.classList.add("hidden");

  const heatSrc = getActiveHeatSource(status);
  const heated = heatSrc !== "UNHEATED";
  const badge = formatHeatBadge(heatSrc, status.heaterOn);
  el.heaterBadge.className = `status-badge ${badge.cls}`;
  el.heaterBadgeText.textContent = badge.text;

  el.thermostatCard.classList.toggle("unheated", !heated);
  el.seekRow.classList.toggle("hidden", !heated);

  const displayedSeek = heated ? getDisplayedSeekTemp() : null;
  renderGauge(el, status.activeBody, status.waterTemp, displayedSeek, status.heaterOn, heated);
  el.waterTempVal.textContent = String(status.waterTemp);

  if (displayedSeek !== null) {
    el.seekTempVal.textContent = `${displayedSeek}°`;
    el.seekPill.setAttribute("aria-valuenow", String(displayedSeek));
  }

  const isSyncing = heated && pendingSeek !== null && dragPreviewTemp === null;
  el.seekPill.classList.toggle("syncing", isSyncing);

  presetControls.render(status.activeBody, currentPresets, displayedSeek, status.heaterOn, heated);

  const eta = heated && status.heaterOn ? formatEta(status.estimatedSetpointTime) : null;
  if (eta !== null && displayedSeek !== null) {
    el.etaLine.textContent = `Est. ${displayedSeek}° at ${eta}`;
    el.etaLine.classList.remove("hidden");
  } else {
    el.etaLine.classList.add("hidden");
  }
}

/** Renders the standby card and saved setpoints (for heated bodies only) when neither body is circulating. */
function renderInactiveStandby(status: InactivePoolStatus): void {
  el.thermostatCard.classList.add("hidden");
  el.inactiveCard.classList.remove("hidden");

  el.heaterBadge.className = "status-badge neutral";
  el.heaterBadgeText.textContent = "Off";

  const parts: string[] = [];
  if (status.poolHeatSource !== "UNHEATED") parts.push(`Pool set ${status.poolSeekTemperature}°`);
  if (status.spaHeatSource !== "UNHEATED") parts.push(`Spa set ${status.spaSeekTemperature}°`);
  el.inactiveSetpoints.textContent = parts.length > 0
    ? parts.join(" · ")
    : "Tap Pool or Spa above to circulate";
}

/** Renders the pump telemetry bar when a body is active or the pump is running/faulted while idle. */
function renderPump(pump: PumpStatus, isActive: boolean): void {
  const showPump = isActive || pump.speedInRpm > 0 || pump.powerInWatts > 0 || pump.errorCode !== 0;
  if (!showPump) {
    el.pumpCard.classList.add("hidden");
    return;
  }

  el.pumpCard.classList.remove("hidden");
  el.pumpSpeed.textContent = `${pump.speedInRpm.toLocaleString()} RPM`;
  el.pumpPower.textContent = `${pump.powerInWatts.toLocaleString()} W`;
  if (pump.errorCode !== 0) {
    el.pumpFault.textContent = `Fault 0x${pump.errorCode.toString(16).padStart(2, "0").toUpperCase()}`;
    el.pumpFault.classList.remove("hidden");
  } else {
    el.pumpFault.classList.add("hidden");
  }
}

/**
 * Reconciles the UI against `currentState`, clearing pending seek edits once acknowledged by
 * the controller or invalidated by a body or reachability change.
 */
function renderStatus(): void {
  if (currentState === null) return;

  if (currentState.statusType === "UnreachablePoolStatus") {
    clearPendingSeek();
    chlorinatorControl.clearPending();
    showView("stale");
    el.lastFreshDate.textContent = currentState.lastContact !== null
      ? new Date(currentState.lastContact).toLocaleString()
      : "NEVER";
    return;
  }

  showView("normal");
  el.airTempBadge.textContent = `Air ${currentState.airTemp}°`;
  renderConditions(currentState.conditions);
  updateFeatureControls(currentState);

  const activeBody: Body | null = currentState.statusType === "ActivePoolStatus"
    ? currentState.activeBody
    : null;
  renderBodyButtons(activeBody);
  reconcilePendingSeek(currentState);

  if (currentState.statusType === "ActivePoolStatus") {
    renderActiveThermostat(currentState);
  } else {
    renderInactiveStandby(currentState);
  }

  renderPump(currentState.pumpStatus, activeBody !== null);
  const pumpRunning = activeBody !== null || currentState.pumpStatus.speedInRpm > 0;
  chlorinatorControl.render(currentState.chlorinatorStatus, activeBody, pumpRunning);
}

/** Requests turning `body` off if it is currently active, or on otherwise. */
function toggleBody(body: Body): void {
  if (currentState === null || currentState.statusType === "UnreachablePoolStatus") return;
  const requestedState = (currentState.statusType === "ActivePoolStatus" && currentState.activeBody === body)
    ? "OFF"
    : "ON";
  setBodyState(body, requestedState).catch((err) => {
    console.error(err);
    showToast("Failed to update body state", true);
  });
}

/** Requests toggling `feature` relative to the latest server-reported `activeFeatures`. */
function toggleFeature(feature: Feature): void {
  if (currentState === null || currentState.statusType === "UnreachablePoolStatus") return;
  const isOn = currentState.activeFeatures.includes(feature);
  setFeatureState(feature, isOn ? "OFF" : "ON").catch((err) => {
    console.error(err);
    showToast("Failed to update feature", true);
  });
}

/**
 * Applies an optimistic seek-temperature update with a fallback timeout and sends a single
 * `/pool/seekTemp` request, reverting only if this request is still the active pending edit.
 * @param body - Active heated body captured when the edit started; ignored if no longer active/heated.
 * @param newTemp - Desired integer setpoint in °F.
 */
function commitSeekTemp(body: Body, newTemp: number): void {
  if (getActiveHeatedBody(currentState) !== body) {
    return;
  }
  if (newTemp === getServerSeekTemp(currentState) && pendingSeek === null) return;

  clearPendingSeek();
  const pending: PendingSeek = {
    body,
    temp: newTemp,
    timerId: window.setTimeout(() => {
      if (pendingSeek !== pending) return;
      pendingSeek = null;
      renderStatus();
    }, PENDING_SYNC_TIMEOUT_MS),
  };

  pendingSeek = pending;
  renderStatus();

  setSeekTemp(body, newTemp).catch((err) => {
    console.error(err);
    if (pendingSeek !== pending) return;
    clearPendingSeek();
    renderStatus();
    showToast("Failed to set temperature", true);
  });
}

/**
 * Optimistically updates preset `slot` for `body` to `targetTemp` (°F) and persists it via
 * `/pool/preset`, reverting to the last server-confirmed presets if the request fails.
 * @param body - Active heated body captured when the long-press began.
 * @param slot - Zero-based preset slot (`0` = left, `1` = right).
 * @param targetTemp - Integer preset temperature in °F.
 */
function savePreset(body: Body, slot: PresetSlot, targetTemp: number): void {
  if (currentPresets === null || getActiveHeatedBody(currentState) !== body) return;

  const gen = ++presetGeneration;
  const slots = currentPresets[body];
  const updatedPair: readonly [number, number] = slot === 0 ? [targetTemp, slots[1]] : [slots[0], targetTemp];
  currentPresets = { ...currentPresets, [body]: updatedPair };
  renderStatus();
  showToast(`Saved ${targetTemp}°`);

  setPreset(body, slot, targetTemp).catch((err) => {
    console.error(err);
    if (presetGeneration !== gen) return;
    currentPresets = confirmedPresets;
    renderStatus();
    showToast("Failed to save preset", true);
  });
}

// Bootstrap
initGaugeTrack(el);

const seekControl = setupSeekControl(el, {
  getActiveBody: () => getActiveHeatedBody(currentState),
  getDisplayedSeekTemp,
  onPreviewChange(previewTemp) {
    dragPreviewTemp = previewTemp;
    renderStatus();
  },
  onCommit: commitSeekTemp,
  onValidationError(message) {
    showToast(message, true);
  },
});

const presetControls = setupPresetControls([el.presetBtn0, el.presetBtn1], {
  getActiveHeatedBody: () => getActiveHeatedBody(currentState),
  getDisplayedSeekTemp,
  getPresets: () => currentPresets,
  onRecall(body, targetTemp) {
    dragPreviewTemp = null;
    seekControl.cancelEdit();
    commitSeekTemp(body, targetTemp);
  },
  onSave: savePreset,
});

const chlorinatorControl = setupChlorinatorControl(
  {
    card: el.chlorinatorCard,
    header: el.chlorinatorHeader,
    summary: el.chlorinatorSummary,
    salt: el.chlorinatorSalt,
    alerts: el.chlorinatorAlerts,
    drawer: el.chlorinatorDrawer,
    policyNote: el.chlorPolicyNote,
    input: el.chlorPoolInput,
    setButton: el.chlorPoolSetBtn,
    minusButton: el.chlorPoolMinus,
    slider: el.chlorPoolSlider,
    plusButton: el.chlorPoolPlus,
  },
  {
    onCommit: (outputPercent) => setChlorinatorOutput("POOL", outputPercent),
    onError(message) {
      showToast(message, true);
    },
  },
);

el.poolButton.addEventListener("click", () => toggleBody("POOL"));
el.spaButton.addEventListener("click", () => toggleBody("SPA"));

showView("loading");

const connection = PoolConnection.open({
  onFeatures: setFeatures,
  onChlorinatorPolicy(policy) {
    chlorinatorControl.setPolicy(policy);
  },
  onPresets(presets) {
    presetGeneration++;
    confirmedPresets = presets;
    currentPresets = presets;
    renderStatus();
  },
  onStatus(status) {
    if (getActiveHeatedBody(currentState) !== getActiveHeatedBody(status)) {
      dragPreviewTemp = null;
      seekControl.cancelEdit();
      presetControls.cancelHold();
    }
    currentState = status;
    lastServerContactDate = new Date();
    renderStatus();
  },
  onDisconnected(remainingSeconds) {
    dragPreviewTemp = null;
    seekControl.cancelEdit();
    presetControls.cancelHold();
    clearPendingSeek();
    chlorinatorControl.clearPending();
    showView("disconnected");
    el.reconnectCountdown.textContent = String(remainingSeconds);
    if (lastServerContactDate !== null) {
      el.lastServerContact.textContent = `Last update: ${lastServerContactDate.toLocaleString()}`;
      el.lastServerContact.classList.remove("hidden");
    } else {
      el.lastServerContact.classList.add("hidden");
    }
  },
});

el.reconnectButton.addEventListener("click", () => {
  connection.retryNow();
});
