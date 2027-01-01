/**
 * Expandable chlorinator telemetry bar and stateful single-RPC pool output override (`0`–`100`%).
 */

import { clamp } from "./gauge";
import type { Body, ChlorinatorAlert, ChlorinatorPolicyInfo, ChlorinatorStatus } from "./protocol";

/** Minimum chlorinator output percentage accepted by the controller. */
const MIN_OUTPUT_PERCENT = 0;
/** Maximum chlorinator output percentage accepted by the controller. */
const MAX_OUTPUT_PERCENT = 100;
/** Maximum time (ms) to show a syncing spinner before reverting to server-reported output. */
const PENDING_SYNC_TIMEOUT_MS = 8000;

/** DOM element references for the chlorinator card in `v2/pool.html`. */
export interface ChlorinatorElements {
  readonly card: HTMLElement;
  readonly header: HTMLButtonElement;
  readonly summary: HTMLElement;
  readonly salt: HTMLElement;
  readonly alerts: HTMLElement;
  readonly drawer: HTMLElement;
  readonly policyNote: HTMLElement;
  readonly input: HTMLInputElement;
  readonly setButton: HTMLButtonElement;
  readonly minusButton: HTMLButtonElement;
  readonly slider: HTMLInputElement;
  readonly plusButton: HTMLButtonElement;
}

/** Host callbacks integrating {@link setupChlorinatorControl} with API dispatch and error toasts. */
export interface ChlorinatorCallbacks {
  /** Sends a single `POST /pool/chlorinator` request for `POOL`; resolves when the HTTP request succeeds. */
  onCommit: (outputPercent: number) => Promise<void>;
  /** Shows a validation or request-failure message to the user. */
  onError: (message: string) => void;
}

/** Handle returned by {@link setupChlorinatorControl} for rendering status and resetting sync state. */
export interface ChlorinatorControl {
  /**
   * Renders the chlorinator card from the latest controller status, hiding the card when
   * `status` is `null` and suppressing `LOW_FLOW` while the pump is not running.
   * Shows `Spa X%` in the collapsed header while Spa is active, and `Pool Y%` otherwise.
   * @param status - Latest chlorinator telemetry, or `null` if no chlorinator is present.
   * @param activeBody - Currently active circulating body, or `null` when idle.
   * @param pumpRunning - Whether the pump is currently running (`speedInRpm > 0` or a body is active).
   */
  render: (status: ChlorinatorStatus | null, activeBody: Body | null, pumpRunning: boolean) => void;

  /** Updates the optional auto-policy hint shown under the Pool output control. */
  setPolicy: (policy: ChlorinatorPolicyInfo) => void;

  /** Cancels any in-flight optimistic sync timer (called on unreachable/disconnected transitions). */
  clearPending: () => void;
}

/** An in-flight pool chlorinator output update awaiting SSE confirmation. */
interface PendingOutput {
  readonly value: number;
  readonly timerId: number;
}

/** Formats a {@link ChlorinatorAlert} enum value as a concise label and severity class. */
function formatAlert(alert: ChlorinatorAlert): { label: string; severity: "warn" | "danger" } {
  switch (alert) {
    case "LOW_FLOW": return { label: "Low Flow", severity: "danger" };
    case "LOW_SALT": return { label: "Low Salt", severity: "warn" };
    case "VERY_LOW_SALT": return { label: "Very Low Salt", severity: "danger" };
    case "HIGH_CURRENT": return { label: "High Current", severity: "danger" };
    case "CLEAN_CELL": return { label: "Clean Cell", severity: "warn" };
    case "LOW_VOLTAGE": return { label: "Low Voltage", severity: "danger" };
    case "WATER_TEMP_LOW": return { label: "Cold Cutoff", severity: "warn" };
  }
}

/**
 * Wires the collapsible chlorinator status card and Pool output override controls
 * (slider, `−`/`+` 1% nudges, direct numeric input, and explicit single-RPC `Set` button).
 */
export function setupChlorinatorControl(
  el: ChlorinatorElements,
  callbacks: ChlorinatorCallbacks,
): ChlorinatorControl {
  let expanded = false;
  let lastStatus: ChlorinatorStatus | null = null;
  let lastActiveBody: Body | null = null;
  let lastPumpRunning = false;

  /** Last server-reported pool chlorinator output (`0`–`100`), or `null` before first status. */
  let serverValue: number | null = null;
  /** Unsaved local draft value (`0`–`100`), or `null` when matching the baseline. */
  let draftValue: number | null = null;
  /** In-flight optimistic commit awaiting SSE confirmation, or `null` when synced. */
  let pending: PendingOutput | null = null;

  /** Cancels the fallback sync timer, if any. */
  function clearPending(): void {
    if (pending !== null) {
      window.clearTimeout(pending.timerId);
      pending = null;
    }
  }

  /** Returns the current baseline output (`pending` if syncing, otherwise `serverValue`). */
  function getBaseline(): number | null {
    return pending !== null ? pending.value : serverValue;
  }

  /** Returns the value currently displayed in the slider and numeric input. */
  function getDisplayedValue(): number {
    return draftValue ?? getBaseline() ?? 0;
  }

  /** Updates the slider, numeric input, `−`/`+` buttons, and `Set` button state. */
  function renderControls(): void {
    const baseline = getBaseline();
    const displayed = getDisplayedValue();
    const isDirty = draftValue !== null && draftValue !== baseline;
    const isSyncing = pending !== null && !isDirty;

    el.slider.value = String(displayed);

    // Avoid clobbering the text box mid-keystroke while focused
    if (document.activeElement !== el.input) {
      el.input.value = String(displayed);
    }
    el.input.classList.toggle("dirty", isDirty);

    el.minusButton.disabled = displayed <= MIN_OUTPUT_PERCENT;
    el.plusButton.disabled = displayed >= MAX_OUTPUT_PERCENT;

    el.setButton.classList.toggle("syncing", isSyncing);
    el.setButton.disabled = !isDirty && !isSyncing;
  }

  /** Updates the collapsed summary row, filtered alert pills, and drawer controls. */
  function renderAll(): void {
    if (lastStatus === null) {
      el.card.classList.add("hidden");
      return;
    }

    el.card.classList.remove("hidden");

    const poolDisplay = pending?.value ?? lastStatus.poolOutputPercent;
    el.summary.textContent = lastActiveBody === "SPA"
      ? `Spa ${lastStatus.spaOutputPercent}%`
      : `Pool ${poolDisplay}%`;
    el.salt.textContent = `${lastStatus.saltPpm.toLocaleString()} ppm`;

    // Suppress LOW_FLOW when circulation/pump is off; always show all other chlorinator alerts
    const visibleAlerts = lastStatus.alerts.filter((a) => lastPumpRunning || a !== "LOW_FLOW");
    el.alerts.replaceChildren();
    if (visibleAlerts.length > 0) {
      for (const alert of visibleAlerts) {
        const info = formatAlert(alert);
        const pill = document.createElement("span");
        pill.className = `alert-pill ${info.severity}`;
        pill.textContent = info.label;
        el.alerts.append(pill);
      }
      el.alerts.classList.remove("hidden");
    } else {
      el.alerts.classList.add("hidden");
    }

    renderControls();
  }

  /** Updates the local unsaved draft without sending an RPC. */
  function setDraft(value: number): void {
    const clamped = clamp(Math.round(value), MIN_OUTPUT_PERCENT, MAX_OUTPUT_PERCENT);
    const baseline = getBaseline();
    draftValue = clamped === baseline ? null : clamped;
    if (document.activeElement !== el.input) {
      el.input.value = String(clamped);
    }
    renderControls();
  }

  /** Parses and commits the draft pool output, firing strictly one RPC. */
  function commit(): void {
    let targetValue: number | null = draftValue;
    if (document.activeElement === el.input || el.input.value.trim() !== String(getDisplayedValue())) {
      const raw = el.input.value.trim();
      const parsed = Number.parseInt(raw, 10);
      if (raw === "" || !Number.isFinite(parsed) || String(parsed) !== raw.replace(/^0+(?=\d)/, "")) {
        callbacks.onError("Enter a whole number (0–100)");
        el.input.value = String(getDisplayedValue());
        return;
      }
      if (parsed < MIN_OUTPUT_PERCENT || parsed > MAX_OUTPUT_PERCENT) {
        callbacks.onError(`Chlorinator output must be ${MIN_OUTPUT_PERCENT}–${MAX_OUTPUT_PERCENT}%`);
        el.input.value = String(getDisplayedValue());
        return;
      }
      targetValue = parsed;
    }

    if (targetValue === null) return;
    if (targetValue === serverValue && pending === null) {
      draftValue = null;
      renderControls();
      return;
    }

    clearPending();
    draftValue = null;
    el.input.blur();

    const nextPending: PendingOutput = {
      value: targetValue,
      timerId: window.setTimeout(() => {
        if (pending !== nextPending) return;
        pending = null;
        renderAll();
      }, PENDING_SYNC_TIMEOUT_MS),
    };
    pending = nextPending;
    renderAll();

    callbacks.onCommit(targetValue).catch((err) => {
      console.error(err);
      if (pending !== nextPending) return;
      clearPending();
      renderAll();
      callbacks.onError("Failed to set chlorinator output");
    });
  }

  /** Toggles the expanded control drawer, discarding any unsaved draft on collapse. */
  el.header.addEventListener("click", () => {
    expanded = !expanded;
    el.card.classList.toggle("expanded", expanded);
    el.drawer.classList.toggle("hidden", !expanded);
    el.header.setAttribute("aria-expanded", String(expanded));
    if (!expanded) {
      draftValue = null;
      renderAll();
    }
  });

  el.slider.addEventListener("input", () => {
    setDraft(Number(el.slider.value));
    el.input.value = el.slider.value;
  });

  el.minusButton.addEventListener("click", () => {
    const next = getDisplayedValue() - 1;
    setDraft(next);
    el.input.value = String(clamp(next, MIN_OUTPUT_PERCENT, MAX_OUTPUT_PERCENT));
  });

  el.plusButton.addEventListener("click", () => {
    const next = getDisplayedValue() + 1;
    setDraft(next);
    el.input.value = String(clamp(next, MIN_OUTPUT_PERCENT, MAX_OUTPUT_PERCENT));
  });

  el.input.addEventListener("focus", () => {
    el.input.select();
  });

  el.input.addEventListener("input", () => {
    const digits = el.input.value.replace(/[^0-9]/g, "");
    el.input.value = digits;
    if (digits === "") return;
    const parsed = Number.parseInt(digits, 10);
    if (parsed >= MIN_OUTPUT_PERCENT && parsed <= MAX_OUTPUT_PERCENT) {
      setDraft(parsed);
    }
  });

  el.input.addEventListener("keydown", (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      draftValue = null;
      el.input.blur();
      renderControls();
    }
  });

  el.input.addEventListener("blur", () => {
    const raw = el.input.value.trim();
    const parsed = Number.parseInt(raw, 10);
    if (raw !== "" && Number.isFinite(parsed) && parsed >= MIN_OUTPUT_PERCENT && parsed <= MAX_OUTPUT_PERCENT) {
      setDraft(parsed);
    } else {
      el.input.value = String(getDisplayedValue());
    }
  });

  el.setButton.addEventListener("click", commit);

  return {
    render(status, activeBody, pumpRunning): void {
      lastStatus = status;
      lastActiveBody = activeBody;
      lastPumpRunning = pumpRunning;

      if (status !== null) {
        serverValue = status.poolOutputPercent;
        if (pending !== null && pending.value === serverValue) {
          clearPending();
        }
        if (draftValue !== null && draftValue === getBaseline()) {
          draftValue = null;
        }
      }

      renderAll();
    },

    setPolicy(policy): void {
      if (policy.configured) {
        el.policyNote.textContent =
          `Auto policy (${policy.minTemp}°→${policy.minOutput}%, ${policy.maxTemp}°→${policy.maxOutput}%) · Set overrides for today`;
        el.policyNote.classList.remove("hidden");
      } else {
        el.policyNote.classList.add("hidden");
      }
    },

    clearPending,
  };
}
