/**
 * Unit tests for how the constructor resolves the reconnect and timing options
 * (issue #21): `maxReconnectAttempts: 0` used to become `Infinity` through `||`.
 * No real WhatsApp connection is used.
 */

import { EventEmitter } from "events";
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

function makeClient(options: Record<string, unknown> = {}): any {
  const client: any = new MiawClient({
    instanceId: "test-reconnect-options",
    sessionPath: "./sessions-test",
    ...options,
  });
  client.connect = jest.fn();
  return client;
}

describe("maxReconnectAttempts resolution", () => {
  it("keeps 0 as 0", () => {
    expect(makeClient({ maxReconnectAttempts: 0 }).options.maxReconnectAttempts).toBe(0);
  });

  it("keeps a whole number", () => {
    expect(makeClient({ maxReconnectAttempts: 5 }).options.maxReconnectAttempts).toBe(5);
  });

  it.each([undefined, NaN, -1, 1.5, Infinity])("falls back to Infinity for %p", (value) => {
    expect(makeClient({ maxReconnectAttempts: value }).options.maxReconnectAttempts).toBe(
      Infinity
    );
  });
});

describe("timing option resolution", () => {
  const timing: Array<[string, number]> = [
    ["reconnectDelay", TIMEOUTS.RECONNECT_DELAY],
    ["stuckStateTimeout", TIMEOUTS.STUCK_STATE],
    ["qrGracePeriod", TIMEOUTS.QR_GRACE_PERIOD],
    ["qrScanTimeout", TIMEOUTS.QR_SCAN_TIMEOUT],
    ["connectionTimeout", TIMEOUTS.CONNECTION_TIMEOUT],
  ];

  it.each(timing)("%s keeps a positive value", (name) => {
    expect(makeClient({ [name]: 1234 }).options[name]).toBe(1234);
  });

  it.each(
    timing.flatMap(([name, fallback]) =>
      [undefined, 0, -1, NaN].map((value): [string, number | undefined, number] => [name, value, fallback])
    )
  )("%s falls back to the default for %p", (name, value, fallback) => {
    expect(makeClient({ [name]: value }).options[name]).toBe(fallback);
  });
});

describe("disconnect with maxReconnectAttempts: 0", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  function closeWith(client: any, statusCode: number, registered = true): void {
    client.authState = { creds: { registered } };
    client.socket = { ev: new EventEmitter() };
    client.registerSocketEvents(jest.fn());
    client.socket.ev.emit("connection.update", {
      connection: "close",
      lastDisconnect: { error: { output: { statusCode } } },
    });
  }

  it("schedules no reconnect, reports disconnected, and emits no error", () => {
    const client = makeClient({ maxReconnectAttempts: 0 });
    const errorSpy = jest.fn();
    client.on("error", errorSpy);

    closeWith(client, 428);

    expect(client.reconnectTimer).toBeNull();
    expect(client.reconnectAttempts).toBe(0);
    expect(client.getConnectionState()).toBe("disconnected");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("skips the post-pairing restart too, as autoReconnect: false does", () => {
    const client = makeClient({ maxReconnectAttempts: 0 });
    const errorSpy = jest.fn();
    client.on("error", errorSpy);

    // A fresh pairing: not registered yet, and WhatsApp asks for a restart.
    closeWith(client, 515, false);

    expect(client.reconnectTimer).toBeNull();
    expect(client.getConnectionState()).toBe("disconnected");
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("still reconnects when the option is left out", () => {
    const client = makeClient();

    closeWith(client, 428);

    expect(client.reconnectTimer).not.toBeNull();
    expect(client.getConnectionState()).toBe("reconnecting");
  });
});

describe("connect() failure with maxReconnectAttempts: 0", () => {
  it("emits only the real error and schedules no reconnect", async () => {
    const client: any = new MiawClient({
      instanceId: "test-reconnect-options",
      sessionPath: "./sessions-test",
      maxReconnectAttempts: 0,
    });
    const failure = new Error("boom");
    client.quiesceMessagePersistence = jest.fn(async () => {
      throw failure;
    });
    const errorSpy = jest.fn();
    client.on("error", errorSpy);

    await client.connect();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(failure);
    expect(client.reconnectTimer).toBeNull();
  });
});
