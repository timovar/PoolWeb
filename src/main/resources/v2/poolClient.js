"use strict";

(function () {
  /* ==========================================================================
     Domain Constants (matching us.bloch.pool types)
     ========================================================================== */
  const POOL = "POOL";
  const SPA = "SPA";

  const HEATER = "HEATER";
  const SOLAR = "SOLAR";
  const SOLAR_PREF = "SOLAR_PREF";
  const UNHEATED = "UNHEATED";

  const ACTIVE = "ActivePoolStatus";
  const UNREACHABLE = "UnreachablePoolStatus";

  const ON = "ON";
  const OFF = "OFF";

  /* ==========================================================================
     Gauge & Interaction Constants
     ========================================================================== */
  const MIN_WATER = 30;
  const MAX_WATER = 110;
  const MIN_KEYBOARD_TEMP = 40;
  const MAX_KEYBOARD_TEMP = 104;

  // Default highlight & magnifier ranges per body
  const BODY_TEMP_RANGES = {
    [SPA]: { min: 92, max: 104 },
    [POOL]: { min: 68, max: 92 }
  };

  // SVG Arc Geometry (ViewBox 336 x 144)
  const ARC_CX = 168;
  const ARC_CY = 132;
  const ARC_R = 112;
  const ARC_START_DEG = 205; // 30°F
  const ARC_END_DEG = 335;   // 110°F (130° sweep)

  // Press-drag vs short-tap thresholds
  const DRAG_THRESHOLD_PX = 6;
  const HOLD_TO_DRAG_MS = 180;
  const MAGNIFIER_PX_PER_DEG = 20;
  const MAGNIFIER_TICK_WIDTH = 44;
  const PENDING_SYNC_TIMEOUT_MS = 8000;
  const MAX_RECONNECT_DELAY_MS = 64000;

  /* ==========================================================================
     DOM References
     ========================================================================== */
  const el = {
    loadingView: document.getElementById("loadingView"),
    normalView: document.getElementById("normalView"),
    staleView: document.getElementById("staleView"),
    disconnectedView: document.getElementById("disconnectedView"),

    airTempBadge: document.getElementById("airTempBadge"),
    heaterBadge: document.getElementById("heaterBadge"),
    heaterBadgeText: document.getElementById("heaterBadgeText"),
    conditionBanner: document.getElementById("conditionBanner"),

    poolButton: document.getElementById("poolButton"),
    spaButton: document.getElementById("spaButton"),

    thermostatCard: document.getElementById("thermostatCard"),
    arcTrack: document.getElementById("arcTrack"),
    arcZone: document.getElementById("arcZone"),
    arcFill: document.getElementById("arcFill"),
    arcTargetMarker: document.getElementById("arcTargetMarker"),
    waterTempVal: document.getElementById("waterTempVal"),
    seekPill: document.getElementById("seekPill"),
    seekTempVal: document.getElementById("seekTempVal"),
    seekInput: document.getElementById("seekInput"),
    etaLine: document.getElementById("etaLine"),
    magnifierPopover: document.getElementById("magnifierPopover"),
    magnifierTrack: document.getElementById("magnifierTrack"),

    inactiveCard: document.getElementById("inactiveCard"),
    inactiveSetpoints: document.getElementById("inactiveSetpoints"),

    featureSection: document.getElementById("featureSection"),
    featureGrid: document.getElementById("featureGrid"),

    pumpCard: document.getElementById("pumpCard"),
    pumpSpeed: document.getElementById("pumpSpeed"),
    pumpPower: document.getElementById("pumpPower"),
    pumpFault: document.getElementById("pumpFault"),

    lastFreshDate: document.getElementById("lastFreshDate"),
    reconnectCountdown: document.getElementById("reconnectCountdown"),
    reconnectButton: document.getElementById("reconnectButton"),
    appToast: document.getElementById("appToast")
  };

  /* ==========================================================================
     Application State
     ========================================================================== */
  let currentState = null;
  let featureControls = [];
  let currentFeaturesJson = null;

  // Optimistic pending seek temp: { body, temp, timerId } | null
  let pendingSeek = null;

  // Active magnifier / inline keyboard editing state
  let dragPreviewTemp = null;
  let magnifierRange = { min: 92, max: 104 };
  let isEditingKeyboard = false;
  let suppressNextClick = false;

  // Reconnection state
  let reconnectTime = 0;
  let reconnectTimer = null;
  let toastTimer = null;

  /* ==========================================================================
     SVG Geometry Helpers
     ========================================================================== */
  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function tempToAngle(temp) {
    const ratio = (clamp(temp, MIN_WATER, MAX_WATER) - MIN_WATER) / (MAX_WATER - MIN_WATER);
    return ARC_START_DEG + ratio * (ARC_END_DEG - ARC_START_DEG);
  }

  function polarToCartesian(cx, cy, r, angleDeg) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      x: cx + r * Math.cos(rad),
      y: cy + r * Math.sin(rad)
    };
  }

  function describeArc(cx, cy, r, startDeg, endDeg) {
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArcFlag = endDeg - startDeg <= 180 ? "0" : "1";
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArcFlag} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  }

  /* ==========================================================================
     Formatting & Feature Icons
     ========================================================================== */
  function showToast(message, isError = false) {
    el.appToast.textContent = message;
    el.appToast.classList.toggle("error", isError);
    el.appToast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.appToast.classList.remove("visible");
    }, 2400);
  }

  function formatCondition(cond) {
    switch (cond) {
      case "SERVICE_MODE": return "Service Mode";
      case "FREEZE_PROTECTION": return "Freeze Protection";
      case "DELAY_IN_PROGRESS": return "Delay in Progress";
      default: return cond.replace(/_/g, " ");
    }
  }

  function formatHeatBadge(heatSrc, heaterOn) {
    if (heatSrc === UNHEATED) {
      return { text: "Unheated", cls: "neutral" };
    }
    const labelMap = {
      [HEATER]: "Heater",
      [SOLAR]: "Solar",
      [SOLAR_PREF]: "Solar Pref"
    };
    const prefix = labelMap[heatSrc] || heatSrc;
    return heaterOn
      ? { text: `${prefix} On`, cls: "heating" }
      : { text: `${prefix} Standby`, cls: "standby" };
  }

  function formatEta(estimatedSetpointTime) {
    if (estimatedSetpointTime == null) return null;
    const date = typeof estimatedSetpointTime === "number"
      ? new Date(estimatedSetpointTime * 1000)
      : new Date(estimatedSetpointTime);
    if (Number.isNaN(date.getTime())) return null;
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }

  function createFeatureIconSvg(feature, name) {
    const lower = `${feature} ${name}`.toLowerCase();
    let paths;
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

  /* ==========================================================================
     View Switching
     ========================================================================== */
  function showView(viewName) {
    el.loadingView.classList.toggle("hidden", viewName !== "loading");
    el.normalView.classList.toggle("hidden", viewName !== "normal");
    el.staleView.classList.toggle("hidden", viewName !== "stale");
    el.disconnectedView.classList.toggle("hidden", viewName !== "disconnected");
  }

  /* ==========================================================================
     Helpers for Active Body & Seek Temperature
     ========================================================================== */
  function getServerSeekTemp(status) {
    if (!status || status.statusType !== ACTIVE) return null;
    if (status.activeBody === POOL) return status.poolSeekTemperature;
    if (status.activeBody === SPA) return status.spaSeekTemperature;
    return null;
  }

  function getDisplayedSeekTemp() {
    if (dragPreviewTemp !== null) return dragPreviewTemp;
    if (pendingSeek && currentState && currentState.statusType === ACTIVE && pendingSeek.body === currentState.activeBody) {
      return pendingSeek.temp;
    }
    return getServerSeekTemp(currentState);
  }

  function getBodyBaseRange(body) {
    return BODY_TEMP_RANGES[body] || BODY_TEMP_RANGES[SPA];
  }

  function clearPendingSeek() {
    if (pendingSeek) {
      clearTimeout(pendingSeek.timerId);
      pendingSeek = null;
    }
  }

  /* ==========================================================================
     Dynamic Features
     ========================================================================== */
  function setFeatures(features) {
    const json = JSON.stringify(features);
    if (json === currentFeaturesJson) return;
    currentFeaturesJson = json;

    el.featureGrid.replaceChildren();
    featureControls = [];

    for (const f of features) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toggle-btn feature-btn";
      btn.setAttribute("aria-pressed", "false");
      btn.append(createFeatureIconSvg(f.feature, f.name));

      const label = document.createElement("span");
      label.className = "toggle-label";
      label.textContent = f.name;
      btn.append(label);

      btn.addEventListener("click", () => toggleFeature(f.feature));
      el.featureGrid.append(btn);
      featureControls.push({ feature: f.feature, activeOnly: f.activeOnly, button: btn });
    }

    if (currentState && currentState.statusType !== UNREACHABLE) {
      updateFeatureControls(currentState);
    }
  }

  function updateFeatureControls(poolState) {
    const isActive = poolState.statusType === ACTIVE;
    let visibleCount = 0;

    for (const fc of featureControls) {
      const visible = isActive || !fc.activeOnly;
      fc.button.classList.toggle("hidden", !visible);
      if (visible) visibleCount++;
      const isOn = Array.isArray(poolState.activeFeatures) && poolState.activeFeatures.includes(fc.feature);
      fc.button.classList.toggle("on", isOn);
      fc.button.setAttribute("aria-pressed", String(isOn));
    }

    el.featureGrid.classList.toggle("single-item", visibleCount === 1);
    el.featureSection.classList.toggle("hidden", visibleCount === 0);
  }

  /* ==========================================================================
     Rendering
     ========================================================================== */
  function renderStatus() {
    if (!currentState) return;

    if (currentState.statusType === UNREACHABLE) {
      closeKeyboardEditor(false);
      clearPendingSeek();
      showView("stale");
      el.lastFreshDate.textContent = currentState.lastContact != null
        ? new Date(currentState.lastContact).toLocaleString()
        : "NEVER";
      return;
    }

    showView("normal");

    // Air temperature in header (always available when reachable)
    el.airTempBadge.textContent = `Air ${currentState.airTemp}°`;

    // Conditions banner (hidden under normal operation)
    const conditions = Array.isArray(currentState.conditions) ? currentState.conditions : [];
    if (conditions.length > 0) {
      el.conditionBanner.textContent = conditions.map(formatCondition).join(" · ");
      el.conditionBanner.classList.remove("hidden");
    } else {
      el.conditionBanner.classList.add("hidden");
    }

    // Features
    updateFeatureControls(currentState);

    const isActive = currentState.statusType === ACTIVE;
    const activeBody = isActive ? currentState.activeBody : null;

    // Body toggles (above thermostat)
    const poolOn = activeBody === POOL;
    const spaOn = activeBody === SPA;
    el.poolButton.classList.toggle("on", poolOn);
    el.poolButton.setAttribute("aria-pressed", String(poolOn));
    el.spaButton.classList.toggle("on", spaOn);
    el.spaButton.setAttribute("aria-pressed", String(spaOn));

    // Reconcile optimistic seek temperature against incoming state
    if (pendingSeek) {
      if (!isActive || pendingSeek.body !== activeBody) {
        clearPendingSeek();
      } else if (getServerSeekTemp(currentState) === pendingSeek.temp) {
        clearPendingSeek();
      }
    }

    if (isActive) {
      el.thermostatCard.classList.remove("hidden");
      el.inactiveCard.classList.add("hidden");

      const heatSrc = activeBody === POOL ? currentState.poolHeatSource : currentState.spaHeatSource;
      const heaterOn = Boolean(currentState.heaterOn);

      // Header heat status badge
      const badge = formatHeatBadge(heatSrc, heaterOn);
      el.heaterBadge.className = `status-badge ${badge.cls}`;
      el.heaterBadgeText.textContent = badge.text;

      // Highlighted target zone band on the speedometer arc
      const zone = getBodyBaseRange(activeBody);
      el.arcZone.setAttribute(
        "d",
        describeArc(ARC_CX, ARC_CY, ARC_R, tempToAngle(zone.min), tempToAngle(zone.max))
      );

      // Water temperature fill
      const waterTemp = currentState.waterTemp;
      const fillEnd = Math.max(ARC_START_DEG + 0.5, tempToAngle(waterTemp));
      el.arcFill.setAttribute("d", describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG, fillEnd));
      el.arcFill.style.stroke = heaterOn ? "var(--heat-color)" : "var(--cool-color)";
      el.waterTempVal.textContent = waterTemp;

      // Seek temperature marker & pill readout
      const displayedSeek = getDisplayedSeekTemp();
      if (displayedSeek != null) {
        const markerPos = polarToCartesian(ARC_CX, ARC_CY, ARC_R, tempToAngle(displayedSeek));
        el.arcTargetMarker.setAttribute("cx", markerPos.x.toFixed(2));
        el.arcTargetMarker.setAttribute("cy", markerPos.y.toFixed(2));
        el.arcTargetMarker.classList.remove("hidden");

        el.seekTempVal.textContent = `${displayedSeek}°`;
        el.seekPill.setAttribute("aria-valuenow", String(displayedSeek));
      } else {
        el.arcTargetMarker.classList.add("hidden");
      }

      const isSyncing = pendingSeek !== null && dragPreviewTemp === null;
      el.seekPill.classList.toggle("syncing", isSyncing);

      // Optional estimated setpoint time while actively heating
      const eta = heaterOn ? formatEta(currentState.estimatedSetpointTime) : null;
      if (eta) {
        el.etaLine.textContent = `Est. ${displayedSeek}° at ${eta}`;
        el.etaLine.classList.remove("hidden");
      } else {
        el.etaLine.classList.add("hidden");
      }
    } else {
      closeKeyboardEditor(false);
      el.thermostatCard.classList.add("hidden");
      el.inactiveCard.classList.remove("hidden");

      el.heaterBadge.className = "status-badge neutral";
      el.heaterBadgeText.textContent = "Off";

      el.inactiveSetpoints.textContent =
        `Pool set ${currentState.poolSeekTemperature}° · Spa set ${currentState.spaSeekTemperature}°`;
    }

    // Pump telemetry (show when active, or when pump is spinning/faulted while inactive)
    const pump = currentState.pumpStatus;
    const showPump = pump && (isActive || pump.speedInRpm > 0 || pump.powerInWatts > 0 || pump.errorCode !== 0);
    if (showPump) {
      el.pumpCard.classList.remove("hidden");
      el.pumpSpeed.textContent = `${pump.speedInRpm.toLocaleString()} RPM`;
      el.pumpPower.textContent = `${pump.powerInWatts.toLocaleString()} W`;
      if (pump.errorCode) {
        el.pumpFault.textContent = `Fault 0x${pump.errorCode.toString(16).padStart(2, "0").toUpperCase()}`;
        el.pumpFault.classList.remove("hidden");
      } else {
        el.pumpFault.classList.add("hidden");
      }
    } else {
      el.pumpCard.classList.add("hidden");
    }
  }

  /* ==========================================================================
     Press-and-Drag Magnifier + Short-Press Keyboard Entry
     ========================================================================== */
  function buildMagnifierTicks(minTemp, maxTemp) {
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

  function updateMagnifierPosition(temp) {
    const idx = temp - magnifierRange.min;
    const offsetPx = -(idx * MAGNIFIER_TICK_WIDTH + MAGNIFIER_TICK_WIDTH / 2);
    el.magnifierTrack.style.transform = `translateX(${offsetPx}px)`;

    const ticks = el.magnifierTrack.children;
    for (let i = 0; i < ticks.length; i++) {
      ticks[i].classList.toggle("selected", i === idx);
    }
  }

  function commitSeekTemp(newTemp) {
    if (!currentState || currentState.statusType !== ACTIVE) return;
    const body = currentState.activeBody;
    const serverTemp = getServerSeekTemp(currentState);
    if (newTemp === serverTemp && !pendingSeek) return;

    clearPendingSeek();
    const timerId = setTimeout(() => {
      pendingSeek = null;
      renderStatus();
    }, PENDING_SYNC_TIMEOUT_MS);

    pendingSeek = { body, temp: newTemp, timerId };
    renderStatus();
    seekRequest(body, newTemp);
  }

  function openKeyboardEditor(initialText) {
    if (isEditingKeyboard || !currentState || currentState.statusType !== ACTIVE) return;
    const currentSeek = getDisplayedSeekTemp();
    if (currentSeek == null) return;

    isEditingKeyboard = true;
    el.seekPill.classList.add("editing");
    el.seekTempVal.classList.add("hidden");
    el.seekInput.classList.remove("hidden");
    el.seekInput.value = initialText !== undefined ? initialText : String(currentSeek);
    el.seekInput.focus();
    if (initialText === undefined) {
      el.seekInput.select();
    } else {
      el.seekInput.setSelectionRange(el.seekInput.value.length, el.seekInput.value.length);
    }
  }

  function closeKeyboardEditor(shouldCommit) {
    if (!isEditingKeyboard) return;
    const raw = el.seekInput.value.trim();

    isEditingKeyboard = false;
    el.seekPill.classList.remove("editing");
    el.seekInput.classList.add("hidden");
    el.seekTempVal.classList.remove("hidden");

    if (!shouldCommit || raw === "") {
      renderStatus();
      return;
    }

    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || String(parsed) !== raw.replace(/^0+(?=\d)/, "")) {
      showToast("Enter a whole number", true);
      renderStatus();
      return;
    }

    if (parsed < MIN_KEYBOARD_TEMP || parsed > MAX_KEYBOARD_TEMP) {
      showToast(`Temperature must be ${MIN_KEYBOARD_TEMP}°–${MAX_KEYBOARD_TEMP}°F`, true);
      renderStatus();
      return;
    }

    commitSeekTemp(parsed);
  }

  function setupSeekInteractions() {
    let pointerDown = false;
    let dragActive = false;
    let pointerId = null;
    let startX = 0;
    let startTemp = 0;
    let holdTimer = null;

    function enterDragMode() {
      if (!pointerDown || dragActive || isEditingKeyboard) return;
      if (!currentState || currentState.statusType !== ACTIVE) return;

      dragActive = true;
      suppressNextClick = true;
      clearTimeout(holdTimer);
      holdTimer = null;

      const base = getBodyBaseRange(currentState.activeBody);
      const minTemp = Math.min(base.min, startTemp);
      const maxTemp = Math.max(base.max, startTemp);
      buildMagnifierTicks(minTemp, maxTemp);

      dragPreviewTemp = startTemp;
      try {
        el.seekPill.setPointerCapture(pointerId);
      } catch (_) {
        // Ignore if pointer already released
      }

      el.seekPill.classList.add("dragging");
      el.magnifierPopover.classList.add("visible");
      updateMagnifierPosition(dragPreviewTemp);
      renderStatus();
    }

    function cleanupPointer(cancelled) {
      clearTimeout(holdTimer);
      holdTimer = null;
      pointerDown = false;

      if (!dragActive) return;

      const committed = dragPreviewTemp;
      dragActive = false;
      dragPreviewTemp = null;
      el.seekPill.classList.remove("dragging");
      el.magnifierPopover.classList.remove("visible");

      // Prevent the click event synthesized right after pointerup from opening the keyboard
      setTimeout(() => {
        suppressNextClick = false;
      }, 0);

      if (cancelled || committed == null || committed === startTemp) {
        renderStatus();
        return;
      }

      commitSeekTemp(committed);
    }

    el.seekPill.addEventListener("pointerdown", (e) => {
      if (isEditingKeyboard) return;
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!currentState || currentState.statusType !== ACTIVE) return;

      const displayed = getDisplayedSeekTemp();
      if (displayed == null) return;

      pointerDown = true;
      dragActive = false;
      pointerId = e.pointerId;
      startX = e.clientX;
      startTemp = displayed;

      clearTimeout(holdTimer);
      holdTimer = setTimeout(enterDragMode, HOLD_TO_DRAG_MS);
    });

    el.seekPill.addEventListener("pointermove", (e) => {
      if (!pointerDown) return;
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
        renderStatus();
      }
    });

    el.seekPill.addEventListener("pointerup", () => cleanupPointer(false));
    el.seekPill.addEventListener("pointercancel", () => cleanupPointer(true));

    // Short press / click opens inline keyboard entry synchronously (required by iOS Safari)
    el.seekPill.addEventListener("click", (e) => {
      if (e.target === el.seekInput) return;
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      openKeyboardEditor();
    });

    // Keyboard accessibility when seek pill is focused
    el.seekPill.addEventListener("keydown", (e) => {
      if (isEditingKeyboard || e.target === el.seekInput) return;
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openKeyboardEditor();
      } else if (/^[0-9]$/.test(e.key)) {
        e.preventDefault();
        openKeyboardEditor(e.key);
      }
    });

    // Inline numeric input handlers
    el.seekInput.addEventListener("input", () => {
      el.seekInput.value = el.seekInput.value.replace(/[^0-9]/g, "");
    });

    el.seekInput.addEventListener("keydown", (e) => {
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
  }

  /* ==========================================================================
     Backend API Requests
     ========================================================================== */
  function postJson(url, payload, errorLabel) {
    return fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then((resp) => {
      if (!resp.ok) {
        throw new Error(`${errorLabel} failed (HTTP ${resp.status})`);
      }
    });
  }

  function bodyRequest(body, state) {
    postJson("/pool/body", { body, state }, "Body request").catch((err) => {
      console.error(err);
      showToast("Failed to update body state", true);
    });
  }

  function featureRequest(feature, state) {
    postJson("/pool/feature", { feature, state }, "Feature request").catch((err) => {
      console.error(err);
      showToast("Failed to update feature", true);
    });
  }

  function seekRequest(body, targetTemp) {
    postJson("/pool/seekTemp", { body, targetTemp }, "Seek temp request").catch((err) => {
      console.error(err);
      clearPendingSeek();
      renderStatus();
      showToast("Failed to set temperature", true);
    });
  }

  function toggleBody(body) {
    if (!currentState || currentState.statusType === UNREACHABLE) return;
    const requestedState = (currentState.statusType === ACTIVE && currentState.activeBody === body)
      ? OFF
      : ON;
    bodyRequest(body, requestedState);
  }

  function toggleFeature(feature) {
    if (!currentState || currentState.statusType === UNREACHABLE) return;
    const isOn = Array.isArray(currentState.activeFeatures)
      && currentState.activeFeatures.includes(feature);
    featureRequest(feature, isOn ? OFF : ON);
  }

  /* ==========================================================================
     SSE Connection & Reconnect Backoff
     ========================================================================== */
  async function fetchFeatures() {
    const response = await fetch("/pool/features");
    if (!response.ok) {
      throw new Error(`Failed to fetch features: HTTP ${response.status}`);
    }
    setFeatures(await response.json());
  }

  function scheduleReconnect(reconnectDelay, nextDelay) {
    closeKeyboardEditor(false);
    clearPendingSeek();
    showView("disconnected");

    reconnectTime = Date.now() + reconnectDelay;
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.round((reconnectTime - Date.now()) / 1000));
      el.reconnectCountdown.textContent = String(remaining);
      if (Date.now() >= reconnectTime) {
        clearInterval(reconnectTimer);
        reconnectTimer = null;
        connectPool(nextDelay);
      }
    };

    clearInterval(reconnectTimer);
    updateCountdown();
    reconnectTimer = setInterval(updateCountdown, 500);
  }

  async function connectPool(reconnectDelay) {
    let nextDelay = Math.min(MAX_RECONNECT_DELAY_MS, 2 * reconnectDelay);
    try {
      await fetchFeatures();
    } catch (err) {
      console.error(err);
      scheduleReconnect(reconnectDelay, nextDelay);
      return;
    }

    let firstOpen = true;
    const poolEvtSrc = new EventSource("/pool/events");

    poolEvtSrc.onopen = () => {
      nextDelay = 1000;
      if (firstOpen) {
        firstOpen = false;
      } else {
        fetchFeatures().catch((err) => console.error(err));
      }
    };

    poolEvtSrc.onerror = () => {
      if (poolEvtSrc.readyState === EventSource.CLOSED) {
        scheduleReconnect(reconnectDelay, nextDelay);
      }
    };

    poolEvtSrc.addEventListener("poolUpdate", (evt) => {
      currentState = JSON.parse(evt.data);
      renderStatus();
    });
  }

  /* ==========================================================================
     Initialization
     ========================================================================== */
  el.arcTrack.setAttribute("d", describeArc(ARC_CX, ARC_CY, ARC_R, ARC_START_DEG, ARC_END_DEG));
  el.poolButton.addEventListener("click", () => toggleBody(POOL));
  el.spaButton.addEventListener("click", () => toggleBody(SPA));
  el.reconnectButton.addEventListener("click", () => {
    reconnectTime = Date.now();
  });

  setupSeekInteractions();
  showView("loading");
  connectPool(1000);
})();
