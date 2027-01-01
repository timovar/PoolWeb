/**
 * Interactive seek-temperature control supporting press-and-drag magnifier scrubbing
 * and short-tap inline numeric keyboard entry.
 */

import { BODY_TEMP_RANGES, clamp, type TempRange } from "./gauge";
import type { Body } from "./protocol";

/** Minimum setpoint (°F) accepted via inline keyboard entry (matches Pentair hardware limit). */
const MIN_KEYBOARD_TEMP = 40;
/** Maximum setpoint (°F) accepted via inline keyboard entry (matches UL spa limit). */
const MAX_KEYBOARD_TEMP = 104;
/** Minimum horizontal pointer displacement (px) that promotes a press into magnifier scrubbing. */
const DRAG_THRESHOLD_PX = 6;
/** Hold duration (ms) after which a stationary press promotes into magnifier scrubbing. */
const HOLD_TO_DRAG_MS = 180;
/** Horizontal drag distance (px) required to step the magnifier by 1°F. */
const MAGNIFIER_PX_PER_DEG = 20;
/** Width (px) of each tick in the magnifier track; must match `.magnifier-tick` width in `style.css`. */
const MAGNIFIER_TICK_WIDTH = 44;
/** Grace window (ms) after drag release during which a synthesized `click` is ignored. */
const SUPPRESS_CLICK_MS = 50;

/** DOM element references owned by the seek-temperature control in `pool.html`. */
export interface SeekControlElements {
  /** Interactive seek pill container acting as drag target, tap target, and ARIA slider. */
  readonly seekPill: HTMLElement;
  /** Static text span showing the formatted seek temperature (hidden during keyboard editing). */
  readonly seekTempVal: HTMLElement;
  /** Inline numeric `<input>` revealed inside `seekPill` during keyboard editing. */
  readonly seekInput: HTMLInputElement;
  /** Floating magnifier popover container positioned above the seek pill during drags. */
  readonly magnifierPopover: HTMLElement;
  /** Horizontally translated inner ruler strip holding one tick element per integer degree. */
  readonly magnifierTrack: HTMLElement;
}

/** Host callbacks integrating {@link setupSeekControl} with application state and RPC dispatch. */
export interface SeekControlCallbacks {
  /** Returns the currently active body, or `null` if circulation is off or controller is unreachable. */
  getActiveBody: () => Body | null;
  /** Returns the currently displayed seek temperature (°F) to seed edits, or `null` if unavailable. */
  getDisplayedSeekTemp: () => number | null;
  /** Called during magnifier dragging with the live preview temperature (°F), and with `null` when editing ends. */
  onPreviewChange: (previewTemp: number | null) => void;
  /** Called exactly once per completed edit with the captured target `body` and new integer setpoint (°F). */
  onCommit: (body: Body, newTemp: number) => void;
  /** Called with a user-facing error message when inline keyboard input is non-integer or out of range. */
  onValidationError: (message: string) => void;
}

/** Handle returned by {@link setupSeekControl} for externally aborting in-progress edits. */
export interface SeekControl {
  /**
   * Aborts any in-progress keyboard edit or pointer/magnifier gesture without invoking
   * `onCommit` or `onPreviewChange` (caller is responsible for clearing preview state and re-rendering).
   */
  cancelEdit: () => void;
}

/**
 * Wires press-and-drag magnifier scrubbing and short-tap inline numeric keyboard entry
 * onto the seek temperature pill, emitting strictly one `onCommit` per completed edit.
 *
 * A pointer press enters magnifier mode once it moves at least `DRAG_THRESHOLD_PX` horizontally
 * or is held for `HOLD_TO_DRAG_MS`; a shorter tap falls through to `click` to open the inline
 * numeric keypad.
 *
 * @param el - DOM elements for the seek pill, inline input, and magnifier popover.
 * @param callbacks - State readers and commit/preview/error hooks provided by the host.
 */
export function setupSeekControl(
  el: SeekControlElements,
  callbacks: SeekControlCallbacks,
): SeekControl {
  /** Inclusive integer range (°F) currently rendered inside `magnifierTrack`. */
  let magnifierRange: TempRange = BODY_TEMP_RANGES.SPA;
  /** Whether the inline numeric keyboard `<input>` is currently active. */
  let isEditingKeyboard = false;
  /** When `true`, ignores the next `click` on `seekPill` (prevents drag release from opening the keypad). */
  let suppressNextClick = false;
  /** Timer handle clearing `suppressNextClick` after `SUPPRESS_CLICK_MS` if no `click` fires. */
  let suppressClickTimer: number | null = null;
  /** Live integer temperature (°F) under the magnifier reticle while dragging, or `null` otherwise. */
  let dragPreviewTemp: number | null = null;
  /** Body captured when the current drag or keyboard edit began, guarding against mid-edit body switches. */
  let editBody: Body | null = null;

  /** `PointerEvent.pointerId` of the active press/drag, or `null` when idle (ignores secondary touches). */
  let activePointerId: number | null = null;
  /** Whether the active pointer press has transitioned into magnifier drag mode. */
  let dragActive = false;
  /** Viewport X coordinate (px) where the active pointer press began. */
  let startX = 0;
  /** Displayed seek temperature (°F) when the active pointer press began. */
  let startTemp = 0;
  /** Timer handle promoting a stationary press into magnifier mode after `HOLD_TO_DRAG_MS`. */
  let holdTimer: number | null = null;

  /** Populates the magnifier ruler with one tick per integer degree in `[minTemp, maxTemp]`. */
  function buildMagnifierTicks(minTemp: number, maxTemp: number): void {
    magnifierRange = { min: minTemp, max: maxTemp };
    el.magnifierTrack.replaceChildren();
    for (let t = minTemp; t <= maxTemp; t++) {
      const tick = document.createElement("div");
      tick.className = "magnifier-tick";
      tick.dataset.temp = String(t);

      const num = document.createElement("span");
      num.textContent = `${t}°`;
      const mark = document.createElement("span");
      mark.className = "magnifier-tick-mark";

      tick.append(num, mark);
      el.magnifierTrack.append(tick);
    }
  }

  /** Shifts the magnifier ruler so `temp` is centered in the reticle and highlighted. */
  function updateMagnifierPosition(temp: number): void {
    const idx = temp - magnifierRange.min;
    const offsetPx = -(idx * MAGNIFIER_TICK_WIDTH + MAGNIFIER_TICK_WIDTH / 2);
    el.magnifierTrack.style.transform = `translateX(${offsetPx}px)`;

    const ticks = el.magnifierTrack.children;
    for (let i = 0; i < ticks.length; i++) {
      ticks[i]?.classList.toggle("selected", i === idx);
    }
  }

  /**
   * Switches the seek pill into inline numeric input mode.
   * Must be invoked synchronously inside a `click` or `keydown` event so iOS Safari opens the keypad.
   * @param initialText - Optional initial digit when opened by typing directly on the focused pill.
   */
  function openKeyboardEditor(initialText?: string): void {
    if (isEditingKeyboard) return;
    const activeBody = callbacks.getActiveBody();
    if (activeBody === null) return;
    const currentSeek = callbacks.getDisplayedSeekTemp();
    if (currentSeek === null) return;

    isEditingKeyboard = true;
    editBody = activeBody;
    el.seekPill.classList.add("editing");
    el.seekTempVal.classList.add("hidden");
    el.seekInput.classList.remove("hidden");
    el.seekInput.value = initialText !== undefined ? initialText : String(currentSeek);
    el.seekInput.focus();
    if (initialText === undefined) {
      el.seekInput.select();
    } else {
      const len = el.seekInput.value.length;
      el.seekInput.setSelectionRange(len, len);
    }
  }

  /**
   * Exits inline numeric editing.
   * @param shouldCommit - When `true`, validates the entry as an integer in
   *   `[MIN_KEYBOARD_TEMP, MAX_KEYBOARD_TEMP]` °F and invokes `onCommit` (or `onValidationError`).
   * @param notifyPreview - When `true`, calls `onPreviewChange(null)` on cancel/empty so the host
   *   re-renders; pass `false` from `cancelEdit()` to avoid re-entrant renders.
   */
  function closeKeyboardEditor(shouldCommit: boolean, notifyPreview = true): void {
    if (!isEditingKeyboard) return;
    const raw = el.seekInput.value.trim();
    const targetBody = editBody;

    isEditingKeyboard = false;
    editBody = null;
    el.seekPill.classList.remove("editing");
    el.seekInput.classList.add("hidden");
    el.seekTempVal.classList.remove("hidden");

    if (!shouldCommit || raw === "" || targetBody === null) {
      if (notifyPreview) callbacks.onPreviewChange(null);
      return;
    }

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || String(parsed) !== raw.replace(/^0+(?=\d)/, "")) {
      callbacks.onValidationError("Enter a whole number");
      callbacks.onPreviewChange(null);
      return;
    }

    if (parsed < MIN_KEYBOARD_TEMP || parsed > MAX_KEYBOARD_TEMP) {
      callbacks.onValidationError(`Temperature must be ${MIN_KEYBOARD_TEMP}°–${MAX_KEYBOARD_TEMP}°F`);
      callbacks.onPreviewChange(null);
      return;
    }

    callbacks.onCommit(targetBody, parsed);
  }

  /** Cancels the pending press-and-hold promotion timer, if any. */
  function clearHoldTimer(): void {
    if (holdTimer !== null) {
      window.clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  /** Clears post-drag click suppression and its fallback timer. */
  function clearSuppressClick(): void {
    if (suppressClickTimer !== null) {
      window.clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
    suppressNextClick = false;
  }

  /**
   * Transitions an active pointer press into magnifier scrubbing, dynamically expanding the
   * body's default range if `startTemp` lies outside it and suppressing the trailing `click`.
   */
  function enterDragMode(): void {
    if (activePointerId === null || dragActive || isEditingKeyboard) return;
    if (editBody === null || callbacks.getActiveBody() !== editBody) {
      finishPointer(true);
      return;
    }

    dragActive = true;
    suppressNextClick = true;
    clearHoldTimer();

    const base = BODY_TEMP_RANGES[editBody];
    const minTemp = Math.min(base.min, startTemp);
    const maxTemp = Math.max(base.max, startTemp);
    buildMagnifierTicks(minTemp, maxTemp);

    dragPreviewTemp = startTemp;
    try {
      el.seekPill.setPointerCapture(activePointerId);
    } catch {
      // Ignore if pointer was already released
    }

    el.seekPill.classList.add("dragging");
    el.magnifierPopover.classList.add("visible");
    updateMagnifierPosition(dragPreviewTemp);
    callbacks.onPreviewChange(dragPreviewTemp);
  }

  /**
   * Ends an active pointer press or magnifier drag, releasing pointer capture and hiding the popover.
   * @param cancelled - When `true`, discards any previewed change without calling `onCommit`.
   * @param notifyPreview - When `true`, calls `onPreviewChange(null)`; pass `false` from `cancelEdit()`.
   */
  function finishPointer(cancelled: boolean, notifyPreview = true): void {
    clearHoldTimer();
    const pointerId = activePointerId;
    const targetBody = editBody;
    activePointerId = null;

    if (!dragActive) {
      if (!isEditingKeyboard) editBody = null;
      return;
    }

    const committed = dragPreviewTemp;
    dragActive = false;
    dragPreviewTemp = null;
    editBody = null;

    if (pointerId !== null) {
      try {
        if (el.seekPill.hasPointerCapture(pointerId)) {
          el.seekPill.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore if capture was already released
      }
    }

    el.seekPill.classList.remove("dragging");
    el.magnifierPopover.classList.remove("visible");

    // Prevent a synthesized click right after pointerup from opening the keyboard
    if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
    suppressClickTimer = window.setTimeout(() => {
      suppressNextClick = false;
      suppressClickTimer = null;
    }, SUPPRESS_CLICK_MS);

    if (notifyPreview) callbacks.onPreviewChange(null);
    if (!cancelled && targetBody !== null && committed !== null && committed !== startTemp) {
      callbacks.onCommit(targetBody, committed);
    }
  }

  el.seekPill.addEventListener("pointerdown", (e: PointerEvent) => {
    if (isEditingKeyboard || activePointerId !== null || e.target === el.seekInput) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const activeBody = callbacks.getActiveBody();
    if (activeBody === null) return;

    const displayed = callbacks.getDisplayedSeekTemp();
    if (displayed === null) return;

    clearSuppressClick();
    activePointerId = e.pointerId;
    editBody = activeBody;
    dragActive = false;
    startX = e.clientX;
    startTemp = displayed;

    clearHoldTimer();
    holdTimer = window.setTimeout(enterDragMode, HOLD_TO_DRAG_MS);
  });

  el.seekPill.addEventListener("pointermove", (e: PointerEvent) => {
    if (e.pointerId !== activePointerId) return;
    const deltaX = e.clientX - startX;

    if (!dragActive) {
      if (Math.abs(deltaX) >= DRAG_THRESHOLD_PX) {
        enterDragMode();
      } else {
        return;
      }
    }

    const stepDelta = Math.round(deltaX / MAGNIFIER_PX_PER_DEG);
    const nextTemp = clamp(startTemp + stepDelta, magnifierRange.min, magnifierRange.max);
    if (nextTemp !== dragPreviewTemp) {
      dragPreviewTemp = nextTemp;
      updateMagnifierPosition(nextTemp);
      callbacks.onPreviewChange(nextTemp);
    }
  });

  // Listen on window so releasing outside #seekPill before pointer capture still clears the press
  window.addEventListener("pointerup", (e: PointerEvent) => {
    if (e.pointerId !== activePointerId) return;
    finishPointer(false);
  });

  window.addEventListener("pointercancel", (e: PointerEvent) => {
    if (e.pointerId !== activePointerId) return;
    finishPointer(true);
  });

  // Short tap / click opens inline keyboard editor synchronously (required by iOS Safari)
  el.seekPill.addEventListener("click", (e: MouseEvent) => {
    if (e.target === el.seekInput) return;
    if (suppressNextClick) {
      clearSuppressClick();
      return;
    }
    openKeyboardEditor();
  });

  el.seekPill.addEventListener("keydown", (e: KeyboardEvent) => {
    if (isEditingKeyboard || e.target === el.seekInput) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openKeyboardEditor();
    } else if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      openKeyboardEditor(e.key);
    }
  });

  el.seekInput.addEventListener("input", () => {
    el.seekInput.value = el.seekInput.value.replace(/[^0-9]/g, "");
  });

  el.seekInput.addEventListener("keydown", (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      closeKeyboardEditor(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeKeyboardEditor(false);
    }
  });

  el.seekInput.addEventListener("blur", () => {
    closeKeyboardEditor(true);
  });

  return {
    cancelEdit(): void {
      closeKeyboardEditor(false, false);
      if (activePointerId !== null || dragActive) {
        finishPointer(true, false);
      }
    },
  };
}
