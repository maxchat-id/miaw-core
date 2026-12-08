/**
 * Unit tests for connect() while a QR is on screen (issue #26).
 *
 * A second connect() in `qr_required` used to build a new socket over the old
 * one without closing it: two WebSockets for one session, and the old socket's
 * handlers kept emitting into the client. connect() now keeps the current QR.
 */

import { jest, describe, beforeEach, it, expect } from "@jest/globals";
import { EventEmitter } from "node:events";

const makeWASocket = jest.fn();

jest.unstable_mockModule("@whiskeysockets/baileys", () => ({
  default: makeWASocket,
  makeWASocket,
  DisconnectReason: { loggedOut: 401 },
  fetchLatestBaileysVersion: jest.fn(),
  fetchLatestWaWebVersion: jest.fn(),
  DEFAULT_CONNECTION_CONFIG: { version: [2, 2413, 1] },
  makeCacheableSignalKeyStore: jest.fn(),
  Browsers: { macOS: jest.fn(() => ["macOS", "Chrome", "1.0"]) },
  useMultiFileAuthState: jest.fn(),
  downloadMediaMessage: jest.fn(),
  jidNormalizedUser: jest.fn((jid: string) => jid),
  getAggregateVotesInPollMessage: jest.fn(),
}));

const { MiawClient } = await import("../../src/client/MiawClient.js");

function fakeSocket(): any {
  return {
    ev: new EventEmitter(),
    end: jest.fn(),
    sendMessage: jest.fn(),
  };
}

/** A client whose connect() runs for real up to makeWASocket, with no disk or network work. */
function makeClient(): any {
  const client: any = new MiawClient({ instanceId: "test-qr-required-connect" });
  for (const load of [
    "loadLabelsFromFile",
    "loadContactsFromFile",
    "loadLidMappingsFromFile",
    "loadChatsFromFile",
    "loadMessagesFromFile",
  ]) {
    jest.spyOn(client, load).mockImplementation(() => {});
  }
  jest.spyOn(client.authHandler, "initialize").mockResolvedValue({
    state: { creds: { registered: false }, keys: {} },
    saveCreds: jest.fn(),
  } as never);
  jest.spyOn(client, "resolveWAVersion").mockResolvedValue([2, 2413, 1] as never);
  jest.spyOn(client, "resolveProxyAgents").mockResolvedValue(undefined as never);
  return client;
}

describe("connect() while a QR is on screen (#26)", () => {
  beforeEach(() => {
    makeWASocket.mockReset();
    makeWASocket.mockImplementation(() => fakeSocket());
  });

  it("builds a socket from disconnected (harness control)", async () => {
    const client = makeClient();

    await client.connect();

    expect(makeWASocket).toHaveBeenCalledTimes(1);
    expect(client.socket).toBe(makeWASocket.mock.results[0].value);
  });

  it("keeps the current socket and QR instead of opening a second socket", async () => {
    const client = makeClient();
    const qrs: string[] = [];
    client.on("qr", (qr: string) => qrs.push(qr));

    await client.connect();
    const socket = client.socket;
    socket.ev.emit("connection.update", { qr: "QR-1" });
    expect(client.getConnectionState()).toBe("qr_required");

    await client.connect();

    expect(makeWASocket).toHaveBeenCalledTimes(1);
    expect(client.socket).toBe(socket);
    expect(socket.end).not.toHaveBeenCalled();
    expect(client.getConnectionState()).toBe("qr_required");

    // The kept socket still drives the client: its next QR is emitted once.
    socket.ev.emit("connection.update", { qr: "QR-2" });
    expect(qrs).toEqual(["QR-1", "QR-2"]);
  });
});
