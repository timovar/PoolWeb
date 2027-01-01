/**
 * Wire protocol types matching `us.bloch.pool.*` and `us.bloch.poolweb.*` JSON payloads.
 */

/** Controllable body of water (matches `us.bloch.pool.Body`). */
export type Body = "POOL" | "SPA";

/** Desired power state for a body or feature request (matches `us.bloch.pool.PowerState`). */
export type PowerState = "ON" | "OFF";

/** Auxiliary or virtual controller circuit (matches `us.bloch.pool.Feature`). */
export type Feature =
  | "AUX1"
  | "AUX2"
  | "AUX3"
  | "FEATURE1"
  | "FEATURE2"
  | "FEATURE3"
  | "FEATURE4"
  | "HEAT_BOOST";

/** Configured heat source for a body of water (matches `us.bloch.pool.HeatSource`). */
export type HeatSource = "UNHEATED" | "HEATER" | "SOLAR_PREF" | "SOLAR";

/** Transient controller operating condition (matches `us.bloch.pool.SystemCondition`). */
export type SystemCondition = "SERVICE_MODE" | "FREEZE_PROTECTION" | "DELAY_IN_PROGRESS";

/** Fault or maintenance alert reported by the salt chlorinator (matches `us.bloch.pool.ChlorinatorAlert`). */
export type ChlorinatorAlert =
  | "LOW_FLOW"
  | "LOW_SALT"
  | "VERY_LOW_SALT"
  | "HIGH_CURRENT"
  | "CLEAN_CELL"
  | "LOW_VOLTAGE"
  | "WATER_TEMP_LOW";

/** Server-configured feature entry returned by `GET /pool/features`. */
export interface FeatureConfig {
  /** Underlying controller feature enum name. */
  readonly feature: Feature;
  /** Human-readable button label configured on the server. */
  readonly name: string;
  /** Whether a body of water must be active for this feature to be turned on. */
  readonly activeOnly: boolean;
}

/** Operating telemetry for the variable-speed pump (matches `us.bloch.pool.PumpStatus`). */
export interface PumpStatus {
  /** Current pump speed in revolutions per minute. */
  readonly speedInRpm: number;
  /** Current pump power draw in watts. */
  readonly powerInWatts: number;
  /** Controller pump fault code (`0` indicates normal operation with no error). */
  readonly errorCode: number;
}

/** Status and setpoints for the salt chlorine generator (matches `us.bloch.pool.ChlorinatorStatus`). */
export interface ChlorinatorStatus {
  /** Sanitizer output setpoint for the pool (`0`–`100`%). */
  readonly poolOutputPercent: number;
  /** Sanitizer output setpoint for the spa (`0`–`100`%). */
  readonly spaOutputPercent: number;
  /** Measured salt concentration in parts per million (50 ppm increments). */
  readonly saltPpm: number;
  /** Active chlorinator alerts; empty under normal operation. */
  readonly alerts: readonly ChlorinatorAlert[];
}

/** Fields shared by all reachable `PoolStatus` variants (`ActivePoolStatus` and `InactivePoolStatus`). */
interface ReachablePoolStatusBase {
  /** Local wall-clock time reported by the pool controller (ISO-8601 `HH:mm:ss`). */
  readonly time: string;
  /** Features currently turned on. */
  readonly activeFeatures: readonly Feature[];
  /** Active transient controller conditions; empty under normal operation. */
  readonly conditions: readonly SystemCondition[];
  /** Ambient air temperature in °F. */
  readonly airTemp: number;
  /** Configured pool target temperature in °F. */
  readonly poolSeekTemperature: number;
  /** Configured spa target temperature in °F. */
  readonly spaSeekTemperature: number;
  /** Configured heat source for the pool. */
  readonly poolHeatSource: HeatSource;
  /** Configured heat source for the spa. */
  readonly spaHeatSource: HeatSource;
  /** Current variable-speed pump telemetry. */
  readonly pumpStatus: PumpStatus;
  /** Current salt chlorine generator telemetry, or `null` if no chlorinator is present. */
  readonly chlorinatorStatus: ChlorinatorStatus | null;
}

/** Status when water is actively circulating through either the pool or the spa. */
export interface ActivePoolStatus extends ReachablePoolStatusBase {
  /** Jackson polymorphic type discriminator. */
  readonly statusType: "ActivePoolStatus";
  /** Body currently circulating. */
  readonly activeBody: Body;
  /** Measured water temperature of the active body in °F. */
  readonly waterTemp: number;
  /** Whether a heater (gas or solar) is actively heating the active body. */
  readonly heaterOn: boolean;
  /**
   * Estimated time when the active body will reach its seek temperature while heating
   * (ISO-8601 instant string or Unix epoch seconds), or `null` if unavailable.
   */
  readonly estimatedSetpointTime: string | number | null;
}

/** Status when the controller is reachable but neither body is circulating. */
export interface InactivePoolStatus extends ReachablePoolStatusBase {
  /** Jackson polymorphic type discriminator. */
  readonly statusType: "InactivePoolStatus";
}

/** Status when the server cannot communicate with the pool controller hardware. */
export interface UnreachablePoolStatus {
  /** Jackson polymorphic type discriminator. */
  readonly statusType: "UnreachablePoolStatus";
  /** ISO-8601 local timestamp of last contact with the controller, or `null` if never contacted. */
  readonly lastContact: string | null;
}

/** Discriminated union of reachable pool controller statuses. */
export type ReachablePoolStatus = ActivePoolStatus | InactivePoolStatus;

/** Discriminated union of all `poolUpdate` SSE payloads, keyed by `statusType`. */
export type PoolStatus = ReachablePoolStatus | UnreachablePoolStatus;

/** Request body for `POST /pool/body`. */
export interface BodyRequest {
  readonly body: Body;
  readonly state: PowerState;
}

/** Request body for `POST /pool/feature`. */
export interface FeatureRequest {
  readonly feature: Feature;
  readonly state: PowerState;
}

/** Zero-based index of one of the two car-radio temperature preset buttons (`0` = left, `1` = right). */
export type PresetSlot = 0 | 1;

/** Persisted pair of temperature presets (°F) for each body of water. */
export type PresetMap = Readonly<Record<Body, readonly [number, number]>>;

/** Request body for `POST /pool/seekTemp`. */
export interface SeekTempRequest {
  readonly body: Body;
  /** Desired integer target temperature in °F. */
  readonly targetTemp: number;
}

/** Request body for `POST /pool/preset`. */
export interface PresetRequest {
  readonly body: Body;
  /** Zero-based preset slot to overwrite (`0` = left button, `1` = right button). */
  readonly slot: PresetSlot;
  /** Desired integer preset temperature in °F. */
  readonly targetTemp: number;
}

/** Request body for `POST /pool/chlorinator`. */
export interface ChlorinatorOutputRequest {
  readonly body: Body;
  /** Desired sanitizer output percentage (`0`–`100`). */
  readonly outputPercent: number;
}

/** Automatic chlorinator policy summary returned by `GET /pool/chlorinator/policy`. */
export type ChlorinatorPolicyInfo =
  | { readonly configured: false }
  | {
      readonly configured: true;
      readonly type: "linear";
      readonly minTemp: number;
      readonly minOutput: number;
      readonly maxTemp: number;
      readonly maxOutput: number;
    };
