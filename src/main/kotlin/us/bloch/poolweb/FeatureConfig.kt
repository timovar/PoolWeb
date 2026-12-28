package us.bloch.poolweb

import us.bloch.pool.Feature

/**
 * Configuration for a single supported pool feature.
 *
 * @property feature The underlying pool controller [Feature].
 * @property name A non-blank human-readable display name for the feature.
 * @property activeOnly Whether a body of water must be active in order for the feature to be activated.
 */
data class FeatureConfig(
    val feature: Feature,
    val name: String,
    val activeOnly: Boolean = false,
) {
    init {
        require(name.isNotBlank()) { "Feature name must not be blank" }
    }
}
