package us.bloch.poolweb

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.module.kotlin.registerKotlinModule
import io.ktor.application.Application
import io.ktor.application.call
import io.ktor.application.install
import io.ktor.application.log
import io.ktor.auth.Authentication
import io.ktor.auth.UserIdPrincipal
import io.ktor.auth.authenticate
import io.ktor.auth.basic
import io.ktor.features.ContentNegotiation
import io.ktor.http.CacheControl.NoCache
import io.ktor.http.ContentType
import io.ktor.http.content.resources
import io.ktor.http.content.static
import io.ktor.jackson.JacksonConverter
import io.ktor.request.receive
import io.ktor.response.cacheControl
import io.ktor.response.respond
import io.ktor.response.respondRedirect
import io.ktor.response.respondTextWriter
import io.ktor.routing.get
import io.ktor.routing.post
import io.ktor.routing.route
import io.ktor.routing.routing
import io.ktor.server.jetty.EngineMain
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.channels.BroadcastChannel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.channels.ConflatedBroadcastChannel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import us.bloch.pool.PoolController
import us.bloch.pool.PoolStatus
import kotlin.concurrent.thread

fun main(args: Array<String>): Unit = EngineMain.main(args)

@UseExperimental(ExperimentalCoroutinesApi::class)
fun Application.module() {
    // Set up pool controller event callback to push pool events to clients
    val pool = PoolController("/dev/ttyUSB0") // todo this should probably be configurable.
    pool.synchronizeClock()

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
    val evtChannel = ConflatedBroadcastChannel<PoolStatus>()
    pool.addStatusListener { status ->
        log.info("got pool event: $status")
        runBlocking { evtChannel.send(status) }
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
                        val subscription = evtChannel.openSubscription()
                        while (true) {
                            val newStatus = subscription.receive()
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
        static("/static") {
            resources("static")
        }
    }
}