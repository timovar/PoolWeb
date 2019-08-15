package us.bloch.poolweb

import com.fasterxml.jackson.core.util.DefaultIndenter
import com.fasterxml.jackson.core.util.DefaultPrettyPrinter
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.databind.module.SimpleModule
import io.ktor.application.*
import io.ktor.auth.Authentication
import io.ktor.auth.UserIdPrincipal
import io.ktor.auth.authenticate
import io.ktor.auth.basic
import io.ktor.client.utils.CacheControl
import io.ktor.features.ContentNegotiation
import io.ktor.http.CacheControl.*
import io.ktor.http.ContentType
import io.ktor.http.content.resources
import io.ktor.http.content.static
import io.ktor.jackson.jackson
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
import io.ktor.sessions.Sessions
import us.bloch.pool.PoolController

fun main(args: Array<String>): Unit = EngineMain.main(args)

fun Application.module() {
    // Set up pool controller event callback to push pool events to clients
    val pool = PoolController("/dev/ttyUSB0") // todo this should probably be configurable.
    // todo figure out whether to do encryption in this server, or with a proxy
    install(Authentication) {
        basic("basic") {
            realm = "pool controls" // whatever, I dunno. Can look this up later.
            // based on demo code. Is this couth? todo look up principal types
            validate { cred ->
                // todo how do we store credentials? Some sort of salted hash?Probably don't want to leave it hard-coded here.
                if (cred.name == "pool" && cred.password == "test")
                UserIdPrincipal(cred.name)
                else null
            }
        }
    }
    install(ContentNegotiation) {
        jackson {
            configure(SerializationFeature.INDENT_OUTPUT, true)
            setDefaultPrettyPrinter(DefaultPrettyPrinter().apply {
                indentArraysWith(DefaultPrettyPrinter.FixedSpaceIndenter.instance)
                indentObjectsWith(DefaultIndenter("  ", "\n"))
            })
        }
    }

    // Jackson ObjectMapper for serializing pool status for SSE.
    // todo use this same object for ktor content negotiation instead of making a new one
    val mapper = ObjectMapper()
    val poolStatusSerModule = SimpleModule("PoolStatus serializer")
    poolStatusSerModule.addSerializer(PoolStatusSerializer())
    mapper.registerModule(poolStatusSerModule)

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
                        pool.subscribe().use { sub ->
                            log.info("subscribed to pool events")
                            // we send an initial status so the client has something to display quickly.
                            // we could alternatively build the HTML dynamically,
                            // and send it pre-populated with initial values. todo is that better?
                            val initialStatus = pool.status()
                            write("event: poolUpdate\n" +
                                    "data: ${mapper.writeValueAsString(initialStatus)}\n\n")
                            flush()
                            val eventQueue = sub.queue()
                            while (true) {
                                val newStatus = eventQueue.take()
                                log.info("got pool event: $newStatus")
                                write("event: poolUpdate\n" +
                                        "data: ${mapper.writeValueAsString(newStatus)} \n\n")
                                flush()
                            }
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