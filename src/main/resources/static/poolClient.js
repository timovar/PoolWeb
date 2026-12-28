"use strict"

// body names, correspond to us.bloch.pool.Body values
let POOL = "POOL"
let SPA = "SPA"

// heat sources
let HEATER = "HEATER"
let SOLAR = "SOLAR"
let SOLAR_PREF = "SOLAR_PREF"
let UNHEATED = "UNHEATED"

// pool status type names, correspond to us.bloch.pool.PoolStatus subtype simple names
let ACTIVE = "ActivePoolStatus"
let INACTIVE = "InactivePoolStatus"
let UNREACHABLE = "UnreachablePoolStatus"

// power state names
let ON = "ON"
let OFF = "OFF"

// CONTROL SETS
// controls and information to display when the server is properly connected to the pool controller
let normalControls = document.getElementById("normalControls").content.cloneNode(true)
// display for when the server reports that it has no new information, for example when the controller is disconnected or unresponsive
let staleControls = document.getElementById("staleControls").content.cloneNode(true)
// controls for when the connection to the server event source has been lost
let disconnectedControls = document.getElementById("disconnectedControls").content.cloneNode(true)
// container <div> for controls
let controls = document.getElementById("controls")

// CONTROL ELEMENTS, NORMAL
// span elements, to use with data from pool states
let waterTempDisplay = normalControls.getElementById("waterTemp")
let targetTempDisplay = normalControls.getElementById("targetTemp")
let heatStatusDisplay = normalControls.getElementById("heatStatus")
let airTempDisplay = normalControls.getElementById("airTemp")
let pumpSpeedDisplay = normalControls.getElementById("pumpSpeed")
let pumpPowerDisplay = normalControls.getElementById("pumpPower")

// buttons for bodies of water
let poolButton = normalControls.getElementById("poolButton")
let spaButton = normalControls.getElementById("spaButton")

// container for dynamically populated feature controls
let featureSection = normalControls.getElementById("featureSection")
let featureList = normalControls.getElementById("featureList")

// <li> elements for pool state information for active and inactive properties
let inactivePropElems = normalControls.querySelectorAll("[inactiveProperty]")
let activePropElems = normalControls.querySelectorAll("[activeProperty]")

// CONTROL ELEMENTS, STALE
let lastFreshDate = staleControls.getElementById("lastFreshDate")

//CONTROL ELEMENTS, DISCONNECTED
let reconnectCountdown = disconnectedControls.getElementById("reconnectCountdown")
let reconnectButton = disconnectedControls.getElementById("reconnectButton")

// constants for control sets
let CTL_UNINITIALIZED = -1
let CTL_NORMAL = 0
let CTL_STALE = 1
let CTL_DISCONNECTED = 2

// PROGRAM STATE
// the currently displayed set of controls
var currentControl = CTL_UNINITIALIZED
// the last state received from the server
var currentState
// configured feature controls: [{ feature, activeOnly, item, button }]
var featureControls = []
var currentFeaturesJson = null
// the next time to try reconnecting to the pool events (when disconnected)
var reconnectTime

// A desired future target temperature, set on this remote control but not yet acknowledged by the server
var pendingTempUpdate = null
var targetTempSendTime = 0

/**
 * Rebuilds the dynamic feature toggle buttons from the server-supplied feature list.
 * No-ops if the feature list is unchanged from the last call; otherwise re-applies the
 * latest known pool state if one has already been received.
 *
 * @param {Array<{feature: string, name: string, activeOnly: boolean}>} features
 *   Ordered list of configured pool features returned by `/pool/features`.
 */
function setFeatures(features) {
    let json = JSON.stringify(features)
    if (json === currentFeaturesJson) return
    currentFeaturesJson = json

    featureList.replaceChildren()
    featureControls = []
    for (let f of features) {
        let li = document.createElement("li")
        let btn = document.createElement("button")
        btn.textContent = f.name
        btn.addEventListener("click", () => toggleFeature(f.feature))
        li.append(btn)
        featureList.append(li)
        featureControls.push({ feature: f.feature, activeOnly: f.activeOnly, item: li, button: btn })
    }
    if (currentState != null && currentState.statusType != UNREACHABLE) {
        updateFeatureControls(currentState)
    }
}

/**
 * Updates each feature button's `active` attribute and visibility to match a reachable
 * pool status. Hides active-only features while no body is active, and hides the entire
 * feature section if no features are visible.
 *
 * @param {object} poolState - Parsed reachable `PoolStatus` (`ActivePoolStatus` or `InactivePoolStatus`).
 */
function updateFeatureControls(poolState) {
    let isActive = poolState.statusType == ACTIVE
    let anyVisible = false
    for (let fc of featureControls) {
        let visible = isActive || !fc.activeOnly
        fc.item.style.display = visible ? "" : "none"
        if (visible) anyVisible = true
        fc.button.setAttribute("active", poolState.activeFeatures.includes(fc.feature))
    }
    featureSection.style.display = anyVisible ? "" : "none"
}

/**
 * Fetches the configured pool features from `/pool/features` and updates the feature UI.
 *
 * @returns {Promise<void>}
 * @throws {Error} If the HTTP response status is not OK.
 */
async function fetchFeatures() {
    let response = await fetch("/pool/features")
    if (!response.ok) {
        throw new Error(`Failed to fetch features: HTTP ${response.status}`)
    }
    setFeatures(await response.json())
}

/**
 * Switches to the disconnected view and counts down `reconnectDelay` milliseconds before
 * retrying the server connection with `nextDelay`.
 *
 * @param {number} reconnectDelay - Delay before this reconnection attempt, in milliseconds.
 * @param {number} nextDelay - Backoff delay to pass to {@link connectPool} on retry, in milliseconds.
 */
function scheduleReconnect(reconnectDelay, nextDelay) {
    console.log("disconnected")
    reconnectTime = Date.now() + reconnectDelay
    let remaining = Math.max(0, Math.round((reconnectTime - Date.now()) / 1000))
    reconnectCountdown.textContent = remaining
    setControlDisplay(CTL_DISCONNECTED)
    let countdownTimer = setInterval(() => {
            let remaining = Math.max(0, Math.round((reconnectTime - Date.now()) / 1000))
            reconnectCountdown.textContent = remaining
            if (Date.now() >= reconnectTime) {
                clearInterval(countdownTimer)
                connectPool(nextDelay)
            }
        },
        1000)
}

/**
 * Fetches feature configuration and opens the `/pool/events` Server-Sent Events stream.
 * Retries with exponential backoff (capped at 512 seconds) if fetching features fails or
 * the event stream closes fatally, and refreshes features after automatic reconnects.
 *
 * @param {number} reconnectDelay - Delay before retrying if this attempt fails, in milliseconds.
 * @returns {Promise<void>}
 */
async function connectPool(reconnectDelay) {
    let maxDelay = 512000;
    var nextDelay = Math.min(maxDelay, 2 * reconnectDelay);
    try {
        await fetchFeatures()
    } catch (e) {
        console.error(e)
        scheduleReconnect(reconnectDelay, nextDelay)
        return
    }

    var firstOpen = true
    let poolEvtSrc = new EventSource("/pool/events")
    poolEvtSrc.onopen = function(e) {
        console.log("connected")
        nextDelay = 1000;
        if (firstOpen) {
            firstOpen = false
        } else {
            fetchFeatures().catch(err => console.error(err))
        }
    }
    poolEvtSrc.onerror = function(e) {
        // attempt to reconnect on "fatal" errors
        if (this.readyState == this.CLOSED) {
            scheduleReconnect(reconnectDelay, nextDelay)
        }
    }
    poolEvtSrc.addEventListener("poolUpdate", onPoolUpdate);
}
connectPool(1000);

/**
 * Handles a `poolUpdate` Server-Sent Event by recording `currentState` and updating the
 * displayed control set and status readouts. Preserves any in-flight local target
 * temperature adjustment until `targetTempSendTime` elapses.
 *
 * @param {MessageEvent<string>} evt - SSE event whose `data` is a JSON-encoded `PoolStatus`.
 */
function onPoolUpdate(evt) {
    console.log(evt.data)
    let poolState = JSON.parse(evt.data)
    currentState = poolState
    if (poolState.statusType == UNREACHABLE) {
        setControlDisplay(CTL_STALE);
        lastFreshDate.textContent = poolState.lastContact != null
            ? new Date(poolState.lastContact).toLocaleString()
            : "NEVER";
    } else {
        setControlDisplay(CTL_NORMAL);
        // update feature states and visibility on controls
        updateFeatureControls(poolState)

        // update numbers
        airTempDisplay.textContent = poolState.airTemp
    
        if (poolState.statusType == ACTIVE) {
            // update numbers for active states
            waterTempDisplay.textContent = poolState.waterTemp
            pumpSpeedDisplay.textContent = poolState.pumpStatus.speedInRpm
            pumpPowerDisplay.textContent = poolState.pumpStatus.powerInWatts
            // any temperature information received while we are pending a temperature send (i.e. user is changing the temperature right now) should be ignored
            let pendingTempSend = Date.now() < targetTempSendTime
            targetTempDisplay.setAttribute("pending", pendingTempSend)
            let activeBody = poolState.activeBody
            if (activeBody == POOL) {
                // show correct body as active
                poolButton.setAttribute("active", true)
                spaButton.setAttribute("active", false)
                // show current seek temperature
                if (!pendingTempSend) targetTempDisplay.textContent = poolState.poolSeekTemperature
                // show current heat status
                let heatSrc = poolState.poolHeatSource
                if (heatSrc == UNHEATED) {
                    heatStatusDisplay.textContent = heatSrc
                    heatStatusDisplay.setAttribute("active", false)
                } else {
                    let heatOn = poolState.heaterOn
                    heatStatusDisplay.setAttribute("active", heatOn)
                    heatStatusDisplay.textContent = heatSrc + " " + (heatOn ? "ON" : "OFF")
                }
            } else if (activeBody == SPA)  {
                // show correct body as active
                poolButton.setAttribute("active", false)
                spaButton.setAttribute("active", true)
                // show current seek temperature
                if (!pendingTempSend) targetTempDisplay.textContent = poolState.spaSeekTemperature
                // show current heat status
                let heatSrc = poolState.spaHeatSource
                if (heatSrc == UNHEATED) {
                    heatStatusDisplay.setAttribute("active", false)
                    heatStatusDisplay.textContent = heatSrc
                } else {
                    let heatOn = poolState.heaterOn
                    heatStatusDisplay.setAttribute("active", heatOn)
                    heatStatusDisplay.textContent = heatSrc + " " + (heatOn ? "ON" : "OFF")
                }
            } else {
                console.log("bad active body? " + activeBody)
            }
        
            // all elements should be visible for active states
            for (var li of activePropElems) {
                li.style.display = ""
            }
        for (var li of inactivePropElems) {
                li.style.display = ""
            }
        } else {
            poolButton.setAttribute("active", false)
            spaButton.setAttribute("active", false)
            // only inactive properties should be visible for inactive states
            for (var li of activePropElems) {
                li.style.display = "none"
            }
            for (var li of inactivePropElems) {
                li.style.display = ""
            }
        }
    }
}


/**
 * Sends a request to turn a body of water on or off.
 *
 * @param {string} body - Body identifier (`POOL` or `SPA`).
 * @param {string} state - Desired power state (`ON` or `OFF`).
 */
function bodyRequest(body, state) {
    let requestBody = JSON.stringify({ body, state })
    let url = "/pool/body"
    console.log(requestBody)
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
    // don't need to handle a response rn
}


/**
 * Sends a request to turn a configured pool feature on or off, logging an error if the
 * server returns a non-OK HTTP status.
 *
 * @param {string} feature - Configured `us.bloch.pool.Feature` enum name.
 * @param {string} state - Desired power state (`ON` or `OFF`).
 */
function featureRequest(feature, state) {
    let requestBody = JSON.stringify({ feature, state })
    let url = "/pool/feature"
    console.log(requestBody)
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
        .then(resp => {
            if (!resp.ok) console.error(`Feature request failed: HTTP ${resp.status}`)
        })
}

/**
 * Sends a request to set a body's target (seek) temperature.
 *
 * @param {string} body - Body identifier (`POOL` or `SPA`).
 * @param {number} targetTemp - Desired target temperature in °F (integer).
 */
function seekRequest(body, targetTemp) {
    let requestBody = JSON.stringify({ body, targetTemp })
    let url = "/pool/seekTemp"
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
}

/**
 * Toggles the power state of a body of water based on `currentState`.
 *
 * @param {string} body - Body identifier (`POOL` or `SPA`).
 */
function toggleBody(body) {
    let requestedState = (currentState.statusType == ACTIVE && currentState.activeBody == body) ? OFF : ON
    bodyRequest(body, requestedState)
}

/**
 * Toggles the power state of a pool feature based on `currentState`.
 *
 * @param {string} feature - Configured `us.bloch.pool.Feature` enum name.
 */
function toggleFeature(feature) {
    let requestedState = currentState.activeFeatures.includes(feature) ? OFF : ON
    featureRequest(feature, requestedState)
}

/**
 * Adjusts the currently active body's target temperature by a relative offset. Updates
 * the displayed target temperature immediately as pending and debounces rapid clicks,
 * sending a single {@link seekRequest} 500 ms after the last adjustment.
 *
 * @param {number} adjustment - Temperature delta in °F (e.g., `1` or `-1`).
 */
function adjTemp(adjustment) {
    if (pendingTempUpdate == null) {
        let body = currentState.activeBody
        if (body == POOL) {
            pendingTempUpdate = { body: body, temp: currentState.poolSeekTemperature + adjustment }
        } else if (body == SPA) {
            pendingTempUpdate = { body: body, temp: currentState.spaSeekTemperature + adjustment }
        } else {
            console.log("bad active body in adjTemp")
        }
        let timer = setInterval(function() {
            if (Date.now() >= targetTempSendTime) {
                seekRequest(pendingTempUpdate.body, pendingTempUpdate.temp)
                pendingTempUpdate = null
                clearInterval(timer)
            }
        }, 250)
    } else {
        pendingTempUpdate.temp += adjustment
    }
    targetTempDisplay.setAttribute("pending", true)
    targetTempDisplay.textContent = pendingTempUpdate.temp
    targetTempSendTime = Date.now() + 500
}

/**
 * Displays the specified control set inside `#controls`, modifying the DOM only when the
 * active control set changes. Moves displaced control nodes back into their
 * `DocumentFragment` for reuse (or discards the initial loading placeholder).
 *
 * @param {number} control - Control set constant (`CTL_NORMAL`, `CTL_STALE`, or `CTL_DISCONNECTED`).
 */
function setControlDisplay(control) {
    let ctlArray = [normalControls, staleControls, disconnectedControls]
    if (currentControl != control) {
        let oldControls = controls.children;
        if (currentControl != CTL_UNINITIALIZED) {
            // refill the DocumentFragment for the old control set for later use
            ctlArray[currentControl].append(...oldControls);
        } else {
            // ...or get rid of the initial contents (from before our initial event), which we will not need again
            for (var elem of oldControls)
                controls.removeChild(elem);
        }
        // move the new control set from its DocumentFragment to the page
        controls.append(ctlArray[control])
        currentControl = control;
    }
}