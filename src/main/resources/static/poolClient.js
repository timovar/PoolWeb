"use strict"

// body names, correspond to us.bloch.pool.Body values
let POOL = "POOL"
let SPA = "SPA"

// feature names, correspond to us.bloch.pool.Feature values
let LIGHT = "AUX1"
let JETS = "AUX3"
let HEAT_BOOST = "HEAT_BOOST"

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

// switches for features
let lightSwitch = normalControls.getElementById("lightSwitch")
let jetsSwitch = normalControls.getElementById("jetsSwitch")
let boostSwitch = normalControls.getElementById("boostSwitch")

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
// the next time to try reconnecting to the pool events (when disconnected)
var reconnectTime

// A desired future target temperature, set on this remote control but not yet acknowledged by the server
var pendingTempUpdate = null
var targetTempSendTime = 0

// Connect to pool state updates from the server
function connectPool(reconnectDelay) {
    let maxDelay = 512000;
    var nextDelay = Math.min(maxDelay, 2 * reconnectDelay);
    let poolEvtSrc = new EventSource("/pool/events")
    poolEvtSrc.onopen = function(e) {
        console.log("connected")
        nextDelay = 1000;
    }
    poolEvtSrc.onerror = function(e) {
        // attempt to reconnect on "fatal" errors
        if (this.readyState == this.CLOSED) {
            console.log("disconnected")
            reconnectTime = Date.now() + reconnectDelay;
            let remaining = Math.max(0, Math.round((reconnectTime - Date.now()) / 1000))
            reconnectCountdown.textContent = remaining;
            setControlDisplay(CTL_DISCONNECTED);
            let countdownTimer = setInterval(() => {
                    let remaining = Math.max(0, Math.round((reconnectTime - Date.now()) / 1000))
                    reconnectCountdown.textContent = remaining;
                    if (Date.now() >= reconnectTime) {
                        clearInterval(countdownTimer)
                        connectPool(nextDelay);
                    }
                },
                1000);
        }
    }
    poolEvtSrc.addEventListener("poolUpdate", onPoolUpdate);
}
connectPool(1000);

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
        // update feature states on controls
        lightSwitch.setAttribute("active", poolState.activeFeatures.includes(LIGHT))
        jetsSwitch.setAttribute("active", poolState.activeFeatures.includes(JETS))
        boostSwitch.setAttribute("active", poolState.activeFeatures.includes(HEAT_BOOST))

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


/* Send a request to the server to change the state of a body.
 * body must be POOL or SPA, 
 * state must be ON or OFF
 */
function bodyRequest(body, state) {
    let requestBody = JSON.stringify({ body, state })
    let url = "/pool/body"
    console.log(requestBody)
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
    // don't need to handle a response rn
}


/* Send a request to the server to change the state of a feature.
 * feature must be LIGHT, JETS, or HEAT_BOOST
 * state must be ON or OFF
 */
function featureRequest(feature, state) {
    let requestBody = JSON.stringify({ feature, state })
    let url = "/pool/feature"
    console.log(requestBody)
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
}

/* Send a request to the server to change the target temperature of a body.
 * body must be "POOL" or "SPA", 
 * temp must be an integer, representing a temperature in °F
 */
function seekRequest(body, targetTemp) {
    let requestBody = JSON.stringify({ body, targetTemp })
    let url = "/pool/seekTemp"
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
}

// toggle the power state for bodies and features, respectively
function toggleBody(body) {
    let requestedState = (currentState.statusType == ACTIVE && currentState.activeBody == body) ? OFF : ON
    bodyRequest(body, requestedState)
}
function toggleFeature(feature) {
    let requestedState = currentState.activeFeatures.includes(feature) ? OFF : ON
    featureRequest(feature, requestedState)
}

// adjust the seek temperature relative to its current value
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

// sets which controls are displayed, modifying the DOM if only if necessary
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