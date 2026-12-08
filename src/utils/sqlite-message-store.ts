/**
 * The message store kept in SQLite: one `messages.db` per instance, the
 * source of truth, with the bounded in-memory store in front of it as a hot
 * cache. Writes go to the database first, then to the cache; reads try the
 * cache first.
 *
 * `node:sqlite` is loaded only when this store is opened, so the `memory`
 * store needs neither Node 22 nor prints its experimental warning.
 *
 * When a write fails (disk full, I/O error) the message still counts as
 * stored: it goes to the cache and to a pending list that the cache cannot
 * evict, which dedup also checks and which is written at the next put that
 * reaches the database. A failed update that leaves the message where it was
 * (same time, same placeholder state) is kept the same way, in its own list
 * that only ever replaces a row.
 *
 *   put(message)
 *     ├─ pending writes? → write them first (one transaction)
 *     ├─ id pending      → dedup against the pending message
 *     ├─ dedup in DB     → duplicate: done
 *     ├─ write to DB     → cache → inserted | upgraded
 *     └─ DB throws       → cache + pending (≤ maxPendingWrites, oldest dropped)
 *                          + onError once per failure episode
 */
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { MiawMessage } from "../types/index.js";
import {
  MemoryMessageStore,
  type MemoryMessageStoreLimits,
} from "./memory-message-store.js";
import {
  decodeCursor,
  encodeCursor,
  isBefore,
  isPlaceholderMessage,
  readMessageStoreFileAsync,
  MessageStoreError,
  MessageStoreUnavailableError,
  timestampOf,
  type MessagePage,
  type MessagePosition,
  type MessageStore,
  type MessageStoreFilePosition,
  type PageOptions,
  type PutResult,
  type StoredMessageMatch,
} from "./message-store.js";

/** First Node release with `node:sqlite` available without a flag. */
export const SQLITE_MIN_NODE_VERSION = "22.13.0";
export const MESSAGES_DB_FILE = "messages.db";
const SCHEMA_VERSION = 1;
const DEFAULT_MAX_PENDING_WRITES = 10_000;
/** Rows one prune statement deletes, so a big prune never blocks for long. */
const PRUNE_CHUNK = 5000;
/**
 * The memory store's files, imported in this order: what `messages.json`
 * holds wins over the same message in the copy kept before its first trim.
 */
export const MIGRATION_FILES = ["messages.json", "messages.json.untrimmed"] as const;
/** Messages imported per transaction. */
export const MIGRATION_BATCH = 1000;
/** Instances of one process that import their files at the same time. */
export const MAX_CONCURRENT_MIGRATIONS = 2;

let runningMigrationCount = 0;
const waitingMigrations: (() => void)[] = [];

/** How many stores of this process are importing their files right now. */
export function runningMigrations(): number {
  return runningMigrationCount;
}

async function acquireMigrationSlot(): Promise<() => void> {
  if (runningMigrationCount >= MAX_CONCURRENT_MIGRATIONS) {
    await new Promise<void>((resolve) => waitingMigrations.push(resolve));
  } else {
    runningMigrationCount++;
  }
  // A released slot passes straight to the next waiting migration.
  return () => {
    const next = waitingMigrations.shift();
    if (next) next();
    else runningMigrationCount--;
  };
}

/** Size and mtime of each memory-store file, `null` when missing. */
type MigrationSignature = Record<string, { size: number; mtimeMs: number } | null>;

/** How far an import has come: files before `file` are done. */
interface MigrationProgress {
  signature: string;
  file: number;
  from?: MessageStoreFilePosition;
  /** Files found corrupt so far: imported up to the damage, not read again */
  corrupt?: string[];
}

/** A memory-store file that is not a valid store: retrying cannot fix it. */
export class CorruptStoreFileError extends Error {
  constructor(
    readonly file: string,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(`${file} ${message}`, options);
    this.name = "CorruptStoreFileError";
  }
}

export interface MigrationOptions {
  /** Applied to each message before it is stored */
  prepare?: (message: MiawMessage) => MiawMessage;
  /** Called after each committed batch, with the totals of this run */
  onProgress?: (progress: { read: number; imported: number }) => void;
  /**
   * Called once for a file that is not a valid store. The messages before
   * the damage are imported and the file is not read again until it changes.
   */
  onCorruptFile?: (error: CorruptStoreFileError) => void;
}

export interface SqliteMessageStoreOptions {
  /** Folder of the instance; the database is `messages.db` in it */
  dir: string;
  /** Limits of the in-memory cache in front of the database */
  cacheLimits: MemoryMessageStoreLimits;
  /** SQLite page cache, in KiB */
  cacheSizeKb?: number;
  /** Messages kept for a later write while the database cannot be written */
  maxPendingWrites?: number;
  /**
   * Called when writes start failing, and when pending writes start being
   * dropped; at most once each until a write succeeds again.
   */
  onError?: (error: MessageStoreError) => void;
}

/** Whether this Node version can open a `sqlite` message store. */
export function isSqliteSupported(nodeVersion = process.versions.node): boolean {
  const [major, minor] = nodeVersion.split(".").map(Number);
  const [minMajor, minMinor] = SQLITE_MIN_NODE_VERSION.split(".").map(Number);
  return major > minMajor || (major === minMajor && minor >= minMinor);
}

function loadSqlite(): typeof import("node:sqlite") {
  if (!isSqliteSupported()) {
    throw new MessageStoreUnavailableError(
      `The sqlite message store needs Node.js >= ${SQLITE_MIN_NODE_VERSION} (running ${process.versions.node})`
    );
  }
  return process.getBuiltinModule("node:sqlite");
}

const SCHEMA = `
CREATE TABLE messages (
  seq INTEGER PRIMARY KEY,
  chat_jid TEXT NOT NULL,
  id TEXT NOT NULL,
  from_me INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  placeholder INTEGER NOT NULL,
  payload TEXT NOT NULL
);
CREATE UNIQUE INDEX messages_chat_id ON messages (chat_jid, id) WHERE id <> '';
CREATE INDEX messages_chat_ts ON messages (chat_jid, ts, seq);
CREATE INDEX messages_id ON messages (id);
CREATE INDEX messages_ts ON messages (ts);

CREATE TABLE chat_counts (
  chat_jid TEXT PRIMARY KEY,
  total INTEGER NOT NULL,
  visible INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TRIGGER messages_counts_insert AFTER INSERT ON messages BEGIN
  INSERT INTO chat_counts (chat_jid, total, visible)
    VALUES (new.chat_jid, 1, 1 - new.placeholder)
    ON CONFLICT (chat_jid) DO UPDATE
      SET total = total + 1, visible = visible + 1 - new.placeholder;
END;
CREATE TRIGGER messages_counts_delete AFTER DELETE ON messages BEGIN
  UPDATE chat_counts SET total = total - 1, visible = visible - 1 + old.placeholder
    WHERE chat_jid = old.chat_jid;
  DELETE FROM chat_counts WHERE chat_jid = old.chat_jid AND total <= 0;
END;
CREATE TRIGGER messages_counts_update AFTER UPDATE OF placeholder ON messages
  WHEN old.placeholder <> new.placeholder BEGIN
  UPDATE chat_counts SET visible = visible + old.placeholder - new.placeholder
    WHERE chat_jid = new.chat_jid;
END;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;
`;

type Statements = ReturnType<typeof prepareStatements>;

function prepareStatements(db: DatabaseSync) {
  return {
    placeholderOf: db.prepare(
      "SELECT placeholder FROM messages WHERE chat_jid = ? AND id = ?"
    ),
    insert: db.prepare(
      "INSERT INTO messages (chat_jid, id, from_me, ts, placeholder, payload) VALUES (?, ?, ?, ?, ?, ?)"
    ),
    replace: db.prepare(
      "UPDATE messages SET from_me = ?, ts = ?, placeholder = ?, payload = ? WHERE chat_jid = ? AND id = ?"
    ),
    get: db.prepare("SELECT payload FROM messages WHERE chat_jid = ? AND id = ?"),
    byId: db.prepare("SELECT chat_jid, payload FROM messages WHERE id = ? ORDER BY seq"),
    oldest: db.prepare(
      "SELECT ts, payload FROM messages WHERE chat_jid = ? ORDER BY ts, seq LIMIT 1"
    ),
    newest: db.prepare(
      "SELECT ts, payload FROM messages WHERE chat_jid = ? ORDER BY ts DESC, seq DESC LIMIT 1"
    ),
    page: db.prepare(
      `SELECT seq, ts, payload FROM messages
        WHERE chat_jid = ? AND placeholder = 0 AND (ts < ? OR (ts = ? AND seq < ?))
        ORDER BY ts DESC, seq DESC LIMIT ?`
    ),
    // Each chat by its newest row, newest chat first.
    warmChats: db.prepare(
      `SELECT c.chat_jid, m.ts, m.seq FROM chat_counts c JOIN messages m ON m.seq = (
         SELECT seq FROM messages WHERE chat_jid = c.chat_jid
          ORDER BY ts DESC, seq DESC LIMIT 1)
       ORDER BY m.ts DESC, m.seq DESC`
    ),
    // A chat's newest rows after (ts, seq), read from the (chat_jid, ts, seq) index alone.
    warmChat: db.prepare(
      `SELECT ts, seq FROM messages INDEXED BY messages_chat_ts
        WHERE chat_jid = ? AND (ts > ? OR (ts = ? AND seq > ?))
        ORDER BY ts DESC, seq DESC LIMIT ?`
    ),
    payloadOf: db.prepare("SELECT payload FROM messages WHERE seq = ?"),
    // A message without an id is the same message only when all of it is.
    sameWithoutId: db.prepare(
      "SELECT 1 FROM messages WHERE chat_jid = ? AND id = '' AND ts = ? AND payload = ? LIMIT 1"
    ),
    getMeta: db.prepare("SELECT value FROM meta WHERE key = ?"),
    setMeta: db.prepare(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value"
    ),
    deleteMeta: db.prepare("DELETE FROM meta WHERE key = ?"),
    prune: db.prepare(
      "DELETE FROM messages WHERE seq IN (SELECT seq FROM messages WHERE ts < ? LIMIT ?)"
    ),
    counts: db.prepare("SELECT chat_jid, visible FROM chat_counts"),
    stats: db.prepare("SELECT count(*) AS chats, total(total) AS messages FROM chat_counts"),
  };
}

/** A write to keep for later: a put, or an update kept as `pendingUpdates`. */
interface PendingWrite {
  message: MiawMessage;
  update: boolean;
}

function parse(payload: unknown): MiawMessage {
  return JSON.parse(payload as string) as MiawMessage;
}

export class SqliteMessageStore implements MessageStore {
  readonly file: string;
  private db: DatabaseSync | undefined;
  private statements: Statements | undefined;
  private readonly cache: MemoryMessageStore;
  // Messages that are stored as far as the caller knows but not yet in the
  // database, by `pendingKey`, oldest first.
  private pending: Map<string, MiawMessage> = new Map();
  private pendingWithoutId = 0;
  // Updates of messages in the database not yet written, by `keyOf`, oldest
  // first. Only updates that keep the row's time and placeholder state, so
  // counts and order need no correction for them.
  private pendingUpdates: Map<string, MiawMessage> = new Map();
  // Written inside the running transaction: pending again if it rolls back.
  private transactionWrites: PendingWrite[] | undefined;
  private failing = false;
  private droppingReported = false;
  // Set while messages.json is imported: retention waits for it.
  private migrating = false;
  private migration: Promise<number> | undefined;

  constructor(private readonly options: SqliteMessageStoreOptions) {
    this.file = path.join(options.dir, MESSAGES_DB_FILE);
    this.cache = new MemoryMessageStore(options.cacheLimits);
  }

  /**
   * Open the database, creating the folder and the schema when missing.
   * Opening an open store does nothing.
   * @throws MessageStoreUnavailableError when it cannot be opened
   */
  open(): void {
    if (this.db) return;
    const sqlite = loadSqlite();

    let db: DatabaseSync | undefined;
    try {
      fs.mkdirSync(this.options.dir, { recursive: true });
      db = new sqlite.DatabaseSync(this.file);
      // Only takes effect before the first table is created.
      db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA synchronous = NORMAL");
      db.exec("PRAGMA mmap_size = 0");
      if (this.options.cacheSizeKb !== undefined) {
        db.exec(`PRAGMA cache_size = ${-Math.abs(Math.trunc(this.options.cacheSizeKb))}`);
      }

      const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
        user_version: number;
      };
      if (version > SCHEMA_VERSION) {
        throw new Error(`schema version ${version} is newer than ${SCHEMA_VERSION}`);
      }
      if (version < SCHEMA_VERSION) {
        db.exec("BEGIN");
        db.exec(SCHEMA);
        db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
        db.exec("COMMIT");
      }
      this.statements = prepareStatements(db);
      this.warm(this.statements);
    } catch (error) {
      try {
        db?.close();
      } catch {
        // Already failing; the open error is the one to report.
      }
      this.statements = undefined;
      this.cache.clear();
      throw new MessageStoreUnavailableError(
        `Cannot open message store ${this.file}: ${(error as Error).message}`,
        { cause: error }
      );
    }
    this.db = db;
  }

  put(message: MiawMessage): PutResult {
    const statements = this.statements;
    if (!statements) return "duplicate";
    this.writePending();

    const key = this.pendingKey(message);
    if (key && this.pending.has(key)) return this.putPending(key, message);

    let result: PutResult;
    try {
      result = this.dedup(statements, message);
    } catch (error) {
      // Dedup against the cache, as when there is no database.
      result = this.cache.put(message);
      if (result !== "duplicate") this.writeFailed(error, [{ message, update: false }]);
      return result;
    }
    if (result === "duplicate") return result;

    try {
      this.write(statements, message, result);
      this.writeSucceeded();
    } catch (error) {
      this.writeFailed(error, [{ message, update: false }]);
    }
    this.cache.put(message);
    return result;
  }

  get(chatJid: string, id: string): MiawMessage | undefined {
    if (!this.statements || !id) return undefined;
    const key = this.keyOf(chatJid, id);
    const cached = this.cache.get(chatJid, id) ?? this.pending.get(key);
    if (cached) return cached;
    const row = this.statements.get.get(chatJid, id);
    return row ? (this.pendingUpdates.get(key) ?? parse(row.payload)) : undefined;
  }

  findMessages(query: { id: string; fromMe?: boolean }): StoredMessageMatch[] {
    if (!this.statements || !query.id) return [];
    const byChat = new Map<string, MiawMessage>();
    for (const row of this.statements.byId.all(query.id)) {
      byChat.set(row.chat_jid as string, parse(row.payload));
    }
    for (const message of this.pendingUpdates.values()) {
      if (message.id === query.id && byChat.has(message.from)) byChat.set(message.from, message);
    }
    for (const message of this.pending.values()) {
      if (message.id === query.id) byChat.set(message.from, message);
    }

    const matches: StoredMessageMatch[] = [];
    for (const [chatJid, message] of byChat) {
      if (query.fromMe === undefined || message.fromMe === query.fromMe) {
        matches.push({ chatJid, message });
      }
    }
    return matches;
  }

  update(chatJid: string, id: string, fn: (message: MiawMessage) => MiawMessage): boolean {
    const statements = this.statements;
    const current = this.get(chatJid, id);
    if (!statements || !current) return false;

    const next = fn(current);
    const key = this.keyOf(chatJid, id);
    if (this.pending.has(key)) {
      this.pending.set(key, next);
    } else {
      // Kept for later only when it moves nothing: same row, time and placeholder state.
      const update =
        next.from === current.from &&
        next.id === current.id &&
        timestampOf(next) === timestampOf(current) &&
        isPlaceholderMessage(next) === isPlaceholderMessage(current);
      try {
        this.write(statements, next, "upgraded", update);
        this.writeSucceeded();
      } catch (error) {
        this.writeFailed(error, update ? [{ message: next, update }] : []);
      }
    }
    if (!this.cache.update(chatJid, id, () => next)) this.cache.put(next);
    return true;
  }

  /** The cached messages of a chat that are not placeholders, in stored order. */
  list(chatJid: string): MiawMessage[] {
    return this.cache.list(chatJid);
  }

  /**
   * Pending messages come after every row of the database, as they will
   * when they are written.
   */
  page(chatJid: string, { limit, before }: PageOptions): MessagePage {
    const cursor = before === undefined ? undefined : decodeCursor(before);
    if (!this.statements) return { messages: [] };

    const max = Number.MAX_SAFE_INTEGER;
    const { ts, seq } = cursor ?? { ts: max, seq: max };
    const rows: { message: MiawMessage; at: MessagePosition }[] = this.statements.page
      .all(chatJid, ts, ts, seq, limit + 1)
      .map((row) => ({
        message: this.withPendingUpdate(parse(row.payload)),
        at: { ts: Number(row.ts), seq: Number(row.seq) },
      }));

    let pendingSeq = max - this.pending.size;
    for (const message of this.pending.values()) {
      const at = { ts: timestampOf(message), seq: pendingSeq++ };
      if (message.from !== chatJid || isPlaceholderMessage(message)) continue;
      if (!cursor || isBefore(at, cursor)) rows.push({ message, at });
    }
    rows.sort((a, b) => b.at.ts - a.at.ts || b.at.seq - a.at.seq);

    const page = rows.slice(0, limit).reverse();
    const messages = page.map(({ message }) => message);
    return rows.length > limit ? { messages, nextCursor: encodeCursor(page[0].at) } : { messages };
  }

  hold(chatJid: string): void {
    this.cache.hold(chatJid);
  }

  oldest(chatJid: string): MiawMessage | undefined {
    return this.edge(chatJid, "oldest");
  }

  newest(chatJid: string): MiawMessage | undefined {
    return this.edge(chatJid, "newest");
  }

  counts(): Map<string, number> {
    const counts = new Map<string, number>();
    if (!this.statements) return counts;
    for (const row of this.statements.counts.all()) {
      counts.set(row.chat_jid as string, Number(row.visible));
    }
    // A pending message is new to the database or replaces a placeholder.
    for (const message of this.pending.values()) {
      const visible = isPlaceholderMessage(message) ? 0 : 1;
      counts.set(message.from, (counts.get(message.from) ?? 0) + visible);
    }
    return counts;
  }

  stats(): { chats: number; messages: number } {
    if (!this.statements) return { chats: 0, messages: 0 };
    const row = this.statements.stats.get() as { chats: number; messages: number };
    return { chats: Number(row.chats), messages: Number(row.messages) + this.pending.size };
  }

  /**
   * Delete in chunks of PRUNE_CHUNK, yielding to the event loop between
   * them, then give the freed pages back to the file. The cache and the
   * pending writes are pruned at once, so no read returns what is going.
   * Stops when the store closes; a failure is reported, not thrown.
   */
  async prune(before: number): Promise<number> {
    const statements = this.statements;
    if (!statements || this.migrating) return 0;

    // Synchronous: the first chunk is deleted before prune() returns.
    void this.cache.prune(before);
    for (const queue of [this.pending, this.pendingUpdates]) {
      for (const [key, message] of queue) {
        if (timestampOf(message) < before) queue.delete(key);
      }
    }

    let pruned = 0;
    try {
      for (;;) {
        const { changes } = statements.prune.run(before, PRUNE_CHUNK);
        pruned += Number(changes);
        if (Number(changes) < PRUNE_CHUNK) break;
        await new Promise((resolve) => setImmediate(resolve));
        if (this.statements !== statements) return pruned;
      }
      this.db?.exec("PRAGMA incremental_vacuum");
    } catch (error) {
      this.reportFailure(error);
    }
    return pruned;
  }

  /**
   * Run `fn` in one database transaction. A write that fails inside it rolls
   * the transaction back; what it had written becomes pending, and the rest
   * of `fn` writes outside a transaction.
   */
  transaction<T>(fn: () => T): T {
    const db = this.db;
    if (!db || this.transactionWrites) return fn();

    try {
      db.exec("BEGIN");
    } catch (error) {
      this.reportFailure(error);
      return fn();
    }
    this.transactionWrites = [];

    let result: T;
    try {
      result = fn();
    } catch (error) {
      this.rollback(undefined);
      throw error;
    }

    if (this.transactionWrites) {
      try {
        db.exec("COMMIT");
        this.transactionWrites = undefined;
      } catch (error) {
        this.rollback(error);
      }
    }
    return result;
  }

  /**
   * Import the memory store's files (MIGRATION_FILES) into the database:
   * the union of both, deduplicated, a placeholder replaced by the real
   * message. Each batch of MIGRATION_BATCH messages is one transaction that
   * also records how far the import has come, so an import that is killed
   * resumes there. The files are left as they are; a file that changed since
   * it was imported (size or mtime) is imported again.
   *
   * At most MAX_CONCURRENT_MIGRATIONS stores of a process import at a time;
   * prune does nothing until this is done. Closing the store stops it after
   * the running batch. Calling it while it runs returns the same promise.
   * @returns How many messages were inserted or replaced a placeholder
   * A file that is not a valid store is imported up to the
   * damage, passed to `onCorruptFile`, and counted as imported.
   * @throws When a file cannot be read or a batch cannot be written; the
   *   batches before it stay imported
   */
  migrate(options: MigrationOptions = {}): Promise<number> {
    this.migration ??= this.runMigration(options).finally(() => {
      this.migration = undefined;
    });
    return this.migration;
  }

  private async runMigration(options: MigrationOptions): Promise<number> {
    const statements = this.statements;
    if (!statements) return 0;
    const isOpen = () => this.statements === statements;

    const signature: MigrationSignature = {};
    for (const name of MIGRATION_FILES) {
      const stat = fs.statSync(path.join(this.options.dir, name), { throwIfNoEntry: false });
      signature[name] = stat ? { size: stat.size, mtimeMs: stat.mtimeMs } : null;
    }
    const signatureText = JSON.stringify(signature);
    if (Object.values(signature).every((file) => file === null)) return 0;
    if (statements.getMeta.get("migrated_json")?.value === signatureText) return 0;

    this.migrating = true;
    let release: (() => void) | undefined;
    try {
      release = await acquireMigrationSlot();
      if (!isOpen()) return 0;

      const saved = statements.getMeta.get("migration_progress")?.value;
      let progress = saved ? (JSON.parse(saved as string) as MigrationProgress) : undefined;
      if (progress?.signature !== signatureText) progress = { signature: signatureText, file: 0 };

      let read = 0;
      let imported = 0;
      const corrupt = progress.corrupt ?? [];
      const commit = (batch: MiawMessage[], next: Pick<MigrationProgress, "file" | "from">) => {
        imported += this.importBatch(statements, batch, {
          signature: signatureText,
          ...next,
          ...(corrupt.length > 0 && { corrupt }),
        });
        read += batch.length;
        options.onProgress?.({ read, imported });
      };

      for (let file = progress.file; file < MIGRATION_FILES.length; file++) {
        if (!signature[MIGRATION_FILES[file]]) continue;
        const name = MIGRATION_FILES[file];
        let batch: MiawMessage[] = [];
        // Thrown by onMessage, so not the file's: a SyntaxError of it is retried.
        let handlerError: unknown;
        let damage: CorruptStoreFileError | undefined;
        try {
          const isStoreFile = await readMessageStoreFileAsync(
            path.join(this.options.dir, name),
            {
              onMessage: (value, chatJid, next) => {
                try {
                  if (!isOpen() || !value || typeof value !== "object") return;
                  let message = value as MiawMessage;
                  // Stored under the chat it was read from, as the memory store serves it.
                  if (message.from !== chatJid) message = { ...message, from: chatJid };
                  batch.push(options.prepare ? options.prepare(message) : message);
                  if (batch.length >= MIGRATION_BATCH) {
                    commit(batch, { file, from: next });
                    batch = [];
                  }
                } catch (error) {
                  handlerError = error;
                  throw error;
                }
              },
            },
            { from: file === progress.file ? progress.from : undefined, stopped: () => !isOpen() }
          );
          if (!isStoreFile) damage = new CorruptStoreFileError(name, "is JSON but not an object of chats");
        } catch (error) {
          // An I/O error, or a failure of this import: the next connect retries.
          if (error === handlerError || !(error instanceof SyntaxError)) throw error;
          damage = new CorruptStoreFileError(name, `is not valid JSON: ${error.message}`, {
            cause: error,
          });
        }
        if (!isOpen()) return imported;
        // The messages read before the damage go in with the mark, then it is reported.
        if (damage) corrupt.push(name);
        commit(batch, { file: file + 1 });
        if (damage) options.onCorruptFile?.(damage);
      }

      this.transaction(() => {
        statements.setMeta.run("migrated_json", signatureText);
        statements.deleteMeta.run("migration_progress");
        if (corrupt.length > 0) {
          statements.setMeta.run(
            "migration_failed",
            JSON.stringify({ signature: signatureText, files: corrupt })
          );
        } else {
          statements.deleteMeta.run("migration_failed");
        }
      });
      // The cache holds what was imported last, not the newest messages.
      this.cache.clear();
      this.warm(statements);
      return imported;
    } finally {
      this.migrating = false;
      release?.();
    }
  }

  /** Store a batch of imported messages and the progress after it, in one transaction. */
  private importBatch(
    statements: Statements,
    messages: MiawMessage[],
    progress: MigrationProgress
  ): number {
    const db = this.db!;
    let imported = 0;
    db.exec("BEGIN");
    try {
      for (const message of messages) {
        let result = this.dedup(statements, message);
        if (
          !message.id &&
          statements.sameWithoutId.get(message.from, timestampOf(message), JSON.stringify(message))
        ) {
          result = "duplicate";
        }
        if (result === "duplicate") continue;
        this.write(statements, message, result);
        imported++;
      }
      statements.setMeta.run("migration_progress", JSON.stringify(progress));
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // SQLite may have rolled back already.
      }
      throw error;
    }
    return imported;
  }

  /** Write what is pending if it can be written, then close the database. */
  close(): void {
    if (!this.db) return;
    this.writePending();
    this.shutDown();
  }

  /** Close the database and delete its files. */
  destroy(): void {
    if (this.db) this.shutDown();
    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(this.file + suffix, { force: true });
    }
  }

  private shutDown(): void {
    try {
      this.db?.close();
    } finally {
      this.db = undefined;
      this.statements = undefined;
      this.transactionWrites = undefined;
      this.pending.clear();
      this.pendingUpdates.clear();
      this.cache.clear();
      this.failing = false;
      this.droppingReported = false;
    }
  }

  /** Fill the cache with what the memory store would have loaded from its file. */
  private warm(statements: Statements): void {
    const { maxMessagesPerChat, maxStoredMessages } = this.options.cacheLimits;
    const perChat = maxMessagesPerChat > 0 ? maxMessagesPerChat : Number.MAX_SAFE_INTEGER;
    const limit = maxStoredMessages > 0 ? maxStoredMessages : Infinity;
    type Kept = { chatJid: string; ts: number; seq: number };
    const newestFirst = (a: Kept, b: Kept) => b.ts - a.ts || b.seq - a.seq;

    // Once `limit` rows are kept, a row no newer than the oldest of them
    // cannot be kept: chats, and rows of a chat, stop there.
    let kept: Kept[] = [];
    let floor = { ts: Number.MIN_SAFE_INTEGER, seq: 0 };
    // Sorting is the cost: trim when the limit is first reached, then at twice it.
    let trimAt = limit;
    const keepNewest = () => {
      kept.sort(newestFirst);
      if (kept.length < limit) return;
      kept = kept.slice(0, limit);
      floor = kept[kept.length - 1];
      trimAt = 2 * limit;
    };

    for (const chat of statements.warmChats.all()) {
      const ts = Number(chat.ts);
      const seq = Number(chat.seq);
      if (ts < floor.ts || (ts === floor.ts && seq <= floor.seq)) break;
      const chatJid = chat.chat_jid as string;
      for (const row of statements.warmChat.all(chatJid, floor.ts, floor.ts, floor.seq, perChat)) {
        kept.push({ chatJid, ts: Number(row.ts), seq: Number(row.seq) });
      }
      if (kept.length >= trimAt) keepNewest();
    }
    keepNewest();

    const chats = new Map<string, MiawMessage[]>();
    for (let i = kept.length - 1; i >= 0; i--) {
      const { chatJid, seq } = kept[i];
      let bucket = chats.get(chatJid);
      if (!bucket) chats.set(chatJid, (bucket = []));
      bucket.push(parse(statements.payloadOf.get(seq)!.payload));
    }
    this.cache.load(chats);
  }

  /** Whether a message is new, replaces a stored placeholder, or is already stored. */
  private dedup(statements: Statements, message: MiawMessage): PutResult {
    if (!message.id) return "inserted";
    const row = statements.placeholderOf.get(message.from, message.id);
    if (!row) return "inserted";
    return row.placeholder === 1 && !isPlaceholderMessage(message) ? "upgraded" : "duplicate";
  }

  private write(statements: Statements, message: MiawMessage, result: PutResult, update = false): void {
    const fromMe = message.fromMe ? 1 : 0;
    const ts = timestampOf(message);
    const placeholder = isPlaceholderMessage(message) ? 1 : 0;
    const payload = JSON.stringify(message);
    if (result === "inserted") {
      statements.insert.run(message.from, message.id ?? "", fromMe, ts, placeholder, payload);
    } else {
      statements.replace.run(fromMe, ts, placeholder, payload, message.from, message.id);
    }
    // Written now: a pending update of it is older.
    if (message.id) this.pendingUpdates.delete(this.keyOf(message.from, message.id));
    this.transactionWrites?.push({ message, update });
  }

  /**
   * Write every pending message, then every pending update; they stay
   * pending when that fails.
   */
  private writePending(): void {
    const statements = this.statements;
    if (!statements || (this.pending.size === 0 && this.pendingUpdates.size === 0)) return;
    const messages = [...this.pending.values()];
    const updates = [...this.pendingUpdates.values()];

    try {
      this.transaction(() => {
        for (const message of messages) {
          const result = this.dedup(statements, message);
          if (result !== "duplicate") this.write(statements, message, result);
        }
        // An update replaces the row only: one pruned meanwhile stays gone.
        for (const message of updates) this.write(statements, message, "upgraded", true);
        // Inside a running transaction they are pending again if it rolls back.
        this.pending.clear();
        this.pendingUpdates.clear();
      });
    } catch (error) {
      this.writeFailed(error, []);
      return;
    }
    this.writeSucceeded();
  }

  private putPending(key: string, message: MiawMessage): PutResult {
    const pending = this.pending.get(key)!;
    if (!isPlaceholderMessage(pending) || isPlaceholderMessage(message)) return "duplicate";
    this.pending.set(key, message);
    this.cache.put(message);
    return "upgraded";
  }

  private rollback(error: unknown): void {
    const written = this.transactionWrites ?? [];
    this.transactionWrites = undefined;
    try {
      this.db?.exec("ROLLBACK");
    } catch {
      // SQLite may have rolled back already.
    }
    if (written.length > 0 || error) this.writeFailed(error, written);
  }

  private writeFailed(error: unknown, writes: PendingWrite[]): void {
    if (this.transactionWrites) {
      // The transaction cannot commit now: undo it, so its writes and these
      // become pending, and the rest of it writes outside a transaction.
      const written = this.transactionWrites;
      this.transactionWrites = undefined;
      try {
        this.db?.exec("ROLLBACK");
      } catch {
        // SQLite may have rolled back already.
      }
      writes = [...written, ...writes];
    }

    // In the order they were written: an update of a pending message replaces it.
    for (const { message, update } of writes) {
      const key = this.pendingKey(message) ?? `\u0001${this.pendingWithoutId++}`;
      if (update && this.pending.has(key)) {
        this.pending.set(key, message);
      } else if (update) {
        this.pendingUpdates.delete(key);
        this.pendingUpdates.set(key, message);
      } else if (!this.pending.has(key)) {
        this.pending.set(key, message);
        this.pendingUpdates.delete(key);
      }
    }
    // Updates go first: the database still has an older version of each.
    const max = this.options.maxPendingWrites ?? DEFAULT_MAX_PENDING_WRITES;
    let dropped = 0;
    for (const queue of [this.pendingUpdates, this.pending]) {
      for (const key of queue.keys()) {
        if (this.pending.size + this.pendingUpdates.size <= max) break;
        queue.delete(key);
        dropped++;
      }
    }

    if (error) this.reportFailure(error);
    if (dropped > 0 && !this.droppingReported) {
      this.droppingReported = true;
      this.options.onError?.(
        new MessageStoreError(
          "MESSAGE_STORE_WRITE_FAILED",
          `Message store ${this.file} cannot be written: dropping the oldest of ${max} pending messages`
        )
      );
    }
  }

  private reportFailure(error: unknown): void {
    if (this.failing) return;
    this.failing = true;
    this.options.onError?.(
      new MessageStoreError(
        "MESSAGE_STORE_WRITE_FAILED",
        `Message store ${this.file} cannot be written: ${(error as Error)?.message ?? error}`,
        { cause: error }
      )
    );
  }

  private writeSucceeded(): void {
    if (this.pending.size > 0 || this.pendingUpdates.size > 0) return;
    this.failing = false;
    this.droppingReported = false;
  }

  private edge(chatJid: string, which: "oldest" | "newest"): MiawMessage | undefined {
    if (!this.statements) return undefined;
    const row = this.statements[which].get(chatJid);
    let edge = row ? this.withPendingUpdate(parse(row.payload)) : undefined;
    let edgeTimestamp = row ? Number(row.ts) : which === "oldest" ? Infinity : -Infinity;

    // Pending messages count as stored after everything in the database.
    for (const message of this.pending.values()) {
      if (message.from !== chatJid) continue;
      const timestamp = timestampOf(message);
      if (which === "oldest" ? timestamp < edgeTimestamp : timestamp >= edgeTimestamp) {
        edge = message;
        edgeTimestamp = timestamp;
      }
    }
    return edge;
  }

  /** A message read from the database, or its pending update. */
  private withPendingUpdate(message: MiawMessage): MiawMessage {
    if (this.pendingUpdates.size === 0 || !message.id) return message;
    return this.pendingUpdates.get(this.keyOf(message.from, message.id)) ?? message;
  }

  private keyOf(chatJid: string, id: string): string {
    return `${chatJid}\u0000${id}`;
  }

  private pendingKey(message: MiawMessage): string | undefined {
    return message.id ? this.keyOf(message.from, message.id) : undefined;
  }
}
