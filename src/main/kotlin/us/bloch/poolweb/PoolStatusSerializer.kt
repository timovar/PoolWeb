package us.bloch.poolweb

import com.fasterxml.jackson.core.JsonGenerator
import com.fasterxml.jackson.databind.SerializerProvider
import com.fasterxml.jackson.databind.ser.std.StdSerializer
import io.ktor.server.http.toHttpDateString
import us.bloch.pool.ActivePoolStatus
import us.bloch.pool.InactivePoolStatus
import us.bloch.pool.PoolStatus
import us.bloch.pool.UnreachablePoolStatus

enum class PoolStatusType { ACTIVE, INACTIVE, UNREACHABLE } // could also try to serialize the class name with value.class

// Jackson doesn't magically know how to serialize a PoolStatus
class PoolStatusSerializer : StdSerializer<PoolStatus>(PoolStatus::class.java) {
    override fun serialize(value: PoolStatus?, gen: JsonGenerator?, provider: SerializerProvider?) {
        if (value == null) {
            gen!!.writeStartObject()
            gen.writeEndObject()
            return
        }
        gen!!.writeStartObject()
        if (value is UnreachablePoolStatus) {
            gen.writeObjectField("statusType", PoolStatusType.UNREACHABLE)
            if (value.lastContact().isPresent) {
                gen.writeObjectField("since", value.lastContact().get().toHttpDateString())
            } else {
                gen.writeStringField("since", "NEVER")
            }

        } else if (value is ActivePoolStatus) {
            gen.writeObjectField("statusType", PoolStatusType.ACTIVE)
            gen.writeObjectField("activeFeatures", value.activeFeatures())
            gen.writeObjectField("activeBody", value.activeBody())
            gen.writeNumberField("airTemp", value.airTemp())
            gen.writeNumberField("waterTemp", value.waterTemp())
            gen.writeNumberField("pumpSpeed", value.pumpStatus().speedInRpm())
            gen.writeNumberField("pumpPower", value.pumpStatus().powerInWatts())
            // this has to be duplicated now since there is no public class for reachable pool status
            gen.writeNumberField("poolSeekTemp", value.poolSeekTemperature())
            gen.writeNumberField("spaSeekTemp", value.spaSeekTemperature())
            gen.writeObjectField("poolHeatSource", value.poolHeatSource())
            gen.writeObjectField("spaHeatSource", value.spaHeatSource())
        } else if (value is InactivePoolStatus) {
            gen.writeObjectField("statusType", PoolStatusType.INACTIVE)
            gen.writeObjectField("activeFeatures", value.activeFeatures())
            gen.writeNumberField("airTemp", value.airTemp())
            // this has to be duplicated now since there is no public class for reachable pool status
            gen.writeNumberField("poolSeekTemp", value.poolSeekTemperature())
            gen.writeNumberField("spaSeekTemp", value.spaSeekTemperature())
            gen.writeObjectField("poolHeatSource", value.poolHeatSource())
            gen.writeObjectField("spaHeatSource", value.spaHeatSource())
        } else {
            throw AssertionError("Bad type on pool status object?")
        }
        gen.writeEndObject()
    }

}