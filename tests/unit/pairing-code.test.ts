/**
 * Unit tests for v1.6.0 pairing-code authentication.
 *
 * Exercises the maybeRequestPairingCode() guard + emission with a fake socket;
 * no real WhatsApp connection is used.
 */

import { EventEmitter } from "node:events";
import { jest, describe, beforeEach, afterEach, it, expect } from "@jest/globals";

jest.unstable_mockModule("@whiskeysockets/baileys", () => ({
  default: jest.fn(),
  makeWASocket: jest.fn(),
  DisconnectReason: { loggedOut: 401 },
  fetchLatestBaileysVersion: jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue({ version: [2, 2413, 1] }),
  fetchLatestWaWebVersion: jest
    .fn<() => Promise<unknown>>()
    .mockResolvedValue({ version: [2, 2413, 1], isLatest: true }),
  DEFAULT_CONNECTION_CONFIG: { version: [2, 2413, 1] },
  makeCacheableSignalKeyStore: jest.fn(),
  Browsers: { macOS: jest.fn(() => ["macOS", "Desktop", "1.0"]) },
  useMultiFileAuthState: jest.fn(),
  downloadMediaMessage: jest.fn(),
  jidNormalizedUser: jest.fn((jid: string) => jid),
  getAggregateVotesInPollMessage: jest.fn(),
}));

const { MiawClient } = await import("../../src/client/MiawClient.js");
const { default: makeWASocket } = await import("@whiskeysockets/baileys");

const PHONE = "6281234567890";

function makeClient(options: Record<string, unknown>, requestPairingCode: any): any {
  const client: any = new MiawClient({ instanceId: "test-pair", ...options });
  client.socket = { requestPairingCode };
  return client;
}

describe("v1.6.0 pairing-code auth", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("requests a code and emits pairing_code on a fresh session", async () => {
    const requestPairingCode = jest
      .fn<(phone: string) => Promise<string>>()
      .mockResolvedValue("ABCD1234");
    const client = makeClient(
      { usePairingCode: true, phoneNumber: PHONE },
      requestPairingCode
    );

    const code = await new Promise<string>((resolve) => {
      client.on("pairing_code", resolve);
      client.maybeRequestPairingCode(false);
    });

    expect(code).toBe("ABCD1234");
    expect(requestPairingCode).toHaveBeenCalledWith(PHONE);
  });

  it("does nothing when the session is already registered", () => {
    const requestPairingCode = jest.fn();
    const client = makeClient(
      { usePairingCode: true, phoneNumber: PHONE },
      requestPairingCode
    );

    client.maybeRequestPairingCode(true);

    expect(requestPairingCode).not.toHaveBeenCalled();
  });

  it("does nothing when usePairingCode is not set", () => {
    const requestPairingCode = jest.fn();
    const client = makeClient({ phoneNumber: PHONE }, requestPairingCode);

    client.maybeRequestPairingCode(false);

    expect(requestPairingCode).not.toHaveBeenCalled();
  });

  it("does nothing when phoneNumber is missing", () => {
    const requestPairingCode = jest.fn();
    const client = makeClient({ usePairingCode: true }, requestPairingCode);

    client.maybeRequestPairingCode(false);

    expect(requestPairingCode).not.toHaveBeenCalled();
  });
});

/**
 * Issue #24: Baileys' requestPairingCode() writes creds.me before it sends,
 * so asking before the WebSocket is open turns the handshake into a login
 * (401, session wiped). The code must wait for the first `qr` update, which
 * Baileys only emits once the socket is open and the server wants a
 * registration.
 */
describe("pairing-code request timing (#24)", () => {
  let client: any;
  let sockets: Array<{ ev: EventEmitter; requestPairingCode: jest.Mock<any> }>;

  function connectClient(options: Record<string, unknown>): any {
    const c: any = new MiawClient({
      instanceId: "test-pair-timing",
      autoReconnect: false,
      ...options,
    });
    jest.spyOn(c, "quiesceMessagePersistence").mockResolvedValue(undefined);
    for (const loader of [
      "loadLabelsFromFile",
      "loadContactsFromFile",
      "loadLidMappingsFromFile",
      "loadChatsFromFile",
      "loadMessagesFromFile",
    ]) {
      jest.spyOn(c, loader).mockImplementation(() => {});
    }
    jest.spyOn(c, "resolveWAVersion").mockResolvedValue([2, 2413, 1]);
    jest.spyOn(c, "resolveProxyAgents").mockResolvedValue(undefined);
    jest.spyOn(c.authHandler, "initialize").mockResolvedValue({
      state: { creds: { registered: false }, keys: {} },
      saveCreds: async () => {},
    });
    return c;
  }

  const lastSocket = () => sockets[sockets.length - 1];
  const emitQr = (qr: string) =>
    lastSocket().ev.emit("connection.update", { qr });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

  beforeEach(() => {
    jest.clearAllMocks();
    sockets = [];
    (makeWASocket as jest.Mock).mockImplementation(() => {
      const socket = {
        ev: new EventEmitter(),
        sendMessage: jest.fn(),
        end: jest.fn(),
        requestPairingCode: jest
          .fn<(phone: string) => Promise<string>>()
          .mockResolvedValue("ABCD1234"),
      };
      sockets.push(socket);
      return socket;
    });
  });

  afterEach(async () => {
    await client?.dispose();
    client = undefined;
    jest.restoreAllMocks();
  });

  it("(a) does not request a code from connect() before any qr", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });

    await client.connect();

    expect(lastSocket().requestPairingCode).not.toHaveBeenCalled();
  });

  it("(b) requests once on the first qr and emits pairing_code", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });
    const codes: string[] = [];
    client.on("pairing_code", (code: string) => codes.push(code));
    await client.connect();

    emitQr("qr-1");
    await flush();

    expect(lastSocket().requestPairingCode).toHaveBeenCalledTimes(1);
    expect(lastSocket().requestPairingCode).toHaveBeenCalledWith(PHONE);
    expect(codes).toEqual(["ABCD1234"]);
  });

  it("(c) ignores later qr refreshes in the same attempt", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });
    await client.connect();

    emitQr("qr-1");
    emitQr("qr-2");
    emitQr("qr-3");
    await flush();

    expect(lastSocket().requestPairingCode).toHaveBeenCalledTimes(1);
  });

  it("(d) a new connect() attempt may request again", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });
    await client.connect();
    emitQr("qr-1");
    await flush();

    await client.connect();
    emitQr("qr-2");
    await flush();

    expect(sockets).toHaveLength(2);
    expect(sockets[0].requestPairingCode).toHaveBeenCalledTimes(1);
    expect(sockets[1].requestPairingCode).toHaveBeenCalledTimes(1);
  });

  it("(g) a qr from a superseded socket does not request on the new one", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });
    await client.connect();
    sockets[0].ev.emit("connection.update", { qr: "old-1" });
    await flush();

    // e.g. a dashboard poll calling connect() while waiting for the code
    await client.connect();
    sockets[0].ev.emit("connection.update", { qr: "old-2" });
    await flush();

    expect(sockets).toHaveLength(2);
    expect(sockets[1].requestPairingCode).not.toHaveBeenCalled();
  });

  it("(e) without usePairingCode, qr is still emitted and no code is requested", async () => {
    client = connectClient({ phoneNumber: PHONE });
    const qrs: string[] = [];
    client.on("qr", (qr: string) => qrs.push(qr));
    await client.connect();

    emitQr("qr-1");
    await flush();

    expect(qrs).toEqual(["qr-1"]);
    expect(lastSocket().requestPairingCode).not.toHaveBeenCalled();
    expect(client.connectionState).toBe("qr_required");
  });

  it("(f) pairing-code mode moves to qr_required without emitting qr", async () => {
    client = connectClient({ usePairingCode: true, phoneNumber: PHONE });
    const qrs: string[] = [];
    client.on("qr", (qr: string) => qrs.push(qr));
    await client.connect();
    expect(client.connectionState).toBe("connecting");

    emitQr("qr-1");
    await flush();

    expect(client.connectionState).toBe("qr_required");
    expect(qrs).toEqual([]);
  });
});
