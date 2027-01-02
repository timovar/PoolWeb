package us.bloch.poolweb

import com.fasterxml.jackson.annotation.JsonTypeInfo
import io.ktor.http.*
import io.ktor.serialization.jackson3.*
import io.ktor.server.application.*
import io.ktor.server.auth.*
import io.ktor.server.http.content.*
import io.ktor.server.jetty.jakarta.*
import io.ktor.server.plugins.contentnegotiation.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import io.ktor.server.sse.*
import io.ktor.sse.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlin.time.Duration.Companion.seconds
import tools.jackson.databind.json.JsonMapper
import tools.jackson.module.kotlin.kotlinModule
import us.bloch.pool.ActivePoolStatus
import us.bloch.pool.Body
import us.bloch.pool.PoolController
import us.bloch.pool.PoolStatus
import java.io.IOException
import java.security.MessageDigest

// Jackson mix-in attached to PoolStatus so serialized JSON includes a "statusType" discriminator
// (the concrete record's simple class name, e.g. "ActivePoolStatus").
// This lets clients distinguish between the different status types.
@JsonTypeInfo(
    use = JsonTypeInfo.Id.SIMPLE_NAME,
    include = JsonTypeInfo.As.PROPERTY,
    property = "statusType",
)
private interface PoolStatusMixIn

internal fun createJsonMapper(): JsonMapper = JsonMapper.builder()
    .addModule(kotlinModule())
    .addMixIn(PoolStatus::class.java, PoolStatusMixIn::class.java)
    .build()

/** Returns the body currently heating below its setpoint, or `null` if no heating incident is active. */
private fun activeHeatingBody(status: PoolStatus): Body? {
    if (status !is ActivePoolStatus || !status.heaterOn) return null
    val body = status.activeBody ?: return null
    val seekTemp = when (body) {
        Body.POOL -> status.poolSeekTemperature
        Body.SPA -> status.spaSeekTemperature
    }
    return if (status.waterTemp < seekTemp) body else null
}

fun main(args: Array<String>): Unit = EngineMain.main(args)

