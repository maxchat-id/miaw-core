/**
 * Timeout constants for miaw-core
 * All values in milliseconds
 */

export const TIMEOUTS = {
  /** Stuck connection state timeout (30 seconds) */
  STUCK_STATE: 30_000,

  /** Default reconnection delay (3 seconds) */
  RECONNECT_DELAY: 3_000,

  /** Maximum reconnection backoff delay cap (60 seconds) */
  RECONNECT_MAX_DELAY: 60_000,

  /** Max time to wait for a WA version fetch before falling back (8 seconds) */
  VERSION_FETCH_TIMEOUT: 8_000,

  /** Socket initialization wait (500 milliseconds) */
  SOCKET_INIT_WAIT: 500,

  /** Reconnect wait state timeout (5 seconds) */
  RECONNECT_WAIT_STATE: 5_000,

  /** Default waitForState timeout (10 seconds) */
  WAIT_FOR_STATE: 10_000,

  /** QR code grace period before timeout (30 seconds) */
  QR_GRACE_PERIOD: 30_000,

  /** QR code scan timeout (60 seconds) */
  QR_SCAN_TIMEOUT: 60_000,

  /** Connection establishment timeout (120 seconds) */
  CONNECTION_TIMEOUT: 120_000,

  /** How long a timed out history request still claims a late answer (5 minutes) */
  HISTORY_LATE_ANSWER: 300_000,

  /** Client cache grace period (60 seconds) */
  CACHE_GRACE_PERIOD: 60_000,

  /** Poll interval for connection state checks (1 second) */
  POLL_INTERVAL: 1_000,

  /** Logout message delay (100 milliseconds) */
  LOGOUT_MESSAGE_DELAY: 100,

  /** Final message pause (50 milliseconds) */
  FINAL_MESSAGE_PAUSE: 50,

  /** Quiet time after the last message-store change before a checkpoint (1 second) */
  MESSAGE_STORE_CHECKPOINT: 1_000,

  /**
   * A message store that keeps changing is checkpointed once per interval:
   * the shortest time between two checkpoints and the longest a change waits
   * for one (10 seconds)
   */
  MESSAGE_STORE_CHECKPOINT_INTERVAL: 10_000,

  /** How long older messages loaded on request stay in a chat that is over its limit (2 minutes) */
  LOADED_HISTORY_HOLD: 120_000,

  /** How often the sqlite message store drops what is past its retention (1 hour) */
  MESSAGE_RETENTION_INTERVAL: 3_600_000,

  /** Longest a message upsert waits for the previous one to keep arrival order (5 seconds) */
  MESSAGE_UPSERT_ORDER_WAIT: 5_000,
} as const;

/**
 * Count thresholds
 */
export const THRESHOLDS = {
  /** Stuck state count threshold (30 polling intervals) */
  STUCK_STATE_COUNT: 30,

  /**
   * Max reconnect attempts before surfacing an error when the session has never
   * registered (fresh QR/pairing login). Prevents an unbounded registration
   * storm when WhatsApp rejects the handshake (e.g. statusCode 428) before a QR.
   */
  PRELOGIN_MAX_RECONNECT_ATTEMPTS: 5,
} as const;
