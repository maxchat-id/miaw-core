/**
 * MiawClient on either message store: the `messageStore` option, opening the
 * sqlite store on connect, paging getChatMessages(), getStoredMessage(), and
 * what clearing the session does to the store.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jest, describe, beforeEach, afterEach, it, expect } from "@jest/globals";

jest.unstable_mockModule("@whiskeysockets/baileys", () => ({
  default: jest.fn(),
  makeWASocket: jest.fn(),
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
const { MessageStoreUnavailableError } = await import("../../src/utils/message-store.js");

const INSTANCE_ID = "store-client";
const CHAT_A = "6281111111111@s.whatsapp.net";
const CHAT_B = "6282222222222@s.whatsapp.net";

function message(id: string, overrides: Record<string, unknown> = {}): any {
  return {
    id,
    from: CHAT_A,
    text: `text ${id}`,
    timestamp: 1000,
    isGroup: false,
    fromMe: false,
    type: "text",
    raw: { key: { id, remoteJid: CHAT_A }, message: { conversation: `text ${id}` } },
    ...overrides,
  };
}

let sessionPath: string;
let clients: any[];

function makeClient(kind: "memory" | "sqlite", options: Record<string, unknown> = {}): any {
  const client: any = new MiawClient({
    instanceId: INSTANCE_ID,
    sessionPath,
    messageStore: kind,
    autoReconnect: false,
    // The test messages are from 1970: only the retention tests prune them.
    messageRetentionDays: 0,
    ...options,
  });
  jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});
  clients.push(client);
  return client;
}

/**
 * Run connect() up to the auth step, which fails: everything connect loads
 * from disk (the sqlite store included) is loaded by then.
 */
async function start(client: any): Promise<unknown[]> {
  const errors: unknown[] = [];
  client.on("error", (error: unknown) => errors.push(error));
  jest
    .spyOn(client.authHandler, "initialize")
    .mockRejectedValue(new Error("no auth in unit tests"));
  await client.connect();
  return errors;
}

beforeEach(() => {
  sessionPath = mkdtempSync(join(tmpdir(), "miaw-store-client-"));
  clients = [];
});

afterEach(() => {
  for (const client of clients) {
    clearInterval(client.messageRetentionTimer);
    client.messageStore.close();
  }
  rmSync(sessionPath, { recursive: true, force: true });
  jest.restoreAllMocks();
});

describe("messageStore option", () => {
  it("defaults to memory", () => {
    const client: any = new MiawClient({ instanceId: INSTANCE_ID, sessionPath });
    expect(client.options.messageStore).toBe("memory");
    expect(client.messageStore.constructor.name).toBe("MemoryMessageStore");
  });

  it("refuses sqlite on a Node version without node:sqlite", () => {
    const real = Object.getOwnPropertyDescriptor(process.versions, "node")!;
    Object.defineProperty(process.versions, "node", { ...real, value: "22.12.0" });
    try {
      expect(() => makeClient("sqlite")).toThrow(MessageStoreUnavailableError);
    } finally {
      Object.defineProperty(process.versions, "node", real);
    }
  });

  it("opens the sqlite store on connect, filled from the database", async () => {
    const first = makeClient("sqlite");
    await start(first);
    first.storeMessage(message("m1"));
    first.storeMessage(message("m2", { timestamp: 2000 }));
    first.messageStore.close();

    const second = makeClient("sqlite");
    await start(second);

    expect(existsSync(join(sessionPath, INSTANCE_ID, "messages.db"))).toBe(true);
    const result = await second.getChatMessages(CHAT_A);
    expect(result.messages.map((m: any) => m.id)).toEqual(["m1", "m2"]);
    expect(second.saveMessagesToFile).not.toHaveBeenCalled();
    expect(existsSync(join(sessionPath, INSTANCE_ID, "messages.json"))).toBe(false);
  });

  it("stays disconnected without retrying when the database cannot be opened", async () => {
    mkdirSync(join(sessionPath, INSTANCE_ID), { recursive: true });
    writeFileSync(join(sessionPath, INSTANCE_ID, "messages.db"), "not a database".repeat(100));
    const client = makeClient("sqlite", { autoReconnect: true });
    const reconnect = jest.spyOn(client, "scheduleReconnect").mockImplementation(() => {});

    const errors = await start(client);

    expect(errors).toEqual([expect.any(MessageStoreUnavailableError)]);
    expect((errors[0] as any).code).toBe("MESSAGE_STORE_UNAVAILABLE");
    expect(client.getConnectionState()).toBe("disconnected");
    expect(reconnect).not.toHaveBeenCalled();
    expect(client.authHandler.initialize).not.toHaveBeenCalled();
  });

  it("imports messages.json, without thumbnails, before the auth step that leads to the socket", async () => {
    mkdirSync(join(sessionPath, INSTANCE_ID), { recursive: true });
    const image = message("m2", {
      timestamp: 2000,
      raw: { key: { id: "m2" }, message: { imageMessage: { jpegThumbnail: { type: "Buffer", data: [1, 2] } } } },
    });
    writeFileSync(
      join(sessionPath, INSTANCE_ID, "messages.json"),
      JSON.stringify({ [CHAT_A]: [message("m1"), image] })
    );
    const client = makeClient("sqlite");
    let storedAtAuth: unknown;
    client.on("error", () => {});
    jest.spyOn(client.authHandler, "initialize").mockImplementation(async () => {
      storedAtAuth = client.messageStore.stats();
      throw new Error("no auth in unit tests");
    });

    await client.connect();

    expect(storedAtAuth).toEqual({ chats: 1, messages: 2 });
    expect(client.getStoredMessage("m2", CHAT_A).raw.message.imageMessage).toEqual({});
  });

  it("connects when messages.json is corrupt, and reports it once", async () => {
    mkdirSync(join(sessionPath, INSTANCE_ID), { recursive: true });
    writeFileSync(join(sessionPath, INSTANCE_ID, "messages.json"), `{"${CHAT_A}": [{"id": `);
    const client = makeClient("sqlite");
    const error = jest.spyOn(client.logger, "error");
    const warn = jest.spyOn(client.logger, "warn");

    await start(client);
    await client.connect();

    expect(client.authHandler.initialize).toHaveBeenCalledTimes(2);
    const reports = error.mock.calls.filter(([text]) => String(text).includes("messages.json"));
    expect(reports).toEqual([
      [expect.stringContaining("messages.json of store-client is corrupt"), expect.any(Error)],
    ]);
    expect(warn).not.toHaveBeenCalledWith(
      expect.stringContaining("Failed to migrate"),
      expect.anything()
    );
  });

  it("writes a history sync batch in one transaction", async () => {
    const client = makeClient("sqlite");
    await start(client);
    const transaction = jest.spyOn(client.messageStore, "transaction");
    const handlers: Record<string, (arg: any) => any> = {};
    client.socket = { ev: { on: (event: string, handler: any) => (handlers[event] = handler) } };
    client.registerSocketEvents(async () => {});

    handlers["messaging-history.set"]({
      contacts: [],
      chats: [],
      messages: [1, 2, 3].map((n) => ({
        key: { id: `h${n}`, remoteJid: CHAT_A, fromMe: false },
        message: { conversation: `history ${n}` },
        messageTimestamp: 1000 + n,
      })),
      isLatest: true,
    });

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(client.getMessageCounts().get(CHAT_A)).toBe(3);
  });
});

describe.each(["memory", "sqlite"] as const)("on the %s store", (kind) => {
  let client: any;

  beforeEach(async () => {
    client = makeClient(kind);
    await start(client);
  });

  describe("getChatMessages with options", () => {
    beforeEach(() => {
      for (let n = 0; n < 60; n++) {
        client.storeMessage(message(`m${n}`, { timestamp: 1000 + Math.floor(n / 3) }));
      }
    });

    it("pages newest first with a cursor, 50 by default", async () => {
      const first = await client.getChatMessages(CHAT_A, {});
      expect(first.messages).toHaveLength(50);
      expect(first.messages[0].id).toBe("m10");
      expect(first.messages[49].id).toBe("m59");

      const rest = await client.getChatMessages(CHAT_A, { before: first.nextCursor });
      expect(rest.messages.map((m: any) => m.id)).toEqual(
        Array.from({ length: 10 }, (_, n) => `m${n}`)
      );
      expect(rest.nextCursor).toBeUndefined();
    });

    it("clamps the limit to 1..500", async () => {
      expect((await client.getChatMessages(CHAT_A, { limit: 0 })).messages).toHaveLength(1);
      expect((await client.getChatMessages(CHAT_A, { limit: 2.7 })).messages).toHaveLength(2);
      expect((await client.getChatMessages(CHAT_A, { limit: 10_000 })).messages).toHaveLength(60);
      const page = jest.spyOn(client.messageStore, "page");
      await client.getChatMessages(CHAT_A, { limit: 10_000 });
      expect(page).toHaveBeenCalledWith(CHAT_A, { limit: 500, before: undefined });
    });

    it("fails on a cursor it did not make", async () => {
      jest.spyOn(client.logger, "error").mockImplementation(() => {});
      const result = await client.getChatMessages(CHAT_A, { before: "garbage" });
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/cursor/);
    });

    it("returns copies", async () => {
      const result = await client.getChatMessages(CHAT_A, { limit: 1 });
      result.messages[0].text = "changed";
      expect(client.getStoredMessage("m59", CHAT_A).text).toBe("text m59");
    });
  });

  describe("getStoredMessage", () => {
    it("finds a message by id, in a given chat or any", () => {
      client.storeMessage(message("m1"));
      client.storeMessage(message("m1", { from: CHAT_B, text: "in B" }));

      expect(client.getStoredMessage("m1", CHAT_B).text).toBe("in B");
      expect(client.getStoredMessage("m1", "6282222222222").text).toBe("in B");
      expect(client.getStoredMessage("m1")?.id).toBe("m1");
      expect(client.getStoredMessage("m1", "6283333333333@s.whatsapp.net")).toBeUndefined();
      expect(client.getStoredMessage("missing")).toBeUndefined();
      expect(client.getStoredMessage("")).toBeUndefined();
    });

    it("finds a message stored under the chat's @lid", () => {
      const lid = "123456789@lid";
      client.lidToJidMap.set(lid, CHAT_A);
      client.storeMessage(message("m1", { from: lid }));

      expect(client.getStoredMessage("m1", CHAT_A)?.from).toBe(lid);
    });

    it("returns a copy", () => {
      client.storeMessage(message("m1"));
      client.getStoredMessage("m1", CHAT_A).text = "changed";
      expect(client.getStoredMessage("m1", CHAT_A).text).toBe("text m1");
    });
  });

  it("forgets every message when the session is cleared, then stores again", async () => {
    client.storeMessage(message("m1"));
    const before = client.messageStore;

    client.clearSession();

    expect(client.messageStore).not.toBe(before);
    expect(client.getStoredMessage("m1")).toBeUndefined();
    expect(existsSync(join(sessionPath, INSTANCE_ID, "messages.db"))).toBe(false);

    // The failed auth step of the first start leaves the state at connecting.
    client.connectionState = "disconnected";
    await start(client);
    expect(client.storeMessage(message("m2"))).toBe("inserted");
    expect(client.getStoredMessage("m2")?.id).toBe("m2");
    expect(client.getStoredMessage("m1")).toBeUndefined();
  });
});

describe("sqlite store lifecycle", () => {
  let client: any;

  beforeEach(async () => {
    client = makeClient("sqlite");
    await start(client);
    client.connectionState = "disconnected";
    client.storeMessage(message("m1"));
  });

  it("keeps the database open across disconnect", async () => {
    await client.disconnect();

    expect(client.getStoredMessage("m1")?.id).toBe("m1");
    expect(client.storeMessage(message("m2"))).toBe("inserted");
  });

  it("closes the database on dispose, keeping what it stored", async () => {
    const store = client.messageStore;

    await client.dispose();

    expect(store.get(CHAT_A, "m1")).toBeUndefined();
    const next = makeClient("sqlite");
    await start(next);
    expect(next.getStoredMessage("m1")?.id).toBe("m1");
  });

  it("does not store a poll vote that arrives after the session is cleared", async () => {
    client.storeMessage(
      message("poll", {
        raw: { key: { id: "poll", remoteJid: CHAT_A }, message: { pollCreationMessage: {} } },
      })
    );
    const votes: unknown[] = [];
    client.on("poll_vote", (vote: unknown) => votes.push(vote));

    client.clearSession();
    await client.handlePollVote({ id: "poll", remoteJid: CHAT_A }, [{ vote: 1 }]);
    await start(client);

    expect(votes).toEqual([]);
    expect(client.getStoredMessage("poll")).toBeUndefined();
  });
});

describe("message retention", () => {
  const DAY = 86_400;
  const now = () => Math.floor(Date.now() / 1000);

  it("defaults to 90 days, and to 90 for a value that is not a whole number of days", () => {
    for (const value of [undefined, -1, 1.5, Number.NaN]) {
      const client: any = new MiawClient({ instanceId: INSTANCE_ID, sessionPath, messageRetentionDays: value });
      expect(client.getRuntimeOptions().messageRetentionDays).toBe(90);
    }
  });

  it("prunes the sqlite store once it is opened, then every hour without holding the process", async () => {
    const first = makeClient("sqlite");
    await start(first);
    first.storeMessage(message("old", { timestamp: now() - 31 * DAY }));
    first.storeMessage(message("new", { timestamp: now() - 29 * DAY }));
    first.messageStore.close();

    const second = makeClient("sqlite", { messageRetentionDays: 30 });
    await start(second);
    await second.messageRetentionRun;

    expect(second.getStoredMessage("old")).toBeUndefined();
    expect(second.getStoredMessage("new")?.id).toBe("new");
    expect(second.getMessageCounts()).toEqual(new Map([[CHAT_A, 1]]));
    expect(second.messageRetentionTimer.hasRef()).toBe(false);
  });

  it("prunes at once with a new retention, and not at all with 0", async () => {
    const client = makeClient("sqlite");
    await start(client);
    client.storeMessage(message("old", { timestamp: now() - 10 * DAY }));
    client.storeMessage(message("new", { timestamp: now() - DAY }));

    await client.setMessageRetentionDays(0);
    expect(client.getMessageCounts().get(CHAT_A)).toBe(2);

    await client.setMessageRetentionDays(5);
    expect(client.getRuntimeOptions().messageRetentionDays).toBe(5);
    expect(client.getStoredMessage("old")).toBeUndefined();
    expect((await client.getChatMessages(CHAT_A, { limit: 10 })).messages.map((m: any) => m.id)).toEqual(["new"]);
    expect(client.getMessageCounts().get(CHAT_A)).toBe(1);
  });

  it("is set through setRuntimeOptions too", async () => {
    const client = makeClient("sqlite");
    await start(client);
    client.storeMessage(message("old", { timestamp: now() - 10 * DAY }));

    expect(client.setRuntimeOptions({ messageRetentionDays: 5 }).messageRetentionDays).toBe(5);
    await client.messageRetentionRun;
    expect(client.getStoredMessage("old")).toBeUndefined();
  });

  it("refuses a retention that is not a whole number of days", () => {
    const client = makeClient("sqlite");
    for (const value of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() => client.setMessageRetentionDays(value)).toThrow(RangeError);
      expect(() => client.setRuntimeOptions({ messageRetentionDays: value })).toThrow(RangeError);
    }
    expect(client.getRuntimeOptions().messageRetentionDays).toBe(0);
  });

  it("leaves the memory store to its count limits", async () => {
    const client = makeClient("memory");
    await start(client);
    client.storeMessage(message("old", { timestamp: now() - 10 * DAY }));

    await client.setMessageRetentionDays(5);

    expect(client.getStoredMessage("old")?.id).toBe("old");
    expect(client.messageRetentionTimer).toBeNull();
  });

  it("stops the hourly prune on dispose", async () => {
    const client = makeClient("sqlite");
    await start(client);

    await client.dispose();

    expect(client.messageRetentionTimer).toBeNull();
  });
});