@Suppress("unused") // Loaded reflectively by Ktor via application.conf
fun Application.module() {
    val config = ServerConfig.from(environment.config)
    log.info("Starting PoolWeb with config: $config")

    // Jackson JsonMapper for serializing pool status/state and deserializing requests.
    val mapper = createJsonMapper()
    val stateStore = PoolStateStore.open(config.stateFile, mapper)

    val poolBuilder = config.serialPort?.let { PoolController.builder(it) } ?: PoolController.builder()
    val pool = poolBuilder.apply {
        for (f in config.features) {
            if (f.activeOnly) activeOnlyFeature(f.feature, f.name)
            else feature(f.feature, f.name)
        }
        for ((body, profile) in stateStore.thermalProfiles()) {
            thermalProfile(body, profile)
            log.info(
                "Loaded persisted {} thermal profile: {} deg/hr, k={}/hr",
                body,
                "%.2f".format(profile.heatingRate()),
                "%.4f".format(profile.coolingRate()),
            )
        }
        config.chlorinatorPolicy?.let { policyConfig ->
            chlorinatorPolicy(policyConfig.toPolicy())
            log.info("Configured chlorinator policy: {}", policyConfig)
        }
    }.build()
    log.info("Opened pool controller: $pool")

    val activeOnlyFeatures = pool.activeOnlyFeatures()
    val features = pool.features().map { [feature, name] ->
        FeatureConfig(feature = feature, name = name, activeOnly = feature in activeOnlyFeatures)
    }

    val expectedUsername = config.auth.username.toByteArray(Charsets.UTF_8)
    val expectedPassword = config.auth.password.toByteArray(Charsets.UTF_8)

    install(Authentication) {
        basic("basic") {
            realm = "pool controls"
            validate { (val name, val password) ->
                val usernameMatches = MessageDigest.isEqual(name.toByteArray(Charsets.UTF_8), expectedUsername)
                val passwordMatches = MessageDigest.isEqual(password.toByteArray(Charsets.UTF_8), expectedPassword)
                if (usernameMatches && passwordMatches) {
                    UserIdPrincipal(name)
                } else {
                    null
                }
            }
        }
    }

    install(SSE)
    install(ContentNegotiation) {
        register(ContentType.Application.Json, JacksonConverter(mapper))
    }

    // Set up PoolController's event callback and adapt its blocking behavior for coroutines via a MutableStateFlow.
    // This will be used to push pool events to clients.
    // If the server misses an update for a client, that update will be skipped for them.
    // This is reasonable behavior for SSE: we are trying to provide clients with the most recent state at any time,
    // not a complete record of states.
    // If we did want to provide a complete record of states, we would provide an alternate method for doing so
    // which handles relevant features like historical states.
    fun persistThermalProfileIfChanged(body: Body) {
        val profile = pool.thermalProfile(body).orElse(null) ?: return
        if (profile == stateStore.thermalProfiles()[body]) return
        try {
            stateStore.setThermalProfile(body, profile)
            log.info(
                "Persisted {} thermal profile: {} deg/hr, k={}/hr",
                body,
                "%.2f".format(profile.heatingRate()),
                "%.4f".format(profile.coolingRate()),
            )
        } catch (e: IOException) {
            log.error("Failed to persist {} thermal profile {}", body, profile, e)
        }
    }

    val initialStatus = pool.status()
    val evtChannel = MutableStateFlow(initialStatus)
    var heatingBody = activeHeatingBody(initialStatus)
    pool.addStatusListener { status ->
        log.info("got pool event: $status")
        evtChannel.value = status

        val nowHeating = activeHeatingBody(status)
        val endedBody = heatingBody
        if (endedBody != null && endedBody != nowHeating) {
            persistThermalProfileIfChanged(endedBody)
        }
        heatingBody = nowHeating
    }

    monitor.subscribe(ApplicationStopping) {
        for (body in Body.entries) {
            persistThermalProfileIfChanged(body)
        }
        try {
            pool.close()
        } catch (e: IOException) {
            log.warn("Error closing pool controller", e)
        }
    }

    routing {
        // We want authentication for all the interesting routes here.
        authenticate("basic") {
            // pool control and monitoring routes
            route("/pool") {
                // configured features supported by this pool
                get("features") {
                    call.respond(features)
                }

                // persisted temperature presets per body
                get("presets") {
                    call.respond(stateStore.presets())
                }

                // configured automatic chlorinator policy (if any)
                get("chlorinator/policy") {
                    val response = when (val policy = config.chlorinatorPolicy) {
                        is ServerConfig.ChlorinatorPolicyConfig.Linear -> mapOf(
                            "configured" to true,
                            "type" to "linear",
                            "minTemp" to policy.minTemp,
                            "minOutput" to policy.minOutput,
                            "maxTemp" to policy.maxTemp,
                            "maxOutput" to policy.maxOutput,
                        )
                        null -> mapOf("configured" to false)
                    }
                    call.respond(response)
                }

                // SSE for pool status and preset updates
                sse("events", serialize = { _, it -> mapper.writeValueAsString(it) }) {
                    call.response.header("X-Accel-Buffering", "no")
                    heartbeat {
                        period = 15.seconds
                        event = ServerSentEvent(data = "", event = "heartbeat")
                    }
                    merge(
                        evtChannel.map { status -> "poolUpdate" to status as Any },
                        stateStore.presetsFlow.map { presets -> "presetsUpdate" to presets as Any },
                    ).collect { [eventName, payload] ->
                        log.info("sending $eventName to $this")
                        send(payload, eventName)
                    }
                }

                // body state change requests
                post("body") {
                    (val body, val state) = call.receive<BodyRequest>()
                    pool.setBodyState(body, state)
                    call.respond(mapOf("OK" to true))
                }

                // feature state change requests
                post("feature") {
                    val request = call.receive<FeatureRequest>()
                    log.info("feature request: $request")
                    val (feature, state) = request
                    try {
                        pool.setFeatureState(feature, state)
                    } catch (e: IllegalArgumentException) {
                        log.warn("Rejecting invalid feature request $request: ${e.message}")
                        call.respond(
                            HttpStatusCode.BadRequest,
                            mapOf("error" to (e.message ?: "Invalid feature request")),
                        )
                        return@post
                    }
                    call.respond(mapOf("OK" to true))
                }

                // temperature seek requests
                post("seekTemp") {
                    (val body, val targetTemp) = call.receive<SeekTempRequest>()
                    pool.setSeekTemp(body, targetTemp)
                    call.respond(mapOf("OK" to true))
                }

                // temperature preset update requests
                post("preset") {
                    val request = call.receive<PresetRequest>()
                    log.info("preset request: $request")
                    val (body, slot, targetTemp) = request
                    try {
                        stateStore.setPreset(body, slot, targetTemp)
                    } catch (e: IllegalArgumentException) {
                        log.warn("Rejecting invalid preset request $request: ${e.message}")
                        call.respond(
                            HttpStatusCode.BadRequest,
                            mapOf("error" to (e.message ?: "Invalid preset request")),
                        )
                        return@post
                    }
                    call.respond(mapOf("OK" to true))
                }

                // chlorinator output setpoint (or same-day policy override for POOL) requests
                post("chlorinator") {
                    val request = call.receive<ChlorinatorOutputRequest>()
                    log.info("chlorinator output request: $request")
                    val (body, outputPercent) = request
                    try {
                        pool.setChlorinatorOutput(body, outputPercent)
                    } catch (e: IllegalArgumentException) {
                        log.warn("Rejecting invalid chlorinator request $request: ${e.message}")
                        call.respond(
                            HttpStatusCode.BadRequest,
                            mapOf("error" to (e.message ?: "Invalid chlorinator output request")),
                        )
                        return@post
                    }
                    call.respond(mapOf("OK" to true))
                }
            }
        }
        get("/") { call.respondRedirect("/static/pool.html") }
        staticResources("/static", "static")
        get("/v2") { call.respondRedirect("/v2/pool.html") }
        staticResources("/v2", "v2", index = "pool.html")
    }
}