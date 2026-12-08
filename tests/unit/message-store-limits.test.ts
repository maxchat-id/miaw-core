/**
 * Unit tests for the message-store limits: how many messages a chat and an
 * instance keep, what is exempt (polls, the newest message of a chat, older
 * messages just loaded on request), what is stored of a media message, and
 * loading a store file that is over the limits.
 *
 * A fake socket is injected; no real WhatsApp connection.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  Browsers: { macOS: jest.fn(() => ["macOS", "Chrome", "1.0"]) },
  useMultiFileAuthState: jest.fn(),
  downloadMediaMessage: jest.fn(),
  jidNormalizedUser: jest.fn((jid: string) => jid),
  getAggregateVotesInPollMessage: jest.fn(() => []),
}));

const { MiawClient } = await import("../../src/client/MiawClient.js");
const {
  dropOldestMessages,
  isPollCreation,
  newestMessages,
  readMessageStoreFile,
  withoutThumbnails,
} = await import("../../src/utils/message-store.js");

const GROUP_A = "120363000000000001@g.us";
const GROUP_B = "120363000000000002@g.us";
const CHAT_A = "6281111111111@s.whatsapp.net";

function textMsg(id: string, remoteJid: string, ts: number, fromMe = false): any {
  return {
    key: { id, remoteJid, fromMe, participant: "6281200000001@s.whatsapp.net" },
    message: { conversation: `text ${id}` },
    pushName: "Sender",
    messageTimestamp: ts,
  };
}

function pollMsg(id: string, remoteJid: string, ts: number): any {
  return {
    key: { id, remoteJid, fromMe: true },
    message: {
      pollCreationMessageV3: { name: "Lunch?", options: [{ optionName: "Yes" }] },
      messageContextInfo: { messageSecret: Buffer.from("secret") },
    },
    messageTimestamp: ts,
  };
}

function imageMsg(id: string, remoteJid: string, ts: number): any {
  return {
    key: { id, remoteJid, fromMe: false },
    message: {
      imageMessage: {
        url: "https://mmg.whatsapp.net/x.enc",
        mimetype: "image/jpeg",
        mediaKey: Buffer.from("0123456789abcdef0123456789abcdef"),
        jpegThumbnail: Buffer.alloc(4000, 7),
        contextInfo: {
          quotedMessage: {
            videoMessage: { seconds: 3, jpegThumbnail: Buffer.alloc(3000, 9) },
          },
        },
      },
    },
    messageTimestamp: ts,
  };
}

function stored(id: string, timestamp: number, extra: object = {}): any {
  return { id, from: GROUP_A, fromMe: false, type: "text", isGroup: true, timestamp, ...extra };
}

function ids(messages: any[] | undefined): string[] {
  return (messages ?? []).map((message) => message.id);
}

function makeClient(options: object = {}): {
  client: any;
  emitUpsert: (...messages: any[]) => Promise<void>;
  emitHistory: (messages: any[], peerDataRequestSessionId?: string) => void;
  emitted: any[];
} {
  const client: any = new MiawClient({ instanceId: "test-msg-limits", ...options });
  jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});
  jest.spyOn(client, "saveLidMappingsToFile").mockImplementation(() => {});
  jest.spyOn(client, "saveChatsToFile").mockImplementation(() => {});
  jest.spyOn(client, "saveContactsToFile").mockImplementation(() => {});
  client.messageStore.chats.clear();
  client.messageStore.idIndex.clear();

  const handlers: Record<string, (arg: any) => any> = {};
  client.socket = {
    ev: {
      on: (event: string, handler: (arg: any) => any) => {
        handlers[event] = handler;
      },
    },
  };
  client.registerSocketEvents(async () => {});

  const emitted: any[] = [];
  client.on("message", (message: any) => emitted.push(message));

  return {
    client,
    emitted,
    emitUpsert: (...messages) =>
      handlers["messages.upsert"]({ type: "notify", messages }),
    emitHistory: (messages, peerDataRequestSessionId) =>
      handlers["messaging-history.set"]({
        contacts: [],
        chats: [],
        messages,
        isLatest: true,
        peerDataRequestSessionId,
      }),
  };
}

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("newestMessages", () => {
  it("returns the same array when the chat is within its limit", () => {
    const bucket = [stored("A", 1), stored("B", 2)];
    expect(newestMessages(bucket, 2)).toBe(bucket);
    expect(newestMessages(bucket, 5)).toBe(bucket);
  });

  it("keeps the newest by timestamp, not by position, in stored order", () => {
    // Live messages first, then older history appended after them.
    const bucket = [
      stored("LIVE-1", 100),
      stored("LIVE-2", 101),
      stored("LIVE-3", 102),
      stored("OLD-1", 10),
      stored("OLD-2", 11),
    ];
    expect(ids(newestMessages(bucket, 3))).toEqual(["LIVE-1", "LIVE-2", "LIVE-3"]);
    expect(ids(newestMessages(bucket, 4))).toEqual(["LIVE-1", "LIVE-2", "LIVE-3", "OLD-2"]);
  });

  it("keeps the later stored of two messages of the same second", () => {
    const bucket = [stored("A", 5), stored("B", 5), stored("C", 5)];
    expect(ids(newestMessages(bucket, 2))).toEqual(["B", "C"]);
  });

  it("treats a missing or unreadable timestamp as the oldest", () => {
    const bucket = [stored("A", 5), null, stored("B", NaN), stored("C", 6)] as any[];
    expect(newestMessages(bucket, 2)).toEqual([bucket[0], bucket[3]]);
  });

  it("keeps the newest polls among the older messages, up to the given number", () => {
    const poll = (id: string, timestamp: number) =>
      stored(id, timestamp, { raw: { message: { pollCreationMessage: { name: id } } } });
    const bucket = [
      poll("POLL-1", 1),
      poll("POLL-2", 2),
      poll("POLL-3", 3),
      stored("A", 4),
      stored("B", 5),
      stored("C", 6),
    ];
    expect(ids(newestMessages(bucket, 2, 0))).toEqual(["B", "C"]);
    expect(ids(newestMessages(bucket, 2, 2))).toEqual(["POLL-2", "POLL-3", "B", "C"]);
    expect(ids(newestMessages(bucket, 2, 20))).toEqual([
      "POLL-1",
      "POLL-2",
      "POLL-3",
      "B",
      "C",
    ]);
  });

  it("recognises every poll-creation variant and nothing else", () => {
    expect(isPollCreation(stored("A", 1, { raw: { message: { pollCreationMessageV3: {} } } }))).toBe(true);
    expect(isPollCreation(stored("A", 1, { raw: { message: { pollCreationMessage: null } } }))).toBe(false);
    expect(isPollCreation(stored("A", 1, { raw: { message: { pollUpdateMessage: {} } } }))).toBe(false);
    expect(isPollCreation(stored("A", 1))).toBe(false);
    expect(isPollCreation(null)).toBe(false);
  });
});

describe("dropOldestMessages", () => {
  it("drops the oldest messages across chats and keeps every chat's newest", () => {
    const store = new Map<string, any[]>([
      ["quiet", [stored("Q1", 1), stored("Q2", 2)]],
      ["busy", [stored("B1", 10), stored("B2", 11), stored("B3", 12), stored("B4", 13)]],
      ["single", [stored("S1", 0)]],
    ]);

    const changed = dropOldestMessages(store, 4);

    // 7 stored, 3 over: Q1 (1), B1 (10) and B2 (11) are the oldest that may
    // go; Q2 and S1 are older but each is the newest of its chat.
    expect(ids(changed.get("quiet"))).toEqual(["Q2"]);
    expect(ids(changed.get("busy"))).toEqual(["B3", "B4"]);
    expect(changed.has("single")).toBe(false);
  });

  it("drops only as many of one second as it has to", () => {
    const store = new Map<string, any[]>([
      ["a", Array.from({ length: 6 }, (_, index) => stored(`A${index}`, 1000))],
      ["b", Array.from({ length: 6 }, (_, index) => stored(`B${index}`, 1000))],
    ]);

    const changed = dropOldestMessages(store, 9);

    const left = [...store].reduce(
      (total, [jid, bucket]) => total + (changed.get(jid) ?? bucket).length,
      0
    );
    expect(left).toBe(9);
  });

  it("leaves polls and exempt chats alone", () => {
    const poll = stored("POLL", 1, { raw: { message: { pollCreationMessage: { name: "p" } } } });
    const store = new Map<string, any[]>([
      ["held", [stored("H1", 1), stored("H2", 2), stored("H3", 3)]],
      ["open", [poll, stored("O1", 5), stored("O2", 6), stored("O3", 7)]],
    ]);

    const changed = dropOldestMessages(store, 2, (jid) => jid === "held");

    expect(changed.has("held")).toBe(false);
    expect(ids(changed.get("open"))).toEqual(["POLL", "O3"]);
  });

  it("changes nothing when the instance is within its limit", () => {
    const store = new Map<string, any[]>([["a", [stored("A", 1), stored("B", 2)]]]);
    expect(dropOldestMessages(store, 2).size).toBe(0);
  });
});

describe("withoutThumbnails", () => {
  it("removes thumbnail bytes at any depth without touching the original", () => {
    const content = imageMsg("IMG", CHAT_A, 1).message;

    const compact = withoutThumbnails(content);

    expect(compact).not.toBe(content);
    expect(compact.imageMessage.jpegThumbnail).toBeUndefined();
    expect(compact.imageMessage.contextInfo.quotedMessage.videoMessage.jpegThumbnail).toBeUndefined();
    expect(compact.imageMessage.contextInfo.quotedMessage.videoMessage.seconds).toBe(3);
    expect(compact.imageMessage.mediaKey).toBe(content.imageMessage.mediaKey);
    expect(content.imageMessage.jpegThumbnail).toHaveLength(4000);
    expect(content.imageMessage.contextInfo.quotedMessage.videoMessage.jpegThumbnail).toHaveLength(3000);
  });

  it("removes a thumbnail read back from the store file", () => {
    const content = JSON.parse(JSON.stringify(imageMsg("IMG", CHAT_A, 1).message));
    expect(content.imageMessage.jpegThumbnail.type).toBe("Buffer");

    const compact = withoutThumbnails(content);

    expect(compact.imageMessage.jpegThumbnail).toBeUndefined();
    expect(compact.imageMessage.mediaKey).toEqual(content.imageMessage.mediaKey);
  });

  it("returns the same object when there is nothing to remove", () => {
    const content = {
      conversation: "hi",
      extendedTextMessage: { text: "x", thumbnail: "https://example.com/t.jpg" },
      list: [{ a: 1 }],
    };
    expect(withoutThumbnails(content)).toBe(content);
  });

  it("keeps the prototype of what it copies", () => {
    class ImageMessage {
      jpegThumbnail = Buffer.alloc(10);
      caption = "c";
    }
    const compact = withoutThumbnails({ imageMessage: new ImageMessage() });
    expect(compact.imageMessage).toBeInstanceOf(ImageMessage);
    expect(Object.keys(compact.imageMessage)).toEqual(["caption"]);
  });
});

describe("readMessageStoreFile", () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "miaw-store-reader-"));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function read(content: string, chunkBytes?: number): { ok: boolean; store: Record<string, unknown[]> } {
    const file = join(directory, "messages.json");
    writeFileSync(file, content, "utf8");
    const store: Record<string, unknown[]> = {};
    let current: unknown[] = [];
    const ok = readMessageStoreFile(
      file,
      {
        onChat: (jid) => {
          current = [];
          store[jid] = current;
        },
        onMessage: (message) => current.push(message),
      },
      chunkBytes
    );
    return { ok, store };
  }

  const tricky = {
    [GROUP_A]: [
      { id: "A", text: 'quote " backslash \\ brace } bracket ] comma ,', raw: { nested: [[1, [2, { deep: "]}" }]]] } },
      { id: "B", text: "emoji 😀 é ü —   \u0000 tab\t newline\n", raw: { key: { id: "B" } } },
      { id: "C", text: "ends with a backslash \\" },
      null,
      42,
      -1.5e3,
      true,
      "a string \\\" element",
      [],
      {},
    ],
    [CHAT_A]: [],
    'jid "with" quotes\\': [{ id: "D" }],
    ignoredObject: { id: "not-an-array", list: [1, 2, { a: "}" }] },
    ignoredString: 'just a "string"',
    ignoredNumber: 12.5,
    ignoredNull: null,
    last: [{ id: "E", bytes: { type: "Buffer", data: [1, 2, 3] } }],
  };
  const expected = Object.fromEntries(
    Object.entries(tricky).filter(([, value]) => Array.isArray(value))
  );

  it.each([1, 2, 3, 5, 7, 16, 61, 1024 * 1024])(
    "reads what JSON.parse reads with %i-byte chunks",
    (chunkBytes) => {
      const compact = read(JSON.stringify(tricky), chunkBytes);
      expect(compact.ok).toBe(true);
      expect(compact.store).toEqual(expected);

      const pretty = read(JSON.stringify(tricky, null, 2), chunkBytes);
      expect(pretty.ok).toBe(true);
      expect(pretty.store).toEqual(expected);
    }
  );

  it("reads an empty store", () => {
    expect(read("{}")).toEqual({ ok: true, store: {} });
    expect(read(" {\n} \n")).toEqual({ ok: true, store: {} });
  });

  it("lets the last of two equal chat keys win, like JSON.parse", () => {
    expect(read('{"a":[1,2],"a":[3]}').store).toEqual({ a: [3] });
  });

  it.each([["[]"], ['"text"'], ["12"], ["null"]])(
    "reports %s as not a store",
    (content) => {
      expect(read(content).ok).toBe(false);
    }
  );

  it.each([
    ["an empty file", ""],
    ["a truncated object", "{"],
    ["a truncated array", '{"a":[{"id":"A"},'],
    ["a truncated message", '{"a":[{"id":"A"'],
    ["a truncated string", '{"a":["abc'],
    ["a trailing comma in an array", '{"a":[1,]}'],
    ["a trailing comma in the object", '{"a":[1],}'],
    ["a missing comma", '{"a":[1 2]}'],
    ["a missing colon", '{"a" [1]}'],
    ["a key that is not a string", "{a:[1]}"],
    ["a broken message", '{"a":[{"id":}]}'],
    ["a broken literal", '{"a":[nul]}'],
    ["a broken ignored value", '{"a":tru}'],
    ["bytes after the end", "{} x"],
  ])("throws on %s", (_label, content) => {
    for (const chunkBytes of [1, 4, 1024]) {
      expect(() => read(content, chunkBytes)).toThrow(SyntaxError);
    }
  });
});

describe("message limit per chat", () => {
  it("defaults to 500 per chat and 10,000 per instance, and ignores bad values", () => {
    const defaults: any = new MiawClient({ instanceId: "limits-default" });
    expect(defaults.options.maxMessagesPerChat).toBe(500);
    expect(defaults.options.maxStoredMessages).toBe(10_000);
    expect(defaults.options.storeMessageThumbnails).toBe(false);

    const bad: any = new MiawClient({
      instanceId: "limits-bad",
      maxMessagesPerChat: -5,
      maxStoredMessages: Number.NaN,
    });
    expect(bad.options.maxMessagesPerChat).toBe(500);
    expect(bad.options.maxStoredMessages).toBe(10_000);

    const off: any = new MiawClient({
      instanceId: "limits-off",
      maxMessagesPerChat: 0,
      maxStoredMessages: 0,
    });
    expect(off.options.maxMessagesPerChat).toBe(0);
    expect(off.options.maxStoredMessages).toBe(0);
  });

  it("trims a busy chat back to its newest messages once it is a tenth over", async () => {
    const { client, emitUpsert, emitted } = makeClient({ maxMessagesPerChat: 20 });

    // 20 + 2 fit (a tenth over), the 23rd message trims back to 20.
    for (let index = 1; index <= 22; index++) {
      await emitUpsert(textMsg(`M${index}`, GROUP_A, 1000 + index));
    }
    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(22);

    await emitUpsert(textMsg("M23", GROUP_A, 1023));

    const bucket = client.messageStore.chats.get(GROUP_A);
    expect(bucket).toHaveLength(20);
    expect(bucket[0].id).toBe("M4");
    expect(bucket[19].id).toBe("M23");
    // Every message was still delivered to listeners.
    expect(emitted).toHaveLength(23);
  });

  it("keeps the id index in step with a trimmed chat", async () => {
    const { client, emitUpsert, emitted } = makeClient({ maxMessagesPerChat: 20 });
    for (let index = 1; index <= 23; index++) {
      await emitUpsert(textMsg(`M${index}`, GROUP_A, 1000 + index));
    }

    expect(client.messageStore.indexOf(GROUP_A, "M4")).toBe(0);
    expect(client.messageStore.indexOf(GROUP_A, "M23")).toBe(19);
    expect(client.messageStore.indexOf(GROUP_A, "M1")).toBeUndefined();

    // A kept message is still a duplicate; nothing new is emitted for it.
    await emitUpsert(textMsg("M23", GROUP_A, 1023));
    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(20);
    expect(emitted).toHaveLength(23);
  });

  it("keeps a chat's newest messages when old history arrives after them", async () => {
    const { client, emitUpsert, emitHistory } = makeClient({ maxMessagesPerChat: 20 });
    for (let index = 1; index <= 20; index++) {
      await emitUpsert(textMsg(`LIVE-${index}`, GROUP_A, 5000 + index));
    }

    // A history sync nobody asked for: 100 messages older than everything kept.
    emitHistory(
      Array.from({ length: 100 }, (_, index) => textMsg(`OLD-${index}`, GROUP_A, 100 + index))
    );

    const bucket = client.messageStore.chats.get(GROUP_A);
    expect(bucket.length).toBeLessThanOrEqual(22);
    expect(ids(bucket).filter((id) => id.startsWith("LIVE-"))).toHaveLength(20);
  });

  it("keeps the last message for chat actions after a trim", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 10 });
    for (let index = 1; index <= 30; index++) {
      await emitUpsert(textMsg(`M${index}`, CHAT_A, 1000 + index));
    }

    expect(client.getLastMessages(CHAT_A)).toEqual([
      { key: expect.objectContaining({ id: "M30" }), messageTimestamp: 1030 },
    ]);
  });

  it("keeps a poll so its votes still decode after the chat moved on", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 10 });
    const votes: any[] = [];
    client.on("poll_vote", (vote: any) => votes.push(vote));

    await emitUpsert(pollMsg("POLL", GROUP_A, 1000));
    for (let index = 1; index <= 50; index++) {
      await emitUpsert(textMsg(`M${index}`, GROUP_A, 1000 + index));
    }

    const bucket = client.messageStore.chats.get(GROUP_A);
    expect(bucket.length).toBeLessThanOrEqual(12);
    expect(bucket[0].id).toBe("POLL");

    await client.handlePollVote({ id: "POLL", remoteJid: GROUP_A }, [{ vote: "encrypted" }]);
    expect(votes).toHaveLength(1);
    expect(votes[0].pollMessageId).toBe("POLL");
  });

  it("keeps every message when the limit is 0", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 0, maxStoredMessages: 0 });
    for (let index = 1; index <= 700; index++) {
      await emitUpsert(textMsg(`M${index}`, GROUP_A, 1000 + index));
    }
    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(700);
  });
});

describe("older messages loaded on request", () => {
  function fullChat(): ReturnType<typeof makeClient> & { answer: (count: number, from: number) => void } {
    const ctx = makeClient({ maxMessagesPerChat: 20 });
    return {
      ...ctx,
      answer: (count, from) => {
        ctx.client.pendingHistoryRequests.set("REQUEST", { jid: GROUP_A, resolve: () => {} });
        ctx.emitHistory(
          Array.from({ length: count }, (_, index) => textMsg(`OLD-${from + index}`, GROUP_A, from + index)),
          "REQUEST"
        );
      },
    };
  }

  it("stay readable in a chat that is at its limit", async () => {
    jest.useFakeTimers();
    const { client, emitUpsert, answer } = fullChat();
    for (let index = 1; index <= 20; index++) {
      await emitUpsert(textMsg(`LIVE-${index}`, GROUP_A, 5000 + index));
    }

    answer(50, 100);

    const result = await client.getChatMessages(GROUP_A);
    expect(result.messages).toHaveLength(70);
    expect(ids(result.messages).filter((id) => id.startsWith("OLD-"))).toHaveLength(50);

    // A live message a moment later does not take them away either.
    await jest.advanceTimersByTimeAsync(5_000);
    await emitUpsert(textMsg("LIVE-21", GROUP_A, 5021));
    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(71);
  });

  it("are trimmed again once the hold is over", async () => {
    jest.useFakeTimers();
    const { client, emitUpsert, answer } = fullChat();
    for (let index = 1; index <= 20; index++) {
      await emitUpsert(textMsg(`LIVE-${index}`, GROUP_A, 5000 + index));
    }
    answer(50, 100);

    await jest.advanceTimersByTimeAsync(120_000);
    await emitUpsert(textMsg("LIVE-21", GROUP_A, 5021));

    const bucket = client.messageStore.chats.get(GROUP_A);
    expect(bucket).toHaveLength(20);
    expect(ids(bucket)).toEqual(Array.from({ length: 20 }, (_, index) => `LIVE-${index + 2}`));
  });

  it("are not counted against the instance limit while held", async () => {
    jest.useFakeTimers();
    const { client, emitUpsert, answer } = makeClientWithInstanceLimit();
    for (let index = 1; index <= 20; index++) {
      await emitUpsert(textMsg(`LIVE-${index}`, GROUP_B, 5000 + index));
    }

    answer(50, 100);

    expect(ids(client.messageStore.chats.get(GROUP_A)).filter((id) => id.startsWith("OLD-"))).toHaveLength(50);
    // Nor do they push out the messages of another chat.
    expect(client.messageStore.chats.get(GROUP_B)).toHaveLength(20);

    // Once the hold is over they are the oldest of the instance and go first.
    await jest.advanceTimersByTimeAsync(120_000);
    await emitUpsert(
      textMsg("LIVE-21", GROUP_B, 5021),
      textMsg("LIVE-22", GROUP_B, 5022),
      textMsg("LIVE-23", GROUP_B, 5023)
    );
    expect(ids(client.messageStore.chats.get(GROUP_A))).toEqual(["OLD-149"]);
    const live = ids(client.messageStore.chats.get(GROUP_B));
    expect(live.length).toBeLessThanOrEqual(21);
    expect(live[live.length - 1]).toBe("LIVE-23");
  });

  function makeClientWithInstanceLimit(): ReturnType<typeof makeClient> & {
    answer: (count: number, from: number) => void;
  } {
    const ctx = makeClient({ maxMessagesPerChat: 0, maxStoredMessages: 20 });
    return {
      ...ctx,
      answer: (count, from) => {
        ctx.client.pendingHistoryRequests.set("REQUEST", { jid: GROUP_A, resolve: () => {} });
        ctx.emitHistory(
          Array.from({ length: count }, (_, index) => textMsg(`OLD-${from + index}`, GROUP_A, from + index)),
          "REQUEST"
        );
      },
    };
  }
});

describe("message limit per instance", () => {
  it("drops the oldest messages of the instance, whatever chat they are in", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 0, maxStoredMessages: 20 });

    // A quiet chat first, then a busy group that fills the instance.
    await emitUpsert(textMsg("DM-1", CHAT_A, 100), textMsg("DM-2", CHAT_A, 101));
    for (let index = 1; index <= 21; index++) {
      await emitUpsert(textMsg(`G${index}`, GROUP_A, 1000 + index));
    }

    // 23 stored is a tenth over 20: back to 20. DM-1 goes first, DM-2 stays
    // as the newest of its chat, then the oldest of the group.
    expect(ids(client.messageStore.chats.get(CHAT_A))).toEqual(["DM-2"]);
    const group = client.messageStore.chats.get(GROUP_A);
    expect(group).toHaveLength(19);
    expect(group[0].id).toBe("G3");
    expect(client.messageStore.indexOf(GROUP_A, "G21")).toBe(18);
  });

  it("stays bounded under a long flood across many chats", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 50, maxStoredMessages: 200 });

    for (let index = 0; index < 5000; index++) {
      const chat = `12036300000000${(index % 40).toString().padStart(4, "0")}@g.us`;
      await emitUpsert(textMsg(`F${index}`, chat, 1000 + index));
    }

    let total = 0;
    for (const bucket of client.messageStore.chats.values()) total += bucket.length;
    expect(total).toBeLessThanOrEqual(220);
    expect(client.messageStore.chats.size).toBe(40);
    // The newest message of the flood is there.
    expect(client.messageStore.indexOf("120363000000000039@g.us", "F4999")).toBeDefined();
  });

  it("keeps one message per chat even when there are more chats than the limit", async () => {
    const { client, emitUpsert } = makeClient({ maxMessagesPerChat: 0, maxStoredMessages: 10 });

    for (let index = 0; index < 30; index++) {
      await emitUpsert(textMsg(`A${index}`, `62811000${index.toString().padStart(4, "0")}@s.whatsapp.net`, 1000 + index));
    }

    expect(client.messageStore.chats.size).toBe(30);
    for (const bucket of client.messageStore.chats.values()) {
      expect(bucket).toHaveLength(1);
    }
  });
});

describe("stored media messages", () => {
  it("are stored without thumbnails while listeners still get them", async () => {
    const { client, emitUpsert, emitted } = makeClient();

    await emitUpsert(imageMsg("IMG", CHAT_A, 1000));

    const kept = client.messageStore.chats.get(CHAT_A)[0];
    expect(kept.raw.message.imageMessage.jpegThumbnail).toBeUndefined();
    expect(kept.raw.message.imageMessage.contextInfo.quotedMessage.videoMessage.jpegThumbnail).toBeUndefined();
    // What a download or a quote needs is still there.
    expect(kept.raw.message.imageMessage.mediaKey).toHaveLength(32);
    expect(kept.raw.key.id).toBe("IMG");
    expect(JSON.stringify(kept).length).toBeLessThan(1500);

    expect(emitted[0].raw.message.imageMessage.jpegThumbnail).toHaveLength(4000);
  });

  it("keep their thumbnails with storeMessageThumbnails", async () => {
    const { client, emitUpsert } = makeClient({ storeMessageThumbnails: true });

    await emitUpsert(imageMsg("IMG", CHAT_A, 1000));

    expect(client.messageStore.chats.get(CHAT_A)[0].raw.message.imageMessage.jpegThumbnail).toHaveLength(4000);
  });
});

describe("loading a store file that is over the limits", () => {
  let sessionPath: string;
  const instanceId = "test-msg-limits-disk";

  beforeEach(() => {
    sessionPath = mkdtempSync(join(tmpdir(), "miaw-message-limits-"));
    mkdirSync(join(sessionPath, instanceId), { recursive: true });
  });

  afterEach(() => {
    rmSync(sessionPath, { recursive: true, force: true });
  });

  const messagesPath = (): string => join(sessionPath, instanceId, "messages.json");
  const untrimmedPath = (): string => `${messagesPath()}.untrimmed`;

  function diskClient(options: object = {}): any {
    return new MiawClient({ instanceId, sessionPath, ...options });
  }

  /** A store as an older version wrote it: every message ever received. */
  function writeLegacyStore(perGroup: number): string {
    const group = (jid: string) =>
      Array.from({ length: perGroup }, (_, index) =>
        stored(`${jid.slice(15, 18)}-${index}`, 1000 + index, {
          from: jid,
          text: `message ${index}`,
          raw: { key: { id: `${jid.slice(15, 18)}-${index}`, remoteJid: jid }, message: { conversation: `message ${index}` } },
        })
      );
    const content = JSON.stringify({
      [GROUP_A]: group(GROUP_A),
      [GROUP_B]: group(GROUP_B),
      [CHAT_A]: [stored("DM", 5, { from: CHAT_A })],
    });
    writeFileSync(messagesPath(), content, "utf8");
    return content;
  }

  it("loads only the newest messages of each chat", () => {
    writeLegacyStore(3000);
    const client = diskClient({ maxMessagesPerChat: 100 });
    jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});

    client.loadMessagesFromFile();

    // Cut to 100 whenever it got a tenth over while reading, like a live chat.
    const group = client.messageStore.chats.get(GROUP_A);
    expect(group.length).toBeGreaterThanOrEqual(100);
    expect(group.length).toBeLessThanOrEqual(110);
    expect(group[group.length - 1].id).toBe("001-2999");
    expect(group[0].id).toBe(`001-${3000 - group.length}`);
    expect(client.messageStore.chats.get(GROUP_B)).toHaveLength(group.length);
    expect(ids(client.messageStore.chats.get(CHAT_A))).toEqual(["DM"]);
    expect(client.messageStore.indexOf(GROUP_A, "001-2999")).toBe(group.length - 1);
    expect(client.messageStore.indexOf(GROUP_A, "001-0")).toBeUndefined();
    expect(client.messageStore.count).toBe(2 * group.length + 1);
  });

  it("loads a store this client wrote itself as it is", async () => {
    const writer = diskClient({ maxMessagesPerChat: 100 });
    for (let index = 0; index < 108; index++) {
      writer.storeMessage(stored(`M${index}`, 1000 + index), false);
    }
    await writer.flushMessagesToFile();
    const written = readFileSync(messagesPath(), "utf8");

    const client = diskClient({ maxMessagesPerChat: 100 });
    const save = jest.spyOn(client, "saveMessagesToFile");
    client.loadMessagesFromFile();

    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(108);
    expect(save).not.toHaveBeenCalled();
    expect(existsSync(untrimmedPath())).toBe(false);
    expect(readFileSync(messagesPath(), "utf8")).toBe(written);
  });

  it("applies the instance limit while loading", () => {
    writeLegacyStore(300);
    const client = diskClient({ maxMessagesPerChat: 0, maxStoredMessages: 101 });
    jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});

    client.loadMessagesFromFile();

    let total = 0;
    for (const bucket of client.messageStore.chats.values()) total += bucket.length;
    expect(total).toBe(101);
    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(50);
    expect(client.messageStore.chats.get(GROUP_B)).toHaveLength(50);
    expect(ids(client.messageStore.chats.get(CHAT_A))).toEqual(["DM"]);
  });

  it("applies the instance limit to a file of many chats that are each within their own", () => {
    // 60 chats of 50 messages, written in no particular order of time.
    const chats: Record<string, any[]> = {};
    for (let chat = 0; chat < 60; chat++) {
      const jid = `62812000${String(chat).padStart(5, "0")}@s.whatsapp.net`;
      chats[jid] = Array.from({ length: 50 }, (_, index) => {
        const id = `C${chat}-${index}`;
        return stored(id, 1 + (((chat * 50 + index) * 7919) % 3001), { from: jid });
      });
    }
    writeFileSync(messagesPath(), JSON.stringify(chats), "utf8");
    // What trimming the whole file in one go leaves.
    const expected = new Map(Object.entries(chats));
    for (const [jid, bucket] of dropOldestMessages(Object.entries(chats), 100)) {
      expected.set(jid, bucket);
    }

    const client = diskClient({ maxMessagesPerChat: 100, maxStoredMessages: 100 });
    jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});
    client.loadMessagesFromFile();

    let total = 0;
    for (const [jid, bucket] of client.messageStore.chats) {
      total += bucket.length;
      // Read in pieces, the instance limit leaves the same messages (and may
      // leave a tenth more, like a running store).
      expect(ids(bucket)).toEqual(expect.arrayContaining(ids(expected.get(jid))));
      expect(client.messageStore.indexOf(jid, bucket[0].id)).toBe(0);
    }
    expect(client.messageStore.chats.size).toBe(60);
    expect(total).toBeGreaterThanOrEqual(100);
    expect(total).toBeLessThanOrEqual(110);
    expect(client.messageStore.count).toBe(total);
  });

  it("leaves a chat that is held for loaded history untrimmed when the store is read again", () => {
    writeLegacyStore(300);
    const client = diskClient({ maxMessagesPerChat: 100 });
    jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});
    client.messageStore.hold(GROUP_A);

    client.loadMessagesFromFile();

    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(300);
    expect(client.messageStore.chats.get(GROUP_B).length).toBeLessThanOrEqual(110);
  });

  it("writes the trimmed store back and keeps the file it replaced", async () => {
    const legacy = writeLegacyStore(3000);
    const client = diskClient({ maxMessagesPerChat: 100 });

    client.loadMessagesFromFile();
    await client.flushMessagesToFile();
    client.cancelMessageCheckpointTimer();

    const rewritten = readFileSync(messagesPath(), "utf8");
    expect(rewritten.length).toBeLessThan(legacy.length / 10);
    const reparsed = JSON.parse(rewritten);
    const kept = client.messageStore.chats.get(GROUP_A).length;
    expect(kept).toBeLessThanOrEqual(110);
    expect(reparsed[GROUP_A]).toHaveLength(kept);
    expect(reparsed[GROUP_B]).toHaveLength(kept);
    expect(reparsed[CHAT_A]).toHaveLength(1);
    expect(readFileSync(untrimmedPath(), "utf8")).toBe(legacy);

    // A second start finds nothing to trim and leaves both files alone.
    const before = statSync(messagesPath()).mtimeMs;
    const next = diskClient({ maxMessagesPerChat: 100 });
    const save = jest.spyOn(next, "saveMessagesToFile");
    next.loadMessagesFromFile();
    expect(next.messageStore.chats.get(GROUP_A)).toHaveLength(kept);
    expect(save).not.toHaveBeenCalled();
    expect(statSync(messagesPath()).mtimeMs).toBe(before);
    expect(readFileSync(untrimmedPath(), "utf8")).toBe(legacy);
  });

  it("does not overwrite the kept file on a later trim", () => {
    writeLegacyStore(300);
    writeFileSync(untrimmedPath(), "first", "utf8");
    const client = diskClient({ maxMessagesPerChat: 100 });
    jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});

    client.loadMessagesFromFile();

    expect(readFileSync(untrimmedPath(), "utf8")).toBe("first");
  });

  it("leaves a store within the limits as it is", () => {
    writeLegacyStore(50);
    const client = diskClient({ maxMessagesPerChat: 100 });
    const save = jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});

    client.loadMessagesFromFile();

    expect(client.messageStore.chats.get(GROUP_A)).toHaveLength(50);
    expect(save).not.toHaveBeenCalled();
    expect(existsSync(untrimmedPath())).toBe(false);
    expect(client.currentMessageRevision).toBe(0);
  });

  it("drops thumbnails of a file written with them and writes it back", () => {
    const image = JSON.parse(
      JSON.stringify({
        ...stored("IMG", 1000, { from: CHAT_A, type: "image" }),
        raw: imageMsg("IMG", CHAT_A, 1000),
      })
    );
    writeFileSync(messagesPath(), JSON.stringify({ [CHAT_A]: [image] }), "utf8");
    const client = diskClient();
    const save = jest.spyOn(client, "saveMessagesToFile").mockImplementation(() => {});

    client.loadMessagesFromFile();

    const kept = client.messageStore.chats.get(CHAT_A)[0];
    expect(kept.raw.message.imageMessage.jpegThumbnail).toBeUndefined();
    expect(kept.raw.message.imageMessage.mimetype).toBe("image/jpeg");
    expect(kept.raw.key.id).toBe("IMG");
    expect(save).toHaveBeenCalledTimes(1);
    // Nothing was dropped, so there is nothing to keep a copy of.
    expect(existsSync(untrimmedPath())).toBe(false);
  });
});
