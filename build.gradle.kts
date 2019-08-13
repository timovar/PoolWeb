group = "us.bloch.poolserver"
version = "1.0-SNAPSHOT"

val ktorVersion = "1.2.3"

repositories {
    mavenCentral()
}

plugins {
    kotlin("jvm") version "1.3.41"
    application
}

application {
    mainClassName = "io.ktor.server.jetty.EngineMain"
}

kotlin {
    dependencies {
        implementation(kotlin("stdlib-jdk8"))
        implementation("io.ktor:ktor-server-core:$ktorVersion")
        implementation("io.ktor:ktor-server-jetty:$ktorVersion")
        implementation("io.ktor:ktor-jackson:$ktorVersion")
        implementation("io.ktor:ktor-auth:$ktorVersion")
        implementation("ch.qos.logback:logback-classic:1.2.1")
        implementation(files("lib/Pool.jar"))
    }
}