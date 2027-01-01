/**
 * Typed HTTP client and reconnecting SSE connection manager for PoolWeb's `/pool/*` endpoints.
 */

import type {
  Body,
  BodyRequest,
  ChlorinatorOutputRequest,
  ChlorinatorPolicyInfo,
  Feature,
  FeatureConfig,
  FeatureRequest,
  PoolStatus,
  PowerState,
  PresetMap,
  PresetRequest,
  PresetSlot,
  SeekTempRequest,
} from "./protocol";

/** Starting reconnect backoff delay (ms); also the minimum healthy stream lifetime for a silent retry. */
const INITIAL_RECONNECT_DELAY_MS = 1000;
/** Upper bound on exponential reconnect backoff delay (ms). */
const MAX_RECONNECT_DELAY_MS = 60000;
/** Polling interval (ms) for updating the disconnect countdown display. */
const RECONNECT_TICK_MS = 500;

/**
 * Sends a JSON `POST` request and rejects with an `Error` if the HTTP response is not OK.
 * @param url - Endpoint path to POST to.
 * @param payload - Serializable request body.
 * @param label - Human-readable operation prefix for error messages.
 */
async function postJson<T>(url: string, payload: T, label: string): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    throw new Error(`${label} failed (HTTP ${response.status})`);
  }
}

/**
 * Fetches the ordered list of configured pool features from `/pool/features`.
 * @throws Error if the HTTP response status is not OK.
 */
export async function fetchFeatures(): Promise<FeatureConfig[]> {
  const response = await fetch("/pool/features");
  if (!response.ok) {
    throw new Error(`Failed to fetch features: HTTP ${response.status}`);
  }
  return (await response.json()) as FeatureConfig[];
}

/**
 * Requests a power-state change for a body of water via `/pool/body`.
 * @param body - Target body (`POOL` or `SPA`).
 * @param state - Desired power state (`ON` or `OFF`).
 * @throws Error if the HTTP response is not OK or the network request fails.
 */
export function setBodyState(body: Body, state: PowerState): Promise<void> {
  const payload: BodyRequest = { body, state };
  return postJson("/pool/body", payload, "Body request");
}

/**
 * Requests a power-state change for a configured pool feature via `/pool/feature`.
 * @param feature - Configured controller feature enum name.
 * @param state - Desired power state (`ON` or `OFF`).
 * @throws Error if the HTTP response is not OK or the network request fails.
 */
export function setFeatureState(feature: Feature, state: PowerState): Promise<void> {
  const payload: FeatureRequest = { feature, state };
  return postJson("/pool/feature", payload, "Feature request");
}

/**
 * Requests a new target (seek) temperature for a body of water via `/pool/seekTemp`.
 * @param body - Target body (`POOL` or `SPA`).
 * @param targetTemp - Desired integer setpoint in °F.
 * @throws Error if the HTTP response is not OK or the network request fails.
 */
export function setSeekTemp(body: Body, targetTemp: number): Promise<void> {
  const payload: SeekTempRequest = { body, targetTemp };
  return postJson("/pool/seekTemp", payload, "Seek temp request");
}

/**
 * Overwrites one persisted temperature preset slot for a body via `/pool/preset`.
 * @param body - Target body (`POOL` or `SPA`).
 * @param slot - Zero-based preset slot (`0` = left button, `1` = right button).
 * @param targetTemp - Desired integer preset temperature in °F.
 * @throws Error if the HTTP response is not OK or the network request fails.
 */
export function setPreset(body: Body, slot: PresetSlot, targetTemp: number): Promise<void> {
  const payload: PresetRequest = { body, slot, targetTemp };
  return postJson("/pool/preset", payload, "Preset request");
}

/**
 * Fetches the server's configured automatic chlorinator policy from `/pool/chlorinator/policy`.
 * @throws Error if the HTTP response status is not OK.
 */
export async function fetchChlorinatorPolicy(): Promise<ChlorinatorPolicyInfo> {
  const response = await fetch("/pool/chlorinator/policy");
  if (!response.ok) {
    throw new Error(`Failed to fetch chlorinator policy: HTTP ${response.status}`);
  }
  return (await response.json()) as ChlorinatorPolicyInfo;
}

/**
 * Requests a new chlorinator output setpoint for a body via `/pool/chlorinator`.
 * For `POOL`, overrides any configured automatic daily policy for the rest of the calendar day.
 * @param body - Target body (`POOL` or `SPA`).
 * @param outputPercent - Desired integer sanitizer output percentage (`0`–`100`).
 * @throws Error if the HTTP response is not OK or the network request fails.
 */
export function setChlorinatorOutput(body: Body, outputPercent: number): Promise<void> {
  const payload: ChlorinatorOutputRequest = { body, outputPercent };
  return postJson("/pool/chlorinator", payload, "Chlorinator output request");
}

/** Callbacks invoked by {@link PoolConnection} as server data and connection state change. */
export interface PoolConnectionCallbacks {
  /**
   * Called with the server's configured features once per connection attempt (before opening
   * the SSE stream), including after any reconnect. May deliver an identical list to the
   * previous call.
   */
  onFeatures: (features: FeatureConfig[]) => void;

  /**
   * Called once per connection attempt with the server's automatic chlorinator policy configuration.
   */
  onChlorinatorPolicy: (policy: ChlorinatorPolicyInfo) => void;

  /**
   * Called on every `presetsUpdate` SSE event from the server—immediately upon connecting and
   * thereafter whenever any client reprograms a temperature preset.
   */
  onPresets: (presets: PresetMap) => void;

  /**
   * Called on every `poolUpdate` SSE event from the server—immediately upon connecting and
   * thereafter whenever the pool controller reports a status change.
   */
  onStatus: (status: PoolStatus) => void;

  /**
   * Called when a connection attempt fails (or an SSE stream fails to recover promptly), and
   * then every 500 ms during the backoff countdown until `remainingSeconds` reaches 0 and the
   * next reconnect attempt begins.
   */
  onDisconnected: (remainingSeconds: number) => void;
}

/**
 * Manages the `/pool/features` fetch and `/pool/events` SSE stream. Owns all reconnection
 * uniformly: closes failed `EventSource` instances, attempts one immediate silent reconnect
 * if a previously healthy stream drops, and otherwise backs off exponentially (1s up to 60s).
 */
export class PoolConnection {
  /** Currently active SSE stream, or `null` while fetching features or waiting to reconnect. */
  private eventSource: EventSource | null = null;
  /** Backoff delay (ms) to use on the next scheduled reconnect; reset to 1s once a stream opens. */
  private retryDelayMs = INITIAL_RECONNECT_DELAY_MS;
  /** Epoch timestamp (ms) when the active reconnect countdown will trigger `connect()`. */
  private reconnectAt = 0;
  /** Active countdown `setInterval` handle, or `null` when not waiting to reconnect. */
  private reconnectTimer: number | null = null;

  private constructor(private readonly callbacks: PoolConnectionCallbacks) {}

  /**
   * Opens a new pool connection and immediately begins fetching features and streaming updates.
   * @param callbacks - Listeners for feature configuration, live statuses, and disconnect countdowns.
   */
  static open(callbacks: PoolConnectionCallbacks): PoolConnection {
    const connection = new PoolConnection(callbacks);
    void connection.connect();
    return connection;
  }

  /** Cuts short any active reconnect countdown and attempts to reconnect immediately. */
  retryNow(): void {
    if (this.reconnectTimer === null) return;
    this.clearReconnectTimer();
    void this.connect();
  }

  /** Loads configured features and policy and opens the SSE stream, scheduling a backoff retry on failure. */
  private async connect(): Promise<void> {
    try {
      const [features, policy] = await Promise.all([
        fetchFeatures(),
        fetchChlorinatorPolicy().catch((): ChlorinatorPolicyInfo => ({ configured: false })),
      ]);
      this.callbacks.onFeatures(features);
      this.callbacks.onChlorinatorPolicy(policy);
    } catch (err) {
      console.error(err);
      this.scheduleReconnect();
      return;
    }

    this.openEventStream();
  }

  /**
   * Opens `/pool/events`. On any error, closes the `EventSource` so the browser's built-in
   * retry loop does not compete with {@link PoolConnection}; streams that were healthy for at
   * least 1s get one immediate silent reconnect before falling back to backoff.
   */
  private openEventStream(): void {
    let openedAt: number | null = null;
    const eventSource = new EventSource("/pool/events");
    this.eventSource = eventSource;

    eventSource.onopen = () => {
      openedAt = Date.now();
      this.retryDelayMs = INITIAL_RECONNECT_DELAY_MS;
    };

    eventSource.onerror = () => {
      if (this.eventSource !== eventSource) return;
      this.eventSource = null;
      eventSource.close();
      if (openedAt !== null && Date.now() - openedAt >= INITIAL_RECONNECT_DELAY_MS) {
        void this.connect();
      } else {
        this.scheduleReconnect();
      }
    };

    eventSource.addEventListener("poolUpdate", (evt: MessageEvent<string>) => {
      const status = JSON.parse(evt.data) as PoolStatus;
      this.callbacks.onStatus(status);
    });

    eventSource.addEventListener("presetsUpdate", (evt: MessageEvent<string>) => {
      const presets = JSON.parse(evt.data) as PresetMap;
      this.callbacks.onPresets(presets);
    });
  }

  /** Starts a countdown for the current backoff delay, doubling it (capped at 60s) for the next failure. */
  private scheduleReconnect(): void {
    const delayMs = this.retryDelayMs;
    this.retryDelayMs = Math.min(MAX_RECONNECT_DELAY_MS, 2 * delayMs);
    this.reconnectAt = Date.now() + delayMs;

    this.clearReconnectTimer();
    this.tickReconnect();
    this.reconnectTimer = window.setInterval(() => this.tickReconnect(), RECONNECT_TICK_MS);
  }

  /** Updates the disconnect countdown and triggers a reconnect once `reconnectAt` elapses. */
  private tickReconnect(): void {
    const remainingMs = this.reconnectAt - Date.now();
    this.callbacks.onDisconnected(Math.max(0, Math.round(remainingMs / 1000)));
    if (remainingMs <= 0) {
      this.clearReconnectTimer();
      void this.connect();
    }
  }

  /** Stops the active reconnect countdown interval, if any. */
  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearInterval(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
