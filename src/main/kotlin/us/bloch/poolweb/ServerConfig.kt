package us.bloch.poolweb

import io.ktor.server.config.*
import us.bloch.pool.ChlorinatorPolicy
import us.bloch.pool.Feature
import java.nio.file.Files
import java.nio.file.Path
import java.util.Locale

/**
 * Configuration required to initialize a PoolWeb server.
 *
 * @property serialPort The serial port used to communicate with the pool controller, or `null` to
 *   auto-detect the sole serial port on the system.
 *   On Linux, this is a path to a serial device (e.g. `/dev/ttyUSB0`).
 *   On Windows, this is a serial port name (e.g. `COM1`).
 * @property auth Authentication configuration for the server.
 * @property features Supported pool features in configuration order, or empty to use
 *   [us.bloch.pool.PoolController]'s default feature set.
 * @property stateFile Path to the JSON file storing durable server state (temperature presets
 *   and learned thermal profiles). Defaults to `~/.poolweb/state.json`.
 * @property chlorinatorPolicy Optional automatic daily pool chlorinator policy, or `null` if
 *   automatic adjustment is disabled.
 */
data class ServerConfig(
    val serialPort: String? = null,
    val auth: AuthConfig,
    val features: List<FeatureConfig> = emptyList(),
    val stateFile: Path = defaultStateFile(),
    val chlorinatorPolicy: ChlorinatorPolicyConfig? = null,
) {
    /**
     * Authentication configuration for a PoolWeb server.
     *
     * @property username The username used to sign in to the PoolWeb application.
     * @property password The password used to sign in to the PoolWeb application.
     */
    data class AuthConfig(
        val username: String,
        val password: String,
    ) {
        override fun toString(): String = "AuthConfig(username='$username', password=****)"
    }

    /** Configuration for an automatic daily pool [ChlorinatorPolicy]. */
    sealed interface ChlorinatorPolicyConfig {
        /** Builds the corresponding [ChlorinatorPolicy] instance. */
        fun toPolicy(): ChlorinatorPolicy

        /**
         * Linear water-temperature-to-output chlorinator policy backed by [ChlorinatorPolicy.linear].
         *
         * @property minTemp Lower water temperature anchor in °F (must be less than [maxTemp]).
         * @property minOutput Output percentage at or below [minTemp], in `0..100`.
         * @property maxTemp Upper water temperature anchor in °F (must exceed [minTemp]).
         * @property maxOutput Output percentage at or above [maxTemp], in `0..100`.
         */
        data class Linear(
            val minTemp: Int,
            val minOutput: Int,
            val maxTemp: Int,
            val maxOutput: Int,
        ) : ChlorinatorPolicyConfig {
            init {
                require(minTemp < maxTemp) {
                    "minTemp ($minTemp) must be less than maxTemp ($maxTemp)"
                }
                require(minOutput in 0..100 && maxOutput in 0..100) {
                    "Output percentages must be in 0..100: $minOutput, $maxOutput"
                }
            }

            override fun toPolicy(): ChlorinatorPolicy =
                ChlorinatorPolicy.linear(minTemp, minOutput, maxTemp, maxOutput)
        }
    }

    companion object {
        /** Returns the default JSON state file path (`~/.poolweb/state.json`). */
        fun defaultStateFile(): Path = Path.of(System.getProperty("user.home"), ".poolweb", "state.json")

        /**
         * Creates a [ServerConfig] from properties defined in [config].
         *
         * - [ServerConfig.serialPort] is optionally loaded from `pool.serialPort` (trimmed).
         *   With the default configuration, this is unset (defaulting to auto-detection of the
         *   sole serial port on the system) and can be set via the `POOL_SERIAL_PORT`
         *   environment variable.
         * - [AuthConfig.username] is loaded from `pool.auth.username` (trimmed).
         *   With the default configuration, this defaults to `pool` and can be
         *   overridden via the `POOL_USERNAME` environment variable.
         * - [AuthConfig.password] is loaded either directly from `pool.auth.password` or
         *   from the UTF-8 contents of the file specified by `pool.auth.passwordFile`
         *   (with trailing `\r` and `\n` characters stripped). Only one of these properties
         *   may be defined at once. With the default configuration, neither has a default;
         *   they can be set via `POOL_PASSWORD` or `POOL_PASSWORD_FILE` respectively.
         * - [ServerConfig.features] is optionally loaded from `pool.features`, a non-empty list
         *   of objects with required `feature` (a [Feature] enum name, case-insensitive) and
         *   `name` (non-blank, trimmed), plus optional boolean `activeOnly` (default `false`).
         *   If `pool.features` is omitted, [ServerConfig.features] is empty and
         *   [us.bloch.pool.PoolController]'s default feature set is used. An explicitly empty
         *   `pool.features` list is rejected.
         * - [ServerConfig.stateFile] is optionally loaded from `pool.stateFile` (trimmed),
         *   defaulting to `~/.poolweb/state.json` (and configurable via `POOL_STATE_FILE`).
         * - [ServerConfig.chlorinatorPolicy] is optionally loaded from `pool.chlorinatorPolicy`.
         *   Currently supports `type = "linear"` (case-insensitive) with required integer fields
         *   `minTemp`, `minOutput`, `maxTemp`, and `maxOutput`.
         *
         * @throws IllegalStateException if a required property is missing or empty/blank,
         *   if both `pool.auth.password` and `pool.auth.passwordFile` are set, if the
         *   configured password file does not exist, is not a regular file, or is empty,
         *   if `pool.features` is explicitly empty or contains invalid/duplicate entries,
         *   or if `pool.chlorinatorPolicy` has an unsupported type or invalid parameters.
         * @throws ApplicationConfigurationException if `pool.features` is not a list of objects.
         * @throws java.io.IOException if the configured password file cannot be read.
         */
        fun from(config: ApplicationConfig): ServerConfig {
            val serialPort = config.propertyOrNull("pool.serialPort")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }

            val username = config.propertyOrNull("pool.auth.username")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: error(
                    "Missing required configuration: pool.auth.username " +
                            "(POOL_USERNAME environment variable in the default config)"
                )

            val password = resolvePassword(config)
            val features = resolveFeatures(config)
            val stateFile = config.propertyOrNull("pool.stateFile")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?.let { Path.of(it) }
                ?: defaultStateFile()
            val chlorinatorPolicy = resolveChlorinatorPolicy(config)
            return ServerConfig(
                serialPort = serialPort,
                auth = AuthConfig(username = username, password = password),
                features = features,
                stateFile = stateFile,
                chlorinatorPolicy = chlorinatorPolicy,
            )
        }

        /** Loads the optional automatic chlorinator policy from [config]. */
        private fun resolveChlorinatorPolicy(config: ApplicationConfig): ChlorinatorPolicyConfig? {
            if (config.keys().none { it == "pool.chlorinatorPolicy" || it.startsWith("pool.chlorinatorPolicy.") }) {
                return null
            }

            val policyConfig = config.config("pool.chlorinatorPolicy")
            val rawType = policyConfig.propertyOrNull("type")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: error("Missing required configuration: pool.chlorinatorPolicy.type")

            return when (rawType.lowercase(Locale.ROOT)) {
                "linear" -> {
                    val minTemp = requireInt(policyConfig, "minTemp")
                    val minOutput = requireInt(policyConfig, "minOutput")
                    val maxTemp = requireInt(policyConfig, "maxTemp")
                    val maxOutput = requireInt(policyConfig, "maxOutput")
                    try {
                        ChlorinatorPolicyConfig.Linear(minTemp, minOutput, maxTemp, maxOutput)
                    } catch (e: IllegalArgumentException) {
                        error("Invalid configuration in pool.chlorinatorPolicy: ${e.message}")
                    }
                }
                else -> error(
                    "Unknown chlorinator policy type in pool.chlorinatorPolicy.type: '$rawType' " +
                            "(valid types: linear)"
                )
            }
        }

        private fun requireInt(config: ApplicationConfig, key: String): Int {
            val raw = config.propertyOrNull(key)?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: error("Missing required configuration: pool.chlorinatorPolicy.$key")
            return raw.toIntOrNull()
                ?: error("Invalid integer in pool.chlorinatorPolicy.$key: '$raw'")
        }

        /** Loads the configured feature list from [config] according to the rules documented on [from]. */
        private fun resolveFeatures(config: ApplicationConfig): List<FeatureConfig> {
            if (config.propertyOrNull("pool.features") == null) return emptyList()

            val entries = config.configList("pool.features")
            if (entries.isEmpty()) {
                error("Invalid configuration: pool.features must not be empty; omit pool.features to use defaults")
            }

            val seen = mutableSetOf<Feature>()
            return entries.mapIndexed { index, entry ->
                val rawFeature = entry.propertyOrNull("feature")?.getString()?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: error("Missing required configuration: pool.features[$index].feature")
                val feature = runCatching { Feature.valueOf(rawFeature.uppercase(Locale.ROOT)) }
                    .getOrElse {
                        error(
                            "Unknown feature in pool.features[$index].feature: '$rawFeature' " +
                                    "(valid features: ${Feature.entries.joinToString()})"
                        )
                    }
                if (!seen.add(feature)) {
                    error("Duplicate feature in configuration - pool.features[$index]: $feature")
                }

                val name = entry.propertyOrNull("name")?.getString()?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?: error("Missing required configuration: pool.features[$index].name")

                val activeOnly = entry.propertyOrNull("activeOnly")?.getString()?.trim()
                    ?.let { raw ->
                        raw.lowercase(Locale.ROOT).toBooleanStrictOrNull()
                            ?: error("Invalid boolean in pool.features[$index].activeOnly: '$raw'")
                    }
                    ?: false

                FeatureConfig(feature = feature, name = name, activeOnly = activeOnly)
            }
        }

        /** Loads the password from [config] according to the rules documented on [from]. */
        private fun resolvePassword(config: ApplicationConfig): String {
            val inlinePassword = config.propertyOrNull("pool.auth.password")?.getString()
                ?.takeIf { it.isNotEmpty() }
            val passwordFilePath = config.propertyOrNull("pool.auth.passwordFile")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }

            if (inlinePassword != null && passwordFilePath != null) {
                error(
                    "Conflicting configuration: set either pool.auth.password " +
                            "or pool.auth.passwordFile, not both"
                )
            }

            if (passwordFilePath != null) {
                val path = Path.of(passwordFilePath)
                if (!Files.isRegularFile(path)) {
                    error("Configured password file does not exist or is not a regular file: $path")
                }
                val filePassword = Files.readString(path).trimEnd('\r', '\n')
                if (filePassword.isEmpty()) {
                    error("Configured password file is empty: $path")
                }
                return filePassword
            }

            return inlinePassword
                ?: error(
                    "Missing required password: configure pool.auth.password " +
                            "or pool.auth.passwordFile " +
                            "(POOL_PASSWORD or POOL_PASSWORD_FILE environment variable in the default config)"
                )
        }
    }
}
