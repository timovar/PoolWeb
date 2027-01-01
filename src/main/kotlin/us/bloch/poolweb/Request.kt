package us.bloch.poolweb

import us.bloch.pool.Body
import us.bloch.pool.Feature
import us.bloch.pool.PowerState

/* Types for state change requests from a client, to be sent across a network.
 * We currently support turning bodies and features on and off, setting the seek temperature for a body,
 * reprogramming persisted temperature presets, and setting chlorinator output percentages. */
data class FeatureRequest(val feature : Feature, val state : PowerState)
data class BodyRequest(val body : Body, val state : PowerState)
data class SeekTempRequest(val body: Body, val targetTemp: Int)
data class PresetRequest(val body: Body, val slot: Int, val targetTemp: Int)
data class ChlorinatorOutputRequest(val body: Body, val outputPercent: Int)