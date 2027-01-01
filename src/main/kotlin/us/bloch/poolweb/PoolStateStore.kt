package us.bloch.poolweb

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.slf4j.LoggerFactory
import tools.jackson.databind.json.JsonMapper
import us.bloch.pool.Body
import us.bloch.pool.ThermalProfile
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.StandardCopyOption

/**
 * Serializable server-side state persisted to disk in JSON format, holding user-programmable
 * temperature presets and learned thermal profiles for each body of water.
 *
 * @property presets Ordered temperature presets (°F) per [Body], each containing
 *   [PoolStateStore.PRESET_SLOT_COUNT] integer values.
 * @property thermalProfiles Learned or configured [ThermalProfile]s per [Body].
 */
data class PersistedState(
    val presets: Map<Body, List<Int>> = PoolStateStore.DEFAULT_PRESETS,
    val thermalProfiles: Map<Body, ThermalProfile> = emptyMap(),
)

/**
 * Thread-safe, atomically persisted JSON store for PoolWeb's durable state (temperature presets
 * and thermal profiles). Exposes [presetsFlow] so SSE clients receive live updates whenever any
 * client reprograms a preset.
 */
class PoolStateStore private constructor(
    private val stateFile: Path,
    private val mapper: JsonMapper,
    initialState: PersistedState,
) {
    private val lock = Any()
    private var state: PersistedState = initialState
    private val _presetsFlow = MutableStateFlow(initialState.presets)

    /** Live stream of the current preset temperatures (°F) per [Body]. */
    val presetsFlow: StateFlow<Map<Body, List<Int>>> = _presetsFlow.asStateFlow()

    /** Returns the current preset temperatures (°F) per [Body]. */
    fun presets(): Map<Body, List<Int>> = _presetsFlow.value

    /** Returns the currently persisted [ThermalProfile]s per [Body]. */
    fun thermalProfiles(): Map<Body, ThermalProfile> = synchronized(lock) { state.thermalProfiles }

    /**
     * Overwrites preset [slot] for [body] with [targetTemp] (°F), persists the updated state
     * atomically to disk, and broadcasts the new preset map on [presetsFlow].
     *
     * @throws IllegalArgumentException if [slot] is out of range (`0 until PRESET_SLOT_COUNT`)
     *   or [targetTemp] is outside `[MIN_PRESET_TEMP, MAX_PRESET_TEMP]`.
     * @throws java.io.IOException if writing the state file fails.
     */
    fun setPreset(body: Body, slot: Int, targetTemp: Int): Map<Body, List<Int>> {
        require(slot in 0 until PRESET_SLOT_COUNT) {
            "Preset slot out of range: $slot (must be 0..${PRESET_SLOT_COUNT - 1})"
        }
        require(targetTemp in MIN_PRESET_TEMP..MAX_PRESET_TEMP) {
            "Preset temperature out of range: $targetTemp (must be $MIN_PRESET_TEMP..$MAX_PRESET_TEMP)"
        }

        val updatedPresets = synchronized(lock) {
            val currentSlots = state.presets[body] ?: DEFAULT_PRESETS.getValue(body)
            val updatedSlots = currentSlots.toMutableList().apply { this[slot] = targetTemp }.toList()
            val nextPresets = state.presets.toMutableMap().apply { this[body] = updatedSlots }.toMap()
            val nextState = state.copy(presets = nextPresets)
            writeAtomically(nextState)
            state = nextState
            nextPresets
        }
        _presetsFlow.value = updatedPresets
        return updatedPresets
    }

    /**
     * Persists [profile] for [body] atomically to disk.
     *
     * @throws java.io.IOException if writing the state file fails.
     */
    fun setThermalProfile(body: Body, profile: ThermalProfile) {
        synchronized(lock) {
            val nextProfiles = state.thermalProfiles.toMutableMap().apply { this[body] = profile }.toMap()
            val nextState = state.copy(thermalProfiles = nextProfiles)
            writeAtomically(nextState)
            state = nextState
        }
    }

    private fun writeAtomically(nextState: PersistedState) {
        val parent = stateFile.toAbsolutePath().parent
        if (parent != null) Files.createDirectories(parent)

        val tempFile = stateFile.resolveSibling("${stateFile.fileName}.tmp")
        val json = mapper.writerWithDefaultPrettyPrinter().writeValueAsString(nextState)
        Files.writeString(tempFile, json)
        try {
            Files.move(tempFile, stateFile, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
        } catch (_: AtomicMoveNotSupportedException) {
            Files.move(tempFile, stateFile, StandardCopyOption.REPLACE_EXISTING)
        }
    }

    companion object {
        private val log = LoggerFactory.getLogger(PoolStateStore::class.java)

        /** Number of programmable preset buttons per body. */
        const val PRESET_SLOT_COUNT = 2

        /** Minimum allowed preset temperature in °F. */
        const val MIN_PRESET_TEMP = 40

        /** Maximum allowed preset temperature in °F. */
        const val MAX_PRESET_TEMP = 104

        /** Initial per-body preset temperatures (°F) used when no state file exists yet. */
        val DEFAULT_PRESETS: Map<Body, List<Int>> = mapOf(
            Body.POOL to listOf(78, 84),
            Body.SPA to listOf(94, 101),
        )

        /**
         * Opens a [PoolStateStore] backed by [stateFile], loading any existing persisted state.
         * Missing bodies fall back to [DEFAULT_PRESETS]; if the file does not exist yet, defaults
         * are used in memory until the first mutation writes the file.
         */
        fun open(stateFile: Path, mapper: JsonMapper): PoolStateStore {
            val loaded = if (Files.isRegularFile(stateFile)) {
                runCatching {
                    val raw = mapper.readValue(Files.readString(stateFile), PersistedState::class.java)
                    normalize(raw)
                }.onFailure { err ->
                    log.warn("Failed to read state file {}; falling back to defaults", stateFile, err)
                }.getOrDefault(PersistedState())
            } else {
                PersistedState()
            }
            return PoolStateStore(stateFile, mapper, loaded)
        }

        private fun normalize(raw: PersistedState): PersistedState {
            val normalizedPresets = Body.entries.associateWith { body ->
                val slots = raw.presets[body]
                if (slots != null && slots.size == PRESET_SLOT_COUNT && slots.all { it in MIN_PRESET_TEMP..MAX_PRESET_TEMP }) {
                    slots.toList()
                } else {
                    if (slots != null) {
                        log.warn("Ignoring invalid presets for {}: {}; using defaults", body, slots)
                    }
                    DEFAULT_PRESETS.getValue(body)
                }
            }
            return raw.copy(presets = normalizedPresets)
        }
    }
}
