/**
 * The behaviour every MessageStore implementation shares: the client must
 * not be able to tell `memory` from `sqlite` through the interface.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, beforeEach, afterEach, it, expect } from "@jest/globals";
import type { MiawMessage } from "../../src/types/index.js";
import type { MessageStore } from "../../src/utils/message-store.js";
import {
  MemoryMessageStore,
  type MemoryMessageStoreLimits,
} from "../../src/utils/memory-message-store.js";
import { SqliteMessageStore } from "../../src/utils/sqlite-message-store.js";

const CHAT_A = "6281111111111@s.whatsapp.net";
const CHAT_B = "120363000000000000@g.us";
const LIMITS: MemoryMessageStoreLimits = { maxMessagesPerChat: 500, maxStoredMessages: 10000 };

function message(
  id: string,
  overrides: Partial<MiawMessage> = {}
): MiawMessage {
  return {
    id,
    from: CHAT_A,
    text: `text ${id}`,
    timestamp: 1000,
    isGroup: false,
    fromMe: false,
    type: "text",
    raw: { key: { id }, message: { conversation: `text ${id}` } },
    ...overrides,
  } as MiawMessage;
}

function placeholder(id: string, overrides: Partial<MiawMessage> = {}): MiawMessage {
  return message(id, {
    text: undefined,
    type: "unknown",
    raw: { key: { id }, messageStubType: 2 },
    ...overrides,
  });
}

type Harness = { store: MessageStore; cleanup: () => void };

const implementations: [string, () => Harness][] = [
  ["MemoryMessageStore", () => ({ store: new MemoryMessageStore(LIMITS), cleanup: () => {} })],
  [
    "SqliteMessageStore",
    () => {
      const dir = mkdtempSync(join(tmpdir(), "miaw-store-contract-"));
      const store = new SqliteMessageStore({ dir, cacheLimits: LIMITS });
      store.open();
      return {
        store,
        cleanup: () => {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  ],
];

describe.each(implementations)("MessageStore contract: %s", (_name, make) => {
  let store: MessageStore;
  let cleanup: () => void;

  beforeEach(() => {
    ({ store, cleanup } = make());
  });

  afterEach(() => cleanup());

  it("stores a new message once and finds it by chat and id", () => {
    expect(store.put(message("m1"))).toBe("inserted");
    expect(store.put(message("m1", { text: "again" }))).toBe("duplicate");

    expect(store.get(CHAT_A, "m1")?.text).toBe("text m1");
    expect(store.get(CHAT_B, "m1")).toBeUndefined();
    expect(store.get(CHAT_A, "missing")).toBeUndefined();
  });

  it("dedups by id within a chat only", () => {
    expect(store.put(message("m1"))).toBe("inserted");
    expect(store.put(message("m1", { from: CHAT_B, isGroup: true }))).toBe("inserted");
    expect(store.counts()).toEqual(new Map([[CHAT_A, 1], [CHAT_B, 1]]));
  });

  it("upgrades a placeholder to the real message, never the other way", () => {
    expect(store.put(placeholder("m1"))).toBe("inserted");
    expect(store.list(CHAT_A)).toEqual([]);
    expect(store.counts()).toEqual(new Map([[CHAT_A, 0]]));

    expect(store.put(message("m1"))).toBe("upgraded");
    expect(store.get(CHAT_A, "m1")?.text).toBe("text m1");
    expect(store.counts()).toEqual(new Map([[CHAT_A, 1]]));

    expect(store.put(placeholder("m1"))).toBe("duplicate");
    expect(store.get(CHAT_A, "m1")?.type).toBe("text");
  });

  it("appends every message without an id", () => {
    expect(store.put(message("", { text: "one" }))).toBe("inserted");
    expect(store.put(message("", { text: "two" }))).toBe("inserted");
    expect(store.list(CHAT_A).map((m) => m.text)).toEqual(["one", "two"]);
    expect(store.get(CHAT_A, "")).toBeUndefined();
  });

  it("lists a chat without placeholders, in stored order", () => {
    store.put(message("m2", { timestamp: 2000 }));
    store.put(placeholder("p1"));
    store.put(message("m1", { timestamp: 1000 }));

    expect(store.list(CHAT_A).map((m) => m.id)).toEqual(["m2", "m1"]);
    expect(store.list(CHAT_B)).toEqual([]);
  });

  it("finds every message with an id across chats", () => {
    store.put(message("m1"));
    store.put(message("m1", { from: CHAT_B, fromMe: true }));
    store.put(message("m2"));

    const all = store.findMessages({ id: "m1" });
    expect(all.map((match) => match.chatJid).sort()).toEqual([CHAT_B, CHAT_A].sort());
    expect(store.findMessages({ id: "m1", fromMe: true })).toEqual([
      { chatJid: CHAT_B, message: expect.objectContaining({ id: "m1", fromMe: true }) },
    ]);
    expect(store.findMessages({ id: "missing" })).toEqual([]);
  });

  it("replaces a stored message through update", () => {
    store.put(message("m1"));

    expect(store.update(CHAT_A, "m1", (m) => ({ ...m, text: "edited" }))).toBe(true);
    expect(store.get(CHAT_A, "m1")?.text).toBe("edited");
    expect(store.list(CHAT_A)[0].text).toBe("edited");
    expect(store.update(CHAT_A, "missing", (m) => m)).toBe(false);
  });

  it("orders oldest and newest by timestamp, then by when they were stored", () => {
    store.put(message("late", { timestamp: 3000 }));
    store.put(message("older", { timestamp: 1000 }));
    store.put(message("same-1", { timestamp: 2000 }));
    store.put(message("older-2", { timestamp: 1000 }));
    store.put(message("late-2", { timestamp: 3000 }));

    expect(store.oldest(CHAT_A)?.id).toBe("older");
    expect(store.newest(CHAT_A)?.id).toBe("late-2");
    expect(store.oldest(CHAT_B)).toBeUndefined();
    expect(store.newest(CHAT_B)).toBeUndefined();
  });

  it("counts messages and chats", () => {
    store.put(message("m1"));
    store.put(message("m2"));
    store.put(placeholder("p1", { from: CHAT_B }));

    expect(store.counts()).toEqual(new Map([[CHAT_A, 2], [CHAT_B, 0]]));
    expect(store.stats()).toEqual({ chats: 2, messages: 3 });
  });

  it("runs a transaction and returns its result", () => {
    const result = store.transaction(() => {
      store.put(message("m1"));
      store.put(message("m2"));
      return "done";
    });

    expect(result).toBe("done");
    expect(store.list(CHAT_A).map((m) => m.id)).toEqual(["m1", "m2"]);
  });

  it("pages a chat newest first by (timestamp, stored order), placeholders left out", () => {
    // Three messages in one second: the cursor must not skip or repeat any.
    store.put(message("a", { timestamp: 1000 }));
    store.put(message("c1", { timestamp: 3000 }));
    store.put(message("b1", { timestamp: 2000 }));
    store.put(placeholder("p", { timestamp: 2000 }));
    store.put(message("b2", { timestamp: 2000 }));
    store.put(message("", { timestamp: 2000, text: "no id" }));
    store.put(message("other", { from: CHAT_B, timestamp: 2500 }));

    const first = store.page(CHAT_A, { limit: 2 });
    expect(first.messages.map((m) => m.id)).toEqual(["", "c1"]);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = store.page(CHAT_A, { limit: 2, before: first.nextCursor });
    expect(second.messages.map((m) => m.id)).toEqual(["b1", "b2"]);

    const last = store.page(CHAT_A, { limit: 2, before: second.nextCursor });
    expect(last.messages.map((m) => m.id)).toEqual(["a"]);
    expect(last.nextCursor).toBeUndefined();

    expect(store.page(CHAT_A, { limit: 10 }).nextCursor).toBeUndefined();
    expect(store.page(CHAT_B, { limit: 10 }).messages.map((m) => m.id)).toEqual(["other"]);
    expect(store.page("missing@s.whatsapp.net", { limit: 10 })).toEqual({ messages: [] });
  });

  it("keeps a message's place in the pages when it is upgraded or updated", () => {
    store.put(message("a", { timestamp: 1000 }));
    store.put(placeholder("b", { timestamp: 1000 }));
    store.put(message("c", { timestamp: 1000 }));
    store.put(message("b", { timestamp: 1000 }));
    store.update(CHAT_A, "a", (m) => ({ ...m, text: "edited" }));

    expect(store.page(CHAT_A, { limit: 10 }).messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  it("rejects a cursor it did not make", () => {
    expect(() => store.page(CHAT_A, { limit: 1, before: "not a cursor" })).toThrow(RangeError);
  });

  it("forgets everything older than the prune cutoff, at once in every read", async () => {
    store.put(message("old", { timestamp: 1000 }));
    store.put(placeholder("old-p", { timestamp: 1500 }));
    store.put(message("edge", { timestamp: 2000 }));
    store.put(message("new", { timestamp: 3000 }));
    store.put(message("b-old", { from: CHAT_B, timestamp: 1000 }));

    expect(await store.prune(2000)).toBe(3);

    expect(store.get(CHAT_A, "old")).toBeUndefined();
    expect(store.findMessages({ id: "b-old" })).toEqual([]);
    expect(store.list(CHAT_A).map((m) => m.id)).toEqual(["edge", "new"]);
    expect(store.page(CHAT_A, { limit: 10 }).messages.map((m) => m.id)).toEqual(["edge", "new"]);
    expect(store.oldest(CHAT_A)?.id).toBe("edge");
    expect(store.newest(CHAT_B)).toBeUndefined();
    expect(store.counts()).toEqual(new Map([[CHAT_A, 2]]));
    expect(store.stats()).toEqual({ chats: 1, messages: 2 });
    // A pruned id can be stored again.
    expect(store.put(message("old", { timestamp: 1000 }))).toBe("inserted");
  });

  it.each(["close", "destroy"] as const)("stores and returns nothing after %s", async (method) => {
    store.put(message("m1"));
    store[method]();

    expect(store.put(message("m2"))).toBe("duplicate");
    expect(store.get(CHAT_A, "m1")).toBeUndefined();
    expect(store.findMessages({ id: "m1" })).toEqual([]);
    expect(store.update(CHAT_A, "m1", (m) => m)).toBe(false);
    expect(store.list(CHAT_A)).toEqual([]);
    expect(store.page(CHAT_A, { limit: 10 })).toEqual({ messages: [] });
    expect(store.oldest(CHAT_A)).toBeUndefined();
    expect(store.newest(CHAT_A)).toBeUndefined();
    expect(store.counts()).toEqual(new Map());
    expect(store.stats()).toEqual({ chats: 0, messages: 0 });
    expect(store.transaction(() => 1)).toBe(1);
    await expect(store.prune(Number.MAX_SAFE_INTEGER)).resolves.toBe(0);
    expect(() => store.close()).not.toThrow();
  });
});
