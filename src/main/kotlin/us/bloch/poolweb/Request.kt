package us.bloch.poolweb

import us.bloch.pool.Body
import us.bloch.pool.Feature
import us.bloch.pool.PoolController

/* Types for state change requests from a client.
 * We currently support turning bodies and features on and off, and setting the seek temperature for a body */
data class FeatureRequest(val feature : Feature, val state : PoolController.PowerState)
data class BodyRequest(val body : Body, val state : PoolController.PowerState)
data class SeekTempRequest(val body: Body, val targetTemp: Int)