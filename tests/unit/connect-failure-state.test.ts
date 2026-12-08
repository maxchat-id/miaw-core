/**
 * Unit tests for the connection state after a failed connect() and around
 * scheduled reconnects (issue #19).
 *
 * A connect() that failed before the socket existed (e.g. the auth step)
 * left the state at `connecting`. The reconnect it scheduled 3 s later then
 * hit connect()'s "already connecting" guard and returned without
 * rescheduling, and the watchdog later reset the state to `disconnected`
 * without reconnecting: one transient auth failure stopped auto-reconnect.
 *
 * `reconnecting` must mean a reconnect is really scheduled, and nothing may
 * report `disconnected` while one is: miaw-api's connectIfIdle() treats
 * `disconnected` as idle and would cut in.
 */

import { jest, describe, beforeEach, afterEach, it, expect } from "@jest/globals";

jest.unstable_mockModule("@whiskeysockets/baileys", () => ({
  default: jest.fn(),
  makeWASocket: jest.fn(),
  DisconnectReason: {
    loggedOut: 401,
    connectionClosed: 428,
    connectionReplaced: 440,
    restartRequired: 515,
    401: "loggedOut",
    428: "connectionClosed",
    440: "connectionReplaced",
    515: "restartRequired",
  },
  fetchLatestBaileysVersion: jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue({ version: [2, 3000, 1] }),
  fetchLatestWaWebVersion: jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue({ version: [2, 3000, 1], isLatest: true }),
  DEFAULT_CONNECTION_CONFIG: { version: [2, 3000, 1] },
  makeCacheableSignalKeyStore: jest.fn(),
  Browsers: { macOS: jest.fn(() => ["macOS", "Desktop", "1.0"]) },
  useMultiFileAuthState: jest.fn(),
  downloadMediaMessage: jest.fn(),
  jidNormalizedUser: jest.fn((jid: string) => jid),
  getAggregateVotesInPollMessage: jest.fn(),
}));

const { MiawClient } = await import("../../src/client/MiawClient.js");
const { TIMEOUTS } = await import("../../src/constants/timeouts.js");

/** A client whose connect() fails at the auth step, with no disk work. */
function makeClient(options: Record<string, unknown> = {}): {
  client: any;
  initialize: jest.Mock;
  errors: Error[];
} {
  const client: any = new MiawClient({
    instanceId: "test-connect-failure",
    sessionPath: "./sessions-test",
    ...options,
  });
  for (const name of [
    "loadLabelsFromFile",
    "loadContactsFromFile",
    "loadLidMappingsFromFile",
    "loadChatsFromFile",
    "loadMessagesFromFile",
  ]) {
    jest.spyOn(client, name).mockImplementation(() => {});
  }
  const initialize = jest
    .fn<() => Promise<unknown>>()
    .mockRejectedValue(new Error("auth state unreadable"));
  client.authHandler.initialize = initialize;
  const errors: Error[] = [];
  client.on("error", (error: Error) => errors.push(error));
  return { client, initialize: initialize as unknown as jest.Mock, errors };
}

/** Feed a socket close through the real connection.update handler. */
function closeWith(client: any, statusCode: number): Promise<void> {
  const handlers: Record<string, (arg: any) => any> = {};
  client.socket = {
    ev: {
      on: (event: string, handler: (arg: any) => any) => {
        handlers[event] = handler;
      },
    },
  };
  client.registerSocketEvents(async () => {});
  return handlers["connection.update"]({
    connection: "close",
    lastDisconnect: { error: { output: { statusCode } } },
  });
}

describe("connection state after a failed connect()", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("reports reconnecting and really retries when autoReconnect is on", async () => {
    const { client, initialize, errors } = makeClient();

    await client.connect();
    expect(client.connectionState).toBe("reconnecting");
    expect(errors).toHaveLength(1);

    // The scheduled retry reaches the auth step again instead of being
    // swallowed by the "already connecting" guard.
    await jest.advanceTimersByTimeAsync(TIMEOUTS.RECONNECT_DELAY);
    expect(initialize).toHaveBeenCalledTimes(2);
    expect(client.connectionState).toBe("reconnecting");
  });

  it("reports disconnected when autoReconnect is off, and a manual connect() runs at once", async () => {
    const { client, initialize } = makeClient({ autoReconnect: false });

    await client.connect();
    expect(client.connectionState).toBe("disconnected");

    await client.connect();
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("reports disconnected once the attempt cap refuses another reconnect", async () => {
    const { client, initialize } = makeClient({ maxReconnectAttempts: 1 });

    await client.connect();
    expect(client.connectionState).toBe("reconnecting");

    await jest.advanceTimersByTimeAsync(TIMEOUTS.RECONNECT_DELAY);
    expect(initialize).toHaveBeenCalledTimes(2);
    expect(client.connectionState).toBe("disconnected");

    // Nothing else is scheduled.
    await jest.advanceTimersByTimeAsync(TIMEOUTS.RECONNECT_MAX_DELAY * 2);
    expect(initialize).toHaveBeenCalledTimes(2);
  });

  it("keeps the disconnect path's state in step with the attempt cap", async () => {
    const { client } = makeClient({ maxReconnectAttempts: 2 });
    client.authState = { creds: { registered: true } };
    client.reconnectAttempts = 2;

    await closeWith(client, 428);

    expect(client.connectionState).toBe("disconnected");
    expect(client.reconnectTimer).toBeFalsy();
  });

  it("emits no reconnecting state for a close the attempt cap will not retry", async () => {
    const { client } = makeClient({ maxReconnectAttempts: 2 });
    client.authState = { creds: { registered: true } };
    client.reconnectAttempts = 2;
    const states: string[] = [];
    client.on("connection", (state: string) => states.push(state));

    await closeWith(client, 428);

    expect(states).toEqual(["disconnected"]);
  });

  it("stays reconnecting when a manual connect() fails while the last attempt is pending", async () => {
    const { client, initialize } = makeClient({ maxReconnectAttempts: 1 });

    await client.connect();
    expect(client.connectionState).toBe("reconnecting");

    // The cap is used up by the pending attempt; it must still count as scheduled.
    await client.connect();
    expect(client.connectionState).toBe("reconnecting");

    await jest.advanceTimersByTimeAsync(TIMEOUTS.RECONNECT_DELAY);
    expect(initialize).toHaveBeenCalledTimes(3);
    expect(client.connectionState).toBe("disconnected");
  });
});

describe("watchdog and scheduled reconnects", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("does not reset reconnecting while a backoff longer than the watchdog is pending", async () => {
    const { client } = makeClient();
    client.authState = { creds: { registered: true } };
    // The 5th attempt waits reconnectDelay * 2^4 = 48 s, past the 30 s watchdog.
    client.reconnectAttempts = 4;
    const connect = jest.spyOn(client, "connect").mockResolvedValue(undefined);

    await closeWith(client, 428);
    expect(client.connectionState).toBe("reconnecting");

    await jest.advanceTimersByTimeAsync(TIMEOUTS.STUCK_STATE + 1000);
    expect(client.connectionState).toBe("reconnecting");
    expect(connect).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(48_000 - TIMEOUTS.STUCK_STATE);
    expect(connect).toHaveBeenCalledTimes(1);
    // The timer that ran is no longer owned.
    expect(client.reconnectTimer).toBeNull();
  });

  it("still resets a stuck connecting state", async () => {
    const { client } = makeClient();

    client.updateConnectionState("connecting");
    await jest.advanceTimersByTimeAsync(TIMEOUTS.STUCK_STATE);

    expect(client.connectionState).toBe("disconnected");
  });

  it("keeps one pending timer when a reconnect is scheduled twice", async () => {
    const { client } = makeClient();
    client.authState = { creds: { registered: true } };
    const connect = jest.spyOn(client, "connect").mockResolvedValue(undefined);

    client.scheduleReconnect();
    client.scheduleReconnect();
    await jest.advanceTimersByTimeAsync(TIMEOUTS.RECONNECT_MAX_DELAY);

    expect(connect).toHaveBeenCalledTimes(1);
  });
});
