/**
 * What only the sqlite store does: keep messages across restarts, dedup
 * against the database rather than its cache, keep `chat_counts` in step,
 * and keep failed writes until the database can be written again.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { jest, describe, beforeEach, afterEach, it, expect } from "@jest/globals";
import type { MiawMessage } from "../../src/types/index.js";
import {
  MessageStoreError,
  MessageStoreUnavailableError,
} from "../../src/utils/message-store.js";
import {
  CorruptStoreFileError,
  isSqliteSupported,
  MIGRATION_BATCH,
  runningMigrations,
  SqliteMessageStore,
  type SqliteMessageStoreOptions,
} from "../../src/utils/sqlite-message-store.js";

const CHAT_A = "6281111111111@s.whatsapp.net";
const CHAT_B = "6282222222222@s.whatsapp.net";

function message(id: string, overrides: Partial<MiawMessage> = {}): MiawMessage {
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

/** A message big enough to need new database pages. */
function bulky(id: string): MiawMessage {
  return message(id, { text: `${id} ${"x".repeat(20_000)}` });
}

function dbOf(store: SqliteMessageStore): DatabaseSync {
  return (store as unknown as { db: DatabaseSync }).db;
}

/** Make every write that needs a new page fail with SQLITE_FULL. */
function fillDisk(store: SqliteMessageStore): void {
  const db = dbOf(store);
  const { page_count } = db.prepare("PRAGMA page_count").get() as { page_count: number };
  db.exec(`PRAGMA max_page_count = ${page_count}`);
}

function freeDisk(store: SqliteMessageStore): void {
  dbOf(store).exec("PRAGMA max_page_count = 1073741823");
}

describe("SqliteMessageStore", () => {
  let dir: string;
  let stores: SqliteMessageStore[];
  let errors: MessageStoreError[];

  function open(overrides: Partial<SqliteMessageStoreOptions> = {}): SqliteMessageStore {
    const store = new SqliteMessageStore({
      dir,
      cacheLimits: { maxMessagesPerChat: 500, maxStoredMessages: 10000 },
      onError: (error) => errors.push(error),
      ...overrides,
    });
    store.open();
    stores.push(store);
    return store;
  }

  function reopen(store: SqliteMessageStore): SqliteMessageStore {
    store.close();
    return open();
  }

  beforeEach(() => {
    dir = join(mkdtempSync(join(tmpdir(), "miaw-sqlite-store-")), "instance");
    stores = [];
    errors = [];
  });

  afterEach(() => {
    for (const store of stores) store.close();
    rmSync(join(dir, ".."), { recursive: true, force: true });
  });

  describe("open", () => {
    it("creates the instance folder and is idempotent", () => {
      const store = open();
      expect(existsSync(store.file)).toBe(true);
      expect(() => store.open()).not.toThrow();
    });

    it("uses WAL, NORMAL sync, incremental vacuum and the planned indexes", () => {
      const db = dbOf(open());
      const pragma = (name: string) => Object.values(db.prepare(`PRAGMA ${name}`).get()!)[0];

      expect(pragma("journal_mode")).toBe("wal");
      expect(pragma("synchronous")).toBe(1);
      expect(pragma("auto_vacuum")).toBe(2);
      expect(pragma("mmap_size")).toBe(0);
      expect(pragma("user_version")).toBe(1);

      const indexes = db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'messages'")
        .all()
        .map((row) => `${row.name}: ${row.sql}`);
      expect(indexes).toEqual(
        expect.arrayContaining([
          expect.stringContaining("(chat_jid, id) WHERE id <> ''"),
          expect.stringContaining("(chat_jid, ts, seq)"),
          expect.stringContaining("messages_id ON messages (id)"),
          expect.stringContaining("messages_ts ON messages (ts)"),
        ])
      );
    });

    it("throws MessageStoreUnavailableError for a file that is not a database", () => {
      const store = open();
      store.close();
      writeFileSync(store.file, "not a database, just text that is long enough".repeat(20));
      rmSync(`${store.file}-wal`, { force: true });
      rmSync(`${store.file}-shm`, { force: true });

      const broken = new SqliteMessageStore({
        dir,
        cacheLimits: { maxMessagesPerChat: 1, maxStoredMessages: 1 },
      });
      let thrown: unknown;
      try {
        broken.open();
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(MessageStoreUnavailableError);
      expect((thrown as MessageStoreError).code).toBe("MESSAGE_STORE_UNAVAILABLE");
      expect(broken.put(message("m1"))).toBe("duplicate");
    });

    it("knows which Node versions can run it", () => {
      expect(isSqliteSupported("18.19.0")).toBe(false);
      expect(isSqliteSupported("22.12.0")).toBe(false);
      expect(isSqliteSupported("22.13.0")).toBe(true);
      expect(isSqliteSupported("22.21.0")).toBe(true);
      expect(isSqliteSupported("24.0.0")).toBe(true);
    });
  });

  it("keeps messages, counts and dedup across a restart", () => {
    let store = open();
    store.put(message("m1", { timestamp: 2000 }));
    store.put(message("m0", { timestamp: 1000 }));
    store.put(placeholder("p1", { from: CHAT_B }));

    store = reopen(store);

    expect(store.get(CHAT_A, "m1")?.text).toBe("text m1");
    expect(store.findMessages({ id: "m0" })).toHaveLength(1);
    expect(store.counts()).toEqual(new Map([[CHAT_A, 2], [CHAT_B, 0]]));
    expect(store.oldest(CHAT_A)?.id).toBe("m0");
    expect(store.newest(CHAT_A)?.id).toBe("m1");
    expect(store.put(message("m1"))).toBe("duplicate");
    expect(store.put(message("p1", { from: CHAT_B }))).toBe("upgraded");
    // The cache is filled from the database on open, oldest first.
    expect(store.list(CHAT_A).map((m) => m.id)).toEqual(["m0", "m1"]);
    expect(store.list(CHAT_B).map((m) => m.id)).toEqual(["p1"]);
  });

  it("fills the cache on open with the newest messages per chat and per instance", () => {
    let store = open();
    for (let index = 0; index < 5; index++) {
      store.put(message(`a${index}`, { timestamp: 1000 + index }));
      store.put(message(`b${index}`, { from: CHAT_B, timestamp: 2000 + index }));
    }
    store.close();

    store = open({ cacheLimits: { maxMessagesPerChat: 3, maxStoredMessages: 4 } });
    expect(store.list(CHAT_A).map((m) => m.id)).toEqual(["a4"]);
    expect(store.list(CHAT_B).map((m) => m.id)).toEqual(["b2", "b3", "b4"]);
    expect(store.stats()).toEqual({ chats: 2, messages: 10 });
  });

  it("fills the cache on open with exactly the rows a full ranking keeps", () => {
    const limits = { maxMessagesPerChat: 7, maxStoredMessages: 40 };
    let store = open();
    let seed = 42;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const written: { chat: string; id: string; ts: number; seq: number }[] = [];
    for (let seq = 0; seq < 600; seq++) {
      // Few distinct timestamps, so rows tie on ts and order by write order.
      const row = { chat: `120363${random(20)}@g.us`, id: `r${seq}`, ts: 1000 + random(3), seq };
      store.put(message(row.id, { from: row.chat, timestamp: row.ts }));
      written.push(row);
    }
    store.close();

    const newestFirst = (a: (typeof written)[0], b: (typeof written)[0]) => b.ts - a.ts || b.seq - a.seq;
    const perChat = new Map<string, typeof written>();
    for (const row of [...written].sort(newestFirst)) {
      const rows = perChat.get(row.chat) ?? [];
      if (rows.length < limits.maxMessagesPerChat) perChat.set(row.chat, [...rows, row]);
    }
    const kept = [...perChat.values()].flat().sort(newestFirst).slice(0, limits.maxStoredMessages);

    store = open({ cacheLimits: limits });
    for (const chat of perChat.keys()) {
      const expected = kept.filter((row) => row.chat === chat).reverse().map((row) => row.id);
      expect(store.list(chat).map((m) => m.id)).toEqual(expected);
    }
  });

  it("pages from the database past what the cache holds", () => {
    const store = open({ cacheLimits: { maxMessagesPerChat: 2, maxStoredMessages: 10000 } });
    for (let index = 0; index < 10; index++) {
      store.put(message(`m${index}`, { timestamp: 1000 + index }));
    }

    const first = store.page(CHAT_A, { limit: 6 });
    expect(first.messages.map((m) => m.id)).toEqual(["m4", "m5", "m6", "m7", "m8", "m9"]);
    const rest = store.page(CHAT_A, { limit: 6, before: first.nextCursor });
    expect(rest).toEqual({ messages: ["m0", "m1", "m2", "m3"].map((id) => expect.objectContaining({ id })) });
  });

  it("dedups against the database once the cache has dropped a message", () => {
    const store = open({ cacheLimits: { maxMessagesPerChat: 2, maxStoredMessages: 10000 } });
    for (let index = 0; index < 10; index++) {
      store.put(message(`m${index}`, { timestamp: 1000 + index }));
    }
    expect(store.list(CHAT_A).map((m) => m.id)).not.toContain("m0");

    expect(store.put(message("m0", { timestamp: 1000 }))).toBe("duplicate");
    expect(store.get(CHAT_A, "m0")?.text).toBe("text m0");
    expect(store.counts().get(CHAT_A)).toBe(10);
  });

  it("keeps chat_counts equal to counting the table", () => {
    const store = open();
    store.put(message("m1"));
    store.put(message(""));
    store.put(placeholder("p1"));
    store.put(placeholder("p2", { from: CHAT_B }));
    store.put(message("p2", { from: CHAT_B }));
    store.update(CHAT_A, "p1", (m) => ({ ...m, type: "text", text: "now real" }));

    const grouped = dbOf(store)
      .prepare(
        "SELECT chat_jid, count(*) AS total, sum(1 - placeholder) AS visible FROM messages GROUP BY chat_jid ORDER BY chat_jid"
      )
      .all();
    const counted = dbOf(store)
      .prepare("SELECT chat_jid, total, visible FROM chat_counts ORDER BY chat_jid")
      .all();
    expect(counted).toEqual(grouped);
    expect(store.counts()).toEqual(new Map([[CHAT_A, 3], [CHAT_B, 1]]));
    expect(store.stats()).toEqual({ chats: 2, messages: 4 });
  });

  describe("prune", () => {
    it("deletes in chunks past the chunk size and keeps chat_counts equal to counting the table", async () => {
      const store = open();
      store.transaction(() => {
        for (let i = 0; i < 5003; i++) store.put(message(`old${i}`, { timestamp: 1000 + (i % 7) }));
      });
      store.put(message("new", { timestamp: 5000 }));
      store.put(placeholder("p-new", { from: CHAT_B, timestamp: 5000 }));
      store.put(placeholder("p-old", { from: CHAT_B, timestamp: 1000 }));

      expect(await store.prune(2000)).toBe(5004);

      const grouped = dbOf(store)
        .prepare(
          "SELECT chat_jid, count(*) AS total, sum(1 - placeholder) AS visible FROM messages GROUP BY chat_jid ORDER BY chat_jid"
        )
        .all();
      const counted = dbOf(store)
        .prepare("SELECT chat_jid, total, visible FROM chat_counts ORDER BY chat_jid")
        .all();
      expect(counted).toEqual(grouped);
      expect(store.counts()).toEqual(new Map([[CHAT_A, 1], [CHAT_B, 0]]));
    });

    it("gives the freed pages back to the file", async () => {
      const store = open();
      store.transaction(() => {
        for (let i = 0; i < 50; i++) store.put(bulky(`m${i}`));
      });
      const pages = () =>
        (dbOf(store).prepare("PRAGMA page_count").get() as { page_count: number }).page_count;
      const before = pages();

      await store.prune(2000);

      expect(pages()).toBeLessThan(before / 4);
      expect(
        (dbOf(store).prepare("PRAGMA freelist_count").get() as { freelist_count: number })
          .freelist_count
      ).toBe(0);
    });

    it("drops what it pruned from the cache, even what the database no longer has", async () => {
      const store = open();
      store.put(message("m1", { timestamp: 1000 }));
      dbOf(store).exec("DELETE FROM messages");

      await store.prune(2000);

      expect(store.list(CHAT_A)).toEqual([]);
      expect(store.get(CHAT_A, "m1")).toBeUndefined();
    });

    it("drops pending messages older than the cutoff", async () => {
      const store = open();
      store.put(message("m0", { timestamp: 5000 }));
      fillDisk(store);
      store.put(bulky("m1"));
      store.put(message("m2", { timestamp: 5000, text: "y".repeat(20_000) }));

      await store.prune(2000);

      expect(store.get(CHAT_A, "m1")).toBeUndefined();
      expect(store.counts()).toEqual(new Map([[CHAT_A, 2]]));
    });

    it("stops when the store is closed between chunks", async () => {
      const store = open();
      store.transaction(() => {
        for (let i = 0; i < 6000; i++) store.put(message(`m${i}`));
      });

      const pruned = store.prune(2000);
      store.close();

      await expect(pruned).resolves.toBe(5000);
    });

    it("waits while the store is migrating", async () => {
      const store = open();
      store.put(message("m1"));
      (store as unknown as { migrating: boolean }).migrating = true;

      expect(await store.prune(2000)).toBe(0);
      expect(store.get(CHAT_A, "m1")).toBeDefined();
    });
  });

  describe("migrate", () => {
    function writeStoreFile(name: string, chats: Record<string, unknown[]>, folder = dir): void {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, name), JSON.stringify(chats));
    }

    function many(count: number, prefix = "m"): MiawMessage[] {
      return Array.from({ length: count }, (_, i) => message(`${prefix}${i}`, { timestamp: 1000 + i }));
    }

    const ids = (messages: MiawMessage[]) => messages.map((m) => m.id);

    it("imports the union of messages.json and the untrimmed copy, messages.json first", async () => {
      const noId = message("", { text: "no id" });
      writeStoreFile("messages.json", {
        [CHAT_A]: [placeholder("m1", { timestamp: 1001 }), message("m2", { timestamp: 1002 }), noId],
        [CHAT_B]: [message("b1", { from: CHAT_B })],
      });
      writeStoreFile("messages.json.untrimmed", {
        [CHAT_A]: [
          message("m0", { timestamp: 999 }),
          message("m1", { timestamp: 1001 }),
          message("m2", { timestamp: 1002, text: "older copy" }),
          noId,
        ],
        [CHAT_B]: [message("b1", { from: CHAT_B })],
      });
      const store = open();

      expect(await store.migrate()).toBe(6);

      expect(store.page(CHAT_A, { limit: 10 }).messages.map((m) => [m.id, m.text])).toEqual([
        ["m0", "text m0"],
        ["", "no id"],
        ["m1", "text m1"],
        ["m2", "text m2"],
      ]);
      expect(store.counts()).toEqual(new Map([[CHAT_A, 4], [CHAT_B, 1]]));
      expect(ids(store.list(CHAT_A))).toEqual(["m0", "", "m1", "m2"]);
      expect(existsSync(join(dir, "messages.json"))).toBe(true);
      expect(existsSync(join(dir, "messages.json.untrimmed"))).toBe(true);
    });

    it("stores a message under the chat it was read from, prepared", async () => {
      writeStoreFile("messages.json", { [CHAT_B]: [message("m1")] });
      const store = open();

      await store.migrate({ prepare: (m) => ({ ...m, text: m.text!.toUpperCase() }) });

      expect(store.get(CHAT_B, "m1")).toMatchObject({ from: CHAT_B, text: "TEXT M1" });
      expect(store.get(CHAT_A, "m1")).toBeUndefined();
    });

    it("does nothing without a file, or once the files are imported", async () => {
      expect(await open().migrate()).toBe(0);

      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      const store = reopen(stores[0]);
      expect(await store.migrate()).toBe(1);
      const progress = jest.fn();
      expect(await reopen(store).migrate({ onProgress: progress })).toBe(0);
      expect(progress).not.toHaveBeenCalled();
    });

    /** A store file cut off inside message `cutAt`: the messages before it are whole. */
    function writeTruncatedFile(name: string, messages: MiawMessage[], cutAt: string): void {
      mkdirSync(dir, { recursive: true });
      const text = JSON.stringify({ [CHAT_A]: messages });
      writeFileSync(join(dir, name), text.slice(0, text.indexOf(`"${cutAt}"`)));
    }

    function migratedMeta(store: SqliteMessageStore, key: string): unknown {
      return dbOf(store).prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
    }

    it("marks a file that is JSON but not an object of chats, and imports it once it changes", async () => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "messages.json"), "[]");
      let store = open();
      const corrupt = jest.fn();

      expect(await store.migrate({ onCorruptFile: corrupt })).toBe(0);
      expect(corrupt).toHaveBeenCalledTimes(1);
      expect(corrupt.mock.calls[0][0]).toBeInstanceOf(CorruptStoreFileError);
      expect((corrupt.mock.calls[0][0] as Error).message).toContain(
        "messages.json is JSON but not an object of chats"
      );

      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      store = reopen(store);
      expect(await store.migrate()).toBe(1);
      expect(migratedMeta(store, "migration_failed")).toBeUndefined();
    });

    it.each([
      ["inside the first batch", 10, "m7", 7],
      ["past the first batch", MIGRATION_BATCH + 20, `m${MIGRATION_BATCH + 10}`, MIGRATION_BATCH + 10],
    ])("imports what a file cut off %s holds, then never reads it again", async (_, count, cutAt, whole) => {
      writeTruncatedFile("messages.json", many(count), cutAt);
      let store = open();
      const corrupt = jest.fn();

      expect(await store.migrate({ onCorruptFile: corrupt })).toBe(whole);
      expect(store.stats().messages).toBe(whole);
      expect(corrupt).toHaveBeenCalledTimes(1);
      expect(JSON.parse(migratedMeta(store, "migration_failed") as string).files).toEqual([
        "messages.json",
      ]);

      store = reopen(store);
      const progress = jest.fn();
      expect(await store.migrate({ onProgress: progress, onCorruptFile: corrupt })).toBe(0);
      expect(progress).not.toHaveBeenCalled();
      expect(corrupt).toHaveBeenCalledTimes(1);
    });

    it("reports a corrupt file only once what it held is committed", async () => {
      writeTruncatedFile("messages.json", many(5), "m3");
      let store = open();
      fillDisk(store);
      const corrupt = jest.fn();

      // A big prepared message cannot be written: nothing is committed or reported.
      await expect(
        store.migrate({ prepare: (m) => ({ ...m, text: "x".repeat(20_000) }), onCorruptFile: corrupt })
      ).rejects.toThrow();
      expect(corrupt).not.toHaveBeenCalled();

      freeDisk(store);
      store = reopen(store);
      expect(await store.migrate({ onCorruptFile: corrupt })).toBe(3);
      expect(corrupt).toHaveBeenCalledTimes(1);
    });

    it("still imports the untrimmed copy after a corrupt messages.json", async () => {
      writeTruncatedFile("messages.json", many(5), "m3");
      writeStoreFile("messages.json.untrimmed", { [CHAT_B]: [message("b1", { from: CHAT_B })] });
      const store = open();

      expect(await store.migrate({ onCorruptFile: () => {} })).toBe(4);
      expect(store.get(CHAT_B, "b1")?.id).toBe("b1");
    });

    it("imports a corrupt file again once it is replaced, without duplicates", async () => {
      writeTruncatedFile("messages.json", many(5), "m3");
      let store = open();
      await store.migrate({ onCorruptFile: () => {} });

      writeStoreFile("messages.json", { [CHAT_A]: many(5) });
      utimesSync(join(dir, "messages.json"), new Date(), new Date(Date.now() + 5000));
      store = reopen(store);
      expect(await store.migrate()).toBe(2);
      expect(store.stats()).toEqual({ chats: 1, messages: 5 });
    });

    it("retries, rather than marks, a SyntaxError that is not the file's", async () => {
      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      let store = open();
      const corrupt = jest.fn();

      await expect(
        store.migrate({
          prepare: () => {
            throw new SyntaxError("bad prepare");
          },
          onCorruptFile: corrupt,
        })
      ).rejects.toThrow("bad prepare");
      dbOf(store).prepare("INSERT INTO meta (key, value) VALUES ('migration_progress', '{bad')").run();
      await expect(store.migrate({ onCorruptFile: corrupt })).rejects.toThrow(SyntaxError);
      expect(corrupt).not.toHaveBeenCalled();
      expect(migratedMeta(store, "migrated_json")).toBeUndefined();

      dbOf(store).prepare("DELETE FROM meta WHERE key = 'migration_progress'").run();
      store = reopen(store);
      expect(await store.migrate()).toBe(1);
    });

    it("retries a file it cannot read", async () => {
      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      chmodSync(join(dir, "messages.json"), 0o000);
      let store = open();
      const corrupt = jest.fn();

      try {
        await expect(store.migrate({ onCorruptFile: corrupt })).rejects.toThrow(/EACCES/);
      } finally {
        chmodSync(join(dir, "messages.json"), 0o644);
      }
      expect(corrupt).not.toHaveBeenCalled();
      store = reopen(store);
      expect(await store.migrate()).toBe(1);
    });

    it("imports a file again when it has changed, deduplicated", async () => {
      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      let store = open();
      await store.migrate();

      writeStoreFile("messages.json", { [CHAT_A]: [message("m1"), message("m2")] });
      utimesSync(join(dir, "messages.json"), new Date(), new Date(Date.now() + 5000));
      store = reopen(store);

      expect(await store.migrate()).toBe(1);
      expect(store.stats()).toEqual({ chats: 1, messages: 2 });
    });

    it("commits per batch and resumes where a stopped import left off", async () => {
      writeStoreFile("messages.json", { [CHAT_A]: many(MIGRATION_BATCH + 500) });
      writeStoreFile("messages.json.untrimmed", { [CHAT_B]: many(10, "b").map((m) => ({ ...m, from: CHAT_B })) });
      let store = open();
      const batches: number[] = [];

      // Closed after the first batch, as if the process were killed there.
      await store.migrate({
        onProgress: ({ read }) => {
          batches.push(read);
          store.close();
        },
      });
      expect(batches).toEqual([MIGRATION_BATCH]);

      store = open();
      expect(store.stats().messages).toBe(MIGRATION_BATCH);
      const resumed: number[] = [];
      expect(await store.migrate({ onProgress: ({ read }) => resumed.push(read) })).toBe(510);
      expect(resumed).toEqual([500, 510]);
      expect(store.counts()).toEqual(new Map([[CHAT_A, MIGRATION_BATCH + 500], [CHAT_B, 10]]));
      // Warmed with the newest messages afterwards, not the last imported.
      expect(store.list(CHAT_A).at(-1)!.id).toBe(`m${MIGRATION_BATCH + 499}`);
    });

    it("holds prune back until it is done", async () => {
      writeStoreFile("messages.json", { [CHAT_A]: [message("m1")] });
      const store = open();

      const migration = store.migrate();
      expect(store.migrate()).toBe(migration);
      expect(await store.prune(2000)).toBe(0);
      await migration;

      expect(await store.prune(2000)).toBe(1);
    });

    it("runs at most two imports at a time in one process", async () => {
      const migrating = [0, 1, 2].map((n) => {
        const folder = join(dir, `instance-${n}`);
        writeStoreFile("messages.json", { [CHAT_A]: many(2 * MIGRATION_BATCH) }, folder);
        const store = new SqliteMessageStore({
          dir: folder,
          cacheLimits: { maxMessagesPerChat: 500, maxStoredMessages: 10000 },
        });
        store.open();
        stores.push(store);
        return store;
      });
      let most = 0;

      const imported = await Promise.all(
        migrating.map((store) =>
          store.migrate({ onProgress: () => (most = Math.max(most, runningMigrations())) })
        )
      );

      expect(imported).toEqual([2, 2, 2].map((n) => n * MIGRATION_BATCH));
      expect(most).toBe(2);
      expect(runningMigrations()).toBe(0);
    });
  });

  it("deletes its files on destroy", () => {
    const store = open();
    store.put(message("m1"));
    store.destroy();

    expect(existsSync(store.file)).toBe(false);
    expect(existsSync(`${store.file}-wal`)).toBe(false);
    expect(existsSync(`${store.file}-shm`)).toBe(false);
    expect(open().get(CHAT_A, "m1")).toBeUndefined();
  });

  describe("when the database cannot be written", () => {
    it("still stores the message once and reports one error per episode", () => {
      const store = open();
      store.put(message("m0"));
      fillDisk(store);

      expect(store.put(bulky("m1"))).toBe("inserted");
      expect(store.put(bulky("m2"))).toBe("inserted");
      expect(store.put(bulky("m1"))).toBe("duplicate");
      expect(store.get(CHAT_A, "m1")?.id).toBe("m1");
      expect(store.counts().get(CHAT_A)).toBe(3);

      expect(errors).toHaveLength(1);
      expect(errors[0].code).toBe("MESSAGE_STORE_WRITE_FAILED");
    });

    it("dedups a pending message the cache has already dropped", () => {
      const store = open({ cacheLimits: { maxMessagesPerChat: 1, maxStoredMessages: 10000 } });
      fillDisk(store);
      store.put(bulky("m1"));
      for (let index = 2; index < 6; index++) store.put(bulky(`m${index}`));
      expect(store.list(CHAT_A).map((m) => m.id)).not.toContain("m1");

      expect(store.put(bulky("m1"))).toBe("duplicate");
      expect(store.get(CHAT_A, "m1")?.id).toBe("m1");
    });

    it("pages pending messages after the stored ones", () => {
      const store = open();
      // Same second as the pending ones: only the stored order differs.
      store.put(message("m1"));
      fillDisk(store);
      store.put(bulky("m2"));
      store.put(bulky("m3"));

      const first = store.page(CHAT_A, { limit: 2 });
      expect(first.messages.map((m) => m.id)).toEqual(["m2", "m3"]);
      expect(store.page(CHAT_A, { limit: 2, before: first.nextCursor }).messages.map((m) => m.id))
        .toEqual(["m1"]);
    });

    it("upgrades a pending placeholder", () => {
      const store = open();
      fillDisk(store);
      store.put(placeholder("p1"));
      expect(store.put(bulky("p1"))).toBe("upgraded");
      expect(store.put(placeholder("p1"))).toBe("duplicate");
      expect(store.get(CHAT_A, "p1")?.type).toBe("text");
    });

    it("writes what is pending once the database recovers", () => {
      let store = open();
      fillDisk(store);
      store.put(bulky("m1"));
      store.put(bulky("m2"));

      freeDisk(store);
      expect(store.put(message("m3"))).toBe("inserted");
      store = reopen(store);

      expect(["m1", "m2", "m3"].map((id) => store.get(CHAT_A, id)?.id)).toEqual(["m1", "m2", "m3"]);
      expect(store.counts().get(CHAT_A)).toBe(3);

      // A new failure is a new episode.
      fillDisk(store);
      store.put(bulky("m4"));
      expect(errors).toHaveLength(2);
    });

    it("drops the oldest pending message past the limit, reporting it once", () => {
      let store = open({
        maxPendingWrites: 3,
        cacheLimits: { maxMessagesPerChat: 1, maxStoredMessages: 10000 },
      });
      fillDisk(store);
      for (let index = 1; index <= 5; index++) store.put(bulky(`m${index}`));

      freeDisk(store);
      store.put(message("m6"));
      store = reopen(store);

      expect(["m1", "m2", "m3", "m4", "m5"].map((id) => !!store.get(CHAT_A, id))).toEqual([
        false,
        false,
        true,
        true,
        true,
      ]);
      expect(errors.map((error) => error.code)).toEqual([
        "MESSAGE_STORE_WRITE_FAILED",
        "MESSAGE_STORE_WRITE_FAILED",
      ]);
    });

    it("keeps what a failed transaction had written", () => {
      let store = open();
      store.transaction(() => {
        store.put(message("m1"));
        fillDisk(store);
        store.put(bulky("m2"));
        store.put(message("m3"));
      });
      expect(store.get(CHAT_A, "m1")?.id).toBe("m1");

      freeDisk(store);
      store.put(message("m4"));
      store = reopen(store);

      expect(["m1", "m2", "m3", "m4"].map((id) => store.get(CHAT_A, id)?.id)).toEqual([
        "m1",
        "m2",
        "m3",
        "m4",
      ]);
    });

    it("keeps what a transaction had written when its function throws", () => {
      let store = open();
      expect(() =>
        store.transaction(() => {
          store.put(message("m1"));
          throw new Error("history batch failed");
        })
      ).toThrow("history batch failed");

      store.put(message("m2"));
      store = reopen(store);
      expect(store.get(CHAT_A, "m1")?.id).toBe("m1");
    });
  });

  describe("when an update cannot be written", () => {
    const big = "x".repeat(20_000);
    // What MiawClient changes: a poll's raw message, a message's mentions.
    const vote = (m: MiawMessage): MiawMessage => ({ ...m, raw: { ...m.raw, vote: big } });
    const mention = (m: MiawMessage): MiawMessage => ({
      ...m,
      mentions: Array.from({ length: 1000 }, (_, i) => ({ jid: `${i}@lid`, phone: `62800000${i}` })),
    });

    function payloadInDb(store: SqliteMessageStore, id: string): MiawMessage {
      const row = dbOf(store).prepare("SELECT payload FROM messages WHERE id = ?").get(id);
      return JSON.parse(row!.payload as string) as MiawMessage;
    }

    it.each([
      ["a poll vote", vote],
      ["mentions", mention],
    ])("keeps %s and writes it once the database recovers", (_, change) => {
      let store = open();
      store.put(message("m1"));
      store.put(message("m2"));
      fillDisk(store);

      expect(store.update(CHAT_A, "m1", change)).toBe(true);
      expect(errors).toHaveLength(1);
      expect(payloadInDb(store, "m1")).toEqual(message("m1"));

      freeDisk(store);
      store.put(message("m3"));
      expect(payloadInDb(store, "m1")).toEqual(change(message("m1")));
      store = reopen(store);

      expect(store.get(CHAT_A, "m1")).toEqual(change(message("m1")));
      expect(store.get(CHAT_A, "m2")).toEqual(message("m2"));
      expect(store.counts().get(CHAT_A)).toBe(3);
      expect(store.stats()).toEqual({ chats: 1, messages: 3 });
    });

    it("returns the update from every database read once the cache has dropped it", () => {
      const store = open({ cacheLimits: { maxMessagesPerChat: 1, maxStoredMessages: 10000 } });
      store.put(message("m1"));
      fillDisk(store);
      store.update(CHAT_A, "m1", vote);
      for (let index = 2; index < 6; index++) store.put(message(`m${index}`, { timestamp: 2000 }));
      expect(store.list(CHAT_A).map((m) => m.id)).not.toContain("m1");

      const updated = vote(message("m1"));
      expect(store.get(CHAT_A, "m1")).toEqual(updated);
      expect(store.findMessages({ id: "m1" })).toEqual([{ chatJid: CHAT_A, message: updated }]);
      expect(store.page(CHAT_A, { limit: 5 }).messages[0]).toEqual(updated);
      expect(store.oldest(CHAT_A)).toEqual(updated);
      expect(store.counts().get(CHAT_A)).toBe(5);
    });

    it("keeps an update its transaction rolled back", () => {
      let store = open();
      store.put(message("m1"));
      store.transaction(() => {
        store.update(CHAT_A, "m1", (m) => ({ ...m, raw: { ...m.raw, vote: "yes" } }));
        fillDisk(store);
        store.put(bulky("m2"));
      });

      freeDisk(store);
      store = reopen(store);
      expect(store.get(CHAT_A, "m1")?.raw).toMatchObject({ vote: "yes" });
      expect(store.get(CHAT_A, "m2")?.id).toBe("m2");
      expect(store.counts().get(CHAT_A)).toBe(2);
    });

    it("keeps the newest version of a message inserted and updated in a rolled-back transaction", () => {
      let store = open();
      store.transaction(() => {
        store.put(message("m1"));
        store.update(CHAT_A, "m1", (m) => ({ ...m, raw: { ...m.raw, vote: "yes" } }));
        fillDisk(store);
        store.put(bulky("m2"));
      });

      freeDisk(store);
      store = reopen(store);
      expect(store.get(CHAT_A, "m1")?.raw).toMatchObject({ vote: "yes" });
      expect(store.counts().get(CHAT_A)).toBe(2);
    });

    it("drops the oldest pending update first past the limit", () => {
      let store = open({ maxPendingWrites: 3 });
      for (const id of ["m1", "m2", "m3"]) store.put(message(id));
      fillDisk(store);
      for (const id of ["m1", "m2", "m3"]) store.update(CHAT_A, id, vote);
      store.put(bulky("m4"));

      freeDisk(store);
      store = reopen(store);
      expect(store.get(CHAT_A, "m1")).toEqual(message("m1"));
      expect(store.get(CHAT_A, "m2")).toEqual(vote(message("m2")));
      expect(store.get(CHAT_A, "m3")).toEqual(vote(message("m3")));
      expect(store.get(CHAT_A, "m4")?.id).toBe("m4");
      expect(errors).toHaveLength(2);
    });

    it("reports one error until every pending update is written", () => {
      const store = open();
      for (const id of ["m1", "m2", "m3"]) store.put(message(id));
      fillDisk(store);
      store.update(CHAT_A, "m1", vote);
      // Same size: written in place, so it succeeds while the disk is full.
      store.update(CHAT_A, "m2", (m) => ({ ...m, text: "text m9" }));
      expect(payloadInDb(store, "m2").text).toBe("text m9");
      store.update(CHAT_A, "m3", vote);
      expect(errors).toHaveLength(1);
    });

    it("does not keep an update that changes a placeholder or the time", () => {
      let store = open();
      store.put(placeholder("p1"));
      store.put(message("m1"));
      fillDisk(store);
      store.update(CHAT_A, "p1", (m) => ({ ...m, type: "text", text: big }));
      store.update(CHAT_A, "m1", (m) => ({ ...vote(m), timestamp: 3000 }));

      freeDisk(store);
      store = reopen(store);
      expect(store.get(CHAT_A, "p1")).toEqual(placeholder("p1"));
      expect(store.get(CHAT_A, "m1")).toEqual(message("m1"));
    });

    it("prunes a pending update with its message", async () => {
      const store = open();
      store.put(message("m1"));
      fillDisk(store);
      store.update(CHAT_A, "m1", vote);

      await store.prune(2000);
      expect(store.get(CHAT_A, "m1")).toBeUndefined();
      expect(store.findMessages({ id: "m1" })).toEqual([]);
    });
  });
});
