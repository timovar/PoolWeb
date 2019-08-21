"use strict"

// body names, correspond to us.bloch.pool.Body values
let POOL = "POOL"
let SPA = "SPA"

// feature names, correspond to us.bloch.pool.Feature values
let LIGHT = "LIGHT"
let JETS = "JETS"
let HEAT_BOOST = "HEAT_BOOST"
let HEATER = "HEATER"

// heat sources
// HEATER is also a feature name.
let SOLAR = "SOLAR"
let SOLAR_PREF = "SOLAR_PREF"
let UNHEATED = "UNHEATED"

// pool status type names
let ACTIVE = "ACTIVE"
let INACTIVE = "INACTIVE"
let UNREACHABLE = "UNREACHABLE"

// power state names
let ON = "ON"
let OFF = "OFF"

let poolControls = document.getElementById("poolControls")

// span elements, to use with data from pool states
let waterTempDisplay = document.getElementById("waterTemp")
let targetTempDisplay = document.getElementById("targetTemp")
let heatStatusDisplay = document.getElementById("heatStatus")
let airTempDisplay = document.getElementById("airTemp")
let pumpSpeedDisplay = document.getElementById("pumpSpeed")
let pumpPowerDisplay = document.getElementById("pumpPower")

// buttons for bodies of water
let poolButton = document.getElementById("poolButton")
let spaButton = document.getElementById("spaButton")

// switches for features
let lightSwitch = document.getElementById("lightSwitch")
let jetsSwitch = document.getElementById("jetsSwitch")
let boostSwitch = document.getElementById("boostSwitch")

/* <li> elements for pool state information for active and inactive properties */
let inactivePropElems = document.querySelectorAll("[inactiveProperty]")
let activePropElems = document.querySelectorAll("[activeProperty]")

// event source for pool state updates from the server
let poolEvtSrc = new EventSource("/pool/events")

var currentState = null

poolEvtSrc.addEventListener("poolUpdate", function(evt) {
    poolControls.style.display="" // todo do this better to actually support new status types
    console.log(evt.data)
    let poolState = JSON.parse(evt.data)
    currentState = poolState
    if (poolState.statusType == UNREACHABLE) {
        poolControls.style.display="none" // todo something, anything at all
    } else {
        // update feature states on controls
        lightSwitch.setAttribute("active", poolState.activeFeatures.includes(LIGHT))
        jetsSwitch.setAttribute("active", poolState.activeFeatures.includes(JETS))
        boostSwitch.setAttribute("active", poolState.activeFeatures.includes(HEAT_BOOST))

        // update numbers
        airTempDisplay.textContent = poolState.airTemp
    
        if (poolState.statusType == ACTIVE) {
            // update numbers for active states
            waterTempDisplay.textContent = poolState.waterTemp
            pumpSpeedDisplay.textContent = poolState.pumpSpeed
            pumpPowerDisplay.textContent = poolState.pumpPower
            let activeBody = poolState.activeBody
            if (activeBody == POOL) {
                // show correct body as active
                poolButton.setAttribute("active", true)
                spaButton.setAttribute("active", false)
                // show current seek temperature
                targetTempDisplay.textContent = poolState.poolSeekTemp
                // show current heat status
                let heatSrc = poolState.poolHeatSource
                if (heatSrc == UNHEATED) {
                    heatStatusDisplay.textContent = heatSrc
                    heatStatusDisplay.setAttribute("active", false)
                } else {
                    let heatOn = poolState.activeFeatures.includes(HEATER)
                    heatStatusDisplay.setAttribute("active", heatOn)
                    heatStatusDisplay.textContent = heatSrc + " " + (heatOn ? "ON" : "OFF")
                }
            } else if (activeBody == SPA)  {
                // show correct body as active
                poolButton.setAttribute("active", false)
                spaButton.setAttribute("active", true)
                // show current seek temperature
                targetTempDisplay.textContent = poolState.spaSeekTemp
                // show current heat status
                let heatSrc = poolState.spaHeatSource
                if (heatSrc == UNHEATED) {
                    heatStatusDisplay.setAttribute("active", heatOn)
                    heatStatusDisplay.textContent = heatSrc
                } else {
                    let heatOn = poolState.activeFeatures.includes(HEATER)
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
})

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
    let body = currentState.activeBody
    let temp = (body == POOL ? currentState.poolSeekTemp : currentState.spaSeekTemp) + adjustment
    seekRequest(body, temp)
}
