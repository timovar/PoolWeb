package us.bloch.poolweb

import io.ktor.server.config.*
import java.nio.file.Files
import java.nio.file.Path

/**
 * Configuration required to initialize a PoolWeb server.
 *
 * @property serialPort The serial port used to communicate with the pool controller.
 *   On Linux, this is a path to a serial device (e.g. `/dev/ttyUSB0`).
 *   On Windows, this is a serial port name (e.g. `COM1`).
 * @property auth Authentication configuration for the server.
 */
data class ServerConfig(
    val serialPort: String,
    val auth: AuthConfig,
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

    companion object {
        /**
         * Creates a [ServerConfig] from properties defined in [config].
         *
         * - [ServerConfig.serialPort] is loaded from `pool.serialPort` (trimmed).
         *   With the default configuration, this defaults to `/dev/ttyUSB0` and can be
         *   overridden via the `POOL_SERIAL_PORT` environment variable.
         * - [AuthConfig.username] is loaded from `pool.auth.username` (trimmed).
         *   With the default configuration, this defaults to `pool` and can be
         *   overridden via the `POOL_USERNAME` environment variable.
         * - [AuthConfig.password] is loaded either directly from `pool.auth.password` or
         *   from the UTF-8 contents of the file specified by `pool.auth.passwordFile`
         *   (with trailing `\r` and `\n` characters stripped). Only one of these properties
         *   may be defined at once. With the default configuration, neither has a default;
         *   they can be set via `POOL_PASSWORD` or `POOL_PASSWORD_FILE` respectively.
         *
         * @throws IllegalStateException if a required property is missing or empty/blank,
         *   if both `pool.auth.password` and `pool.auth.passwordFile` are set, or if the
         *   configured password file does not exist, is not a regular file, or is empty.
         * @throws java.io.IOException if the configured password file cannot be read.
         */
        fun from(config: ApplicationConfig): ServerConfig {
            val serialPort = config.propertyOrNull("pool.serialPort")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: error("Missing required configuration: pool.serialPort " +
                        "(POOL_SERIAL_PORT environment variable in the default config)")

            val username = config.propertyOrNull("pool.auth.username")?.getString()?.trim()
                ?.takeIf { it.isNotEmpty() }
                ?: error("Missing required configuration: pool.auth.username " +
                        "(POOL_USERNAME environment variable in the default config)")

            val password = resolvePassword(config)
            return ServerConfig(
                serialPort = serialPort,
                auth = AuthConfig(username = username, password = password),
            )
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
