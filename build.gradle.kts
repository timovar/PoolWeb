import org.gradle.language.jvm.tasks.ProcessResources

group = "us.bloch.poolweb"
version = "1.0-SNAPSHOT"

repositories {
    mavenCentral()
}

plugins {
    kotlin("jvm") version "2.5.0"
    id("org.jetbrains.dokka") version "2.3.0"
    id("org.siouan.frontend-jdk21") version "10.0.0"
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

val frontendDir = layout.projectDirectory.dir("src/main/frontend")
val generatedFrontendDir = layout.buildDirectory.dir("generated/frontend")

frontend {
    nodeVersion.set("22.14.0")
    nodeInstallDirectory.set(layout.projectDirectory.dir(".gradle/nodejs"))
    packageJsonDirectory.set(frontendDir.asFile)
    assembleScript.set("run build")
}

tasks.named("assembleFrontend") {
    inputs.files(
        frontendDir.file("package.json"),
        frontendDir.file("tsconfig.json"),
    )
    inputs.dir(frontendDir.dir("src"))
    outputs.dir(generatedFrontendDir)
}

tasks.named<ProcessResources>("processResources") {
    dependsOn("assembleFrontend")
    from(generatedFrontendDir)
}
