/**
 * Car-radio temperature preset buttons: short tap recalls a preset immediately,
 * and a 1.2s press-and-hold reprograms that slot with the current seek temperature.
 */

import type { Body, PresetMap, PresetSlot } from "./protocol";

/** Hold duration (ms) required to overwrite a preset button with the current seek temperature. */
const LONG_PRESS_MS = 1200;
/** Pointer movement (px) beyond which an in-progress preset hold is cancelled cleanly. */
const CANCEL_MOVE_PX = 12;

/** Host callbacks integrating {@link setupPresetControls} with application state and RPCs. */
export interface PresetControlCallbacks {
  /** Returns the currently active heated body, or `null` when unheated/inactive/unreachable. */
  getActiveHeatedBody: () => Body | null;
  /** Returns the currently displayed seek temperature (°F) to save on long-press, or `null` if unavailable. */
  getDisplayedSeekTemp: () => number | null;
  /** Returns the current preset map, or `null` before initial server presets arrive. */
  getPresets: () => PresetMap | null;
  /** Invoked on a short tap (or keyboard activation) to apply `targetTemp` (°F) to `body`. */
  onRecall: (body: Body, targetTemp: number) => void;
  /** Invoked when a long-press completes to persist `targetTemp` (°F) into `(body, slot)`. */
  onSave: (body: Body, slot: PresetSlot, targetTemp: number) => void;
}

/** Handle returned by {@link setupPresetControls} for rendering and cancelling holds. */
export interface PresetControls {
  /**
   * Updates preset button visibility, temperature labels, and active highlight states.
   * @param body - Currently active body.
   * @param presets - Current preset map, or `null` before initial presets arrive (hides buttons).
   * @param displayedSeek - Currently displayed seek temperature (°F), or `null`.
   * @param heaterOn - Whether the heater is actively running (selects amber vs. blue highlight).
   * @param visible - Whether presets should be shown (false when the active body is `UNHEATED`).
   */
  render: (
    body: Body,
    presets: PresetMap | null,
    displayedSeek: number | null,
    heaterOn: boolean,
    visible: boolean,
  ) => void;

  /** Aborts any in-progress long-press hold animation without recalling or saving. */
  cancelHold: () => void;
}

/** Internal per-button handle pairing a preset `<button>` with its DOM child spans. */
interface SlotDom {
  readonly slot: PresetSlot;
  readonly button: HTMLButtonElement;
  readonly valEl: HTMLElement;
  readonly fillEl: HTMLElement;
}

/**
 * Wires tap-to-recall and long-press-to-save interactions onto the two corner preset buttons.
 * @param buttons - Fixed `[leftButton, rightButton]` tuple corresponding to slots `0` and `1`.
 * @param callbacks - Host state readers and recall/save handlers.
 */
export function setupPresetControls(
  buttons: readonly [HTMLButtonElement, HTMLButtonElement],
  callbacks: PresetControlCallbacks,
): PresetControls {
  const slots: readonly SlotDom[] = buttons.map((button, index) => {
    const valEl = button.querySelector<HTMLElement>(".preset-val");
    const fillEl = button.querySelector<HTMLElement>(".preset-hold-fill");
    if (!valEl || !fillEl) {
      throw new Error(`Preset button #${button.id} is missing .preset-val or .preset-hold-fill`);
    }
    return { slot: index as PresetSlot, button, valEl, fillEl };
  });

  /** Active hold state across both buttons (at most one button can be held at a time). */
  let activeSlot: SlotDom | null = null;
  /** `PointerEvent.pointerId` of the active press, or `null` when idle. */
  let activePointerId: number | null = null;
  /** Body captured when the press began, guarding against mid-hold body switches. */
  let holdBody: Body | null = null;
  /** `performance.now()` timestamp (ms) when the current press began. */
  let holdStartMs = 0;
  /** Viewport coordinates (px) where the press began, used to cancel if the user drags away. */
  let startX = 0;
  let startY = 0;
  /** Active `requestAnimationFrame` handle driving the hold-progress fill bar, or `null`. */
  let holdRaf: number | null = null;
  /** Set when a pointer press already handled the gesture, suppressing the trailing `click`. */
  let suppressClickSlot: PresetSlot | null = null;

  /** Cancels the hold animation and resets the active button's progress fill bar. */
  function cancelHold(): void {
    if (holdRaf !== null) {
      window.cancelAnimationFrame(holdRaf);
      holdRaf = null;
    }
    if (activeSlot !== null) {
      activeSlot.fillEl.style.width = "0%";
      if (activePointerId !== null) {
        try {
          if (activeSlot.button.hasPointerCapture(activePointerId)) {
            activeSlot.button.releasePointerCapture(activePointerId);
          }
        } catch {
          // Ignore if capture was already released
        }
      }
    }
    activeSlot = null;
    activePointerId = null;
    holdBody = null;
  }

  /** Plays the brief green confirmation pulse on `button` after saving a preset. */
  function triggerSavedFlash(button: HTMLButtonElement): void {
    button.classList.remove("saved-flash");
    void button.offsetWidth; // Force reflow so repeated saves restart the animation
    button.classList.add("saved-flash");
  }

  /** Advances the hold-progress fill bar and commits the preset save once `LONG_PRESS_MS` elapses. */
  function tickHold(now: number): void {
    if (activeSlot === null || holdBody === null) return;
    if (callbacks.getActiveHeatedBody() !== holdBody) {
      cancelHold();
      return;
    }

    const elapsed = now - holdStartMs;
    const pct = Math.min(100, (elapsed / LONG_PRESS_MS) * 100);
    activeSlot.fillEl.style.width = `${pct}%`;

    if (elapsed >= LONG_PRESS_MS) {
      const slotDom = activeSlot;
      const targetBody = holdBody;
      suppressClickSlot = slotDom.slot;
      cancelHold();

      const currentSeek = callbacks.getDisplayedSeekTemp();
      if (currentSeek === null) return;

      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(35);
      }
      triggerSavedFlash(slotDom.button);
      callbacks.onSave(targetBody, slotDom.slot, currentSeek);
      return;
    }

    holdRaf = window.requestAnimationFrame(tickHold);
  }

  /** Recalls the preset stored in `(body, slot)` if presets have loaded. */
  function recallSlot(body: Body, slot: PresetSlot): void {
    const presets = callbacks.getPresets();
    if (presets === null) return;
    const targetTemp = presets[body][slot];
    callbacks.onRecall(body, targetTemp);
  }

  for (const slotDom of slots) {
    slotDom.button.addEventListener("pointerdown", (e: PointerEvent) => {
      if (activePointerId !== null) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      const body = callbacks.getActiveHeatedBody();
      if (body === null || callbacks.getPresets() === null) return;

      activeSlot = slotDom;
      activePointerId = e.pointerId;
      holdBody = body;
      holdStartMs = performance.now();
      startX = e.clientX;
      startY = e.clientY;
      suppressClickSlot = null;

      try {
        slotDom.button.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if pointer cannot be captured
      }
      holdRaf = window.requestAnimationFrame(tickHold);
    });

    slotDom.button.addEventListener("pointermove", (e: PointerEvent) => {
      if (activeSlot !== slotDom || e.pointerId !== activePointerId) return;
      if (Math.hypot(e.clientX - startX, e.clientY - startY) > CANCEL_MOVE_PX) {
        suppressClickSlot = slotDom.slot;
        cancelHold();
      }
    });

    // Keyboard activation (Enter / Space) recalls the preset without requiring a pointer gesture
    slotDom.button.addEventListener("click", () => {
      if (suppressClickSlot === slotDom.slot) {
        suppressClickSlot = null;
        return;
      }
      const body = callbacks.getActiveHeatedBody();
      if (body !== null) {
        recallSlot(body, slotDom.slot);
      }
    });
  }

  window.addEventListener("pointerup", (e: PointerEvent) => {
    if (activeSlot === null || e.pointerId !== activePointerId) return;
    const slotDom = activeSlot;
    const targetBody = holdBody;
    suppressClickSlot = slotDom.slot;
    cancelHold();

    if (targetBody !== null && callbacks.getActiveHeatedBody() === targetBody) {
      recallSlot(targetBody, slotDom.slot);
    }
  });

  window.addEventListener("pointercancel", (e: PointerEvent) => {
    if (e.pointerId !== activePointerId) return;
    cancelHold();
  });

  return {
    render(body, presets, displayedSeek, heaterOn, visible): void {
      const show = visible && presets !== null;
      for (const slotDom of slots) {
        slotDom.button.classList.toggle("hidden", !show);
        if (!show || presets === null) continue;

        const val = presets[body][slotDom.slot];
        slotDom.valEl.textContent = `${val}°`;
        slotDom.button.setAttribute(
          "aria-label",
          `Preset ${slotDom.slot + 1}: ${val}°F (tap to set, hold to save current)`,
        );
        const isMatch = displayedSeek === val;
        slotDom.button.classList.toggle("active", isMatch && !heaterOn);
        slotDom.button.classList.toggle("heating-active", isMatch && heaterOn);
      }
    },
    cancelHold,
  };
}
