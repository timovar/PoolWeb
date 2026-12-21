package us.bloch.poolweb

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import io.ktor.http.*
import io.ktor.http.CacheControl.*
import io.ktor.serialization.jackson.*
import io.ktor.server.application.*
import io.ktor.server.auth.*
import io.ktor.server.http.content.*
import io.ktor.server.jetty.jakarta.*
import io.ktor.server.plugins.contentnegotiation.*
import io.ktor.server.request.*
import io.ktor.server.response.*
import io.ktor.server.routing.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import us.bloch.pool.PoolController
import us.bloch.pool.PoolStatus

fun main(args: Array<String>): Unit = EngineMain.main(args)

fun Application.module() {
    // Set up pool controller event callback to push pool events to clients
    val pool = PoolController.open("/dev/ttyUSB0") // todo this should probably be configurable.

    // We handle SSL with a back proxy
    install(Authentication) {
        basic("basic") {
            realm = "pool controls" // whatever, I dunno. Can look this up later.
            // based on demo code. Is this couth? todo look up principal types
            validate { cred ->
                // todo store this somewhere else, possibly as a hash
                if (cred.name == "pool" && cred.password == "test")
                UserIdPrincipal(cred.name)
                else null
            }
        }
    }

    // Jackson ObjectMapper for serializing pool status for SSE, and deserializing requests.
    val mapper = ObjectMapper().apply {
        val poolStatusSerModule = SimpleModule("PoolStatus serializer")
        poolStatusSerModule.addSerializer(PoolStatusSerializer())
        registerModule(poolStatusSerModule)
        registerKotlinModule()

        // I thought this was false by default, but now it looks like it isn't
        // JS EventSource chokes if the event data is over multiple lines, apparently.
        //configure(SerializationFeature.INDENT_OUTPUT, false)
    }
    install(ContentNegotiation) {
        register(ContentType.Application.Json, JacksonConverter(mapper))
    }

    // adapt PoolController's BlockingQueue-based event queue for use with coroutines
    val evtChannel = MutableStateFlow<PoolStatus>(pool.status())
    pool.addStatusListener { status ->
        log.info("got pool event: $status")
        runBlocking { evtChannel.emit(status) }
    }

    routing {
        // We want authentication for all the interesting routes here.
        authenticate("basic") {
            // pool control and monitoring routes
            route("/pool") {
                // SSE for pool status updates
                get("events") {
                    // this goes on until the client disappears
                    call.response.cacheControl(NoCache(null))
                    call.respondTextWriter(contentType = ContentType.Text.EventStream) {
                        log.info("subscribed to pool events")
                        val initialStatus = pool.status()
                        write("event: poolUpdate\n" +
                                "data: ${mapper.writeValueAsString(initialStatus)}\n\n")
                        flush()
                        evtChannel.collect { newStatus ->
                            log.info("sending update to $this")
                            write("event: poolUpdate\n" +
                                    "data: ${mapper.writeValueAsString(newStatus)}\n\n")
                            flush()
                        }
                    }
                }

                // body state change requests
                post("body") {
                    val request = call.receive<BodyRequest>()
                    val (body, state) = request
                    pool.setBodyState(body, state)
                    call.respond(mapOf("OK" to true))
                }

                // feature state change requests
                post("feature") {
                    val request = call.receive<FeatureRequest>()
                    log.info("feature request: ${request}")
                    val (feature, state) = request
                    pool.setFeatureState(feature, state)
                    call.respond(mapOf("OK" to true))
                }

                // temperature seek requests
                post("seekTemp") {
                    val request = call.receive<SeekTempRequest>()
                    val (body, targetTemp) = request
                    pool.setSeekTemp(body, targetTemp)
                    call.respond(mapOf("OK" to true))
                }
            }
        }
        get("/") { call.respondRedirect("/static/pool.html") } // this may be more interesting with authorization
        staticResources("/static", "static")
    }
}