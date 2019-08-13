"use strict"

// body names, correspond to us.bloch.pool.Body values
let POOL = "POOL"
let SPA = "SPA"

// feature names, corrspond to us.bloch.pool.Feature values
let LIGHT = "LIGHT"
let JETS = "JETS"
let HEAT_BOOST = "HEAT_BOOST"

// power state names
let ON = "ON"
let OFF = "OFF"

let poolControls = document.getElementById("poolControls")

// span elements, to use with data from pool states
let waterTempDisplay = document.getElementById("waterTemp")
let targetTempDisplay = document.getElementById("targetTemp")
let airTempDisplay = document.getElementById("airTemp")
let pumpSpeedDisplay = document.getElementById("pumpSpeed")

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
    poolControls.style.display="" // show the controls only once we have data. Probably a better way to do this
    console.log(evt.data)
    let poolState = JSON.parse(evt.data)
    currentState = poolState
    
    // update feature states on controls
    lightSwitch.setAttribute("active", poolState.activeFeatures.includes(LIGHT))
    jetsSwitch.setAttribute("active", poolState.activeFeatures.includes(JETS))
    boostSwitch.setAttribute("active", poolState.activeFeatures.includes(HEAT_BOOST))

    // update numbers
    airTempDisplay.textContent = poolState.airTemp
    
    if (poolState.active) {
        // update numbers for active states
        waterTempDisplay.textContent = poolState.waterTemp
        pumpSpeedDisplay.textContent = poolState.pumpSpeed
        
        let activeBody = poolState.activeBody
        if (activeBody == POOL) {
            poolButton.setAttribute("active", true)
            spaButton.setAttribute("active", false)
            targetTempDisplay.textContent = poolState.poolSeekTemp
        } else if (activeBody == SPA)  {
            poolButton.setAttribute("active", false)
            spaButton.setAttribute("active", true)
            targetTempDisplay.textContent = poolState.spaSeekTemp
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
function seekRequest(body, temp) {
    let requestBody = JSON.stringify({ body, temp })
    let url = "/pool/seekTemp"
    fetch(url, {method: "POST", headers: {'Content-Type': 'Application/JSON'}, body: requestBody})
}

// toggle the power state for bodies and features, respectively
function toggleBody(body) {
    let requestedState = (currentState.active && currentState.activeBody == body) ? OFF : ON
    bodyRequest(body, requestedState)
}
function toggleFeature(feature) {
    let requestedState = currentState.activeFeatures.includes(feature) ? OFF : ON
    featureRequest(feature, requestedState)
}
