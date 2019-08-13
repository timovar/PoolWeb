package us.bloch.poolweb

import com.fasterxml.jackson.core.JsonGenerator
import com.fasterxml.jackson.databind.SerializerProvider
import com.fasterxml.jackson.databind.ser.std.StdSerializer
import us.bloch.pool.ActivePoolStatus
import us.bloch.pool.InactivePoolStatus
import us.bloch.pool.PoolStatus
import java.lang.AssertionError

// Jackson doesn't magically know how to serialize a PoolStatus
class PoolStatusSerializer : StdSerializer<PoolStatus>(PoolStatus::class.java) {
    override fun serialize(value: PoolStatus?, gen: JsonGenerator?, provider: SerializerProvider?) {
        if (value == null) {
            gen!!.writeStartObject()
            gen.writeEndObject()
            return
        }
        gen!!.writeStartObject()
        if (value is ActivePoolStatus) {
            gen.writeBooleanField("active", true)
            gen.writeObjectField("activeFeatures", value.activeFeatures())
            gen.writeObjectField("activeBody", value.activeBody())
            gen.writeNumberField("airTemp", value.airTemp())
            gen.writeNumberField("waterTemp", value.waterTemp())
            gen.writeNumberField("pumpSpeed", value.pumpSpeed())
            gen.writeNumberField("pumpPower", value.pumpPower())
        } else if (value is InactivePoolStatus) {
            gen.writeBooleanField("active", false)
            gen.writeObjectField("activeFeatures", value.activeFeatures())
            gen.writeNumberField("airTemp", value.airTemp())
        } else {
            throw AssertionError("Bad type on pool status object?")
        }
        gen.writeNumberField("poolSeekTemp", value.poolSeekTemperature())
        gen.writeNumberField("spaSeekTemp", value.spaSeekTemperature())
        gen.writeObjectField("poolHeatSource", value.poolHeatSource())
        gen.writeObjectField("spaHeatSource", value.spaHeatSource())
        gen.writeEndObject()
    }

}