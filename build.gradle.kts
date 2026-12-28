group = "us.bloch.poolweb"
version = "1.0-SNAPSHOT"

repositories {
    mavenCentral()
}

plugins {
    kotlin("jvm") version "2.5.0"
    id("org.jetbrains.dokka") version "2.3.0"
    application
}

application {
    mainClass = "us.bloch.poolweb.ApplicationKt"
}

kotlin {
    jvmToolchain(25)

    dependencies {
        implementation(ktorLibs.server.core)
        implementation(ktorLibs.server.jetty)
        implementation(ktorLibs.server.contentNegotiation)
        implementation(ktorLibs.server.sse)
        implementation(ktorLibs.server.auth)
        implementation(ktorLibs.serialization.jackson3)
        implementation(libs.logbackClassic)
        implementation(libs.pool)
    }
}
