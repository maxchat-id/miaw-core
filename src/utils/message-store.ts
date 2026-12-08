/**
 * Helpers that keep the message store bounded: which messages stay when a
 * chat or an instance is over its limit, what is not worth storing, and a
 * reader for the store file that never holds the whole file in memory.
 */
import fs from "node:fs";
import type { MiawMessage } from "../types/index.js";

const POLL_CREATION_PREFIX = "pollCreationMessage";
const THUMBNAIL_KEYS = new Set(["jpegThumbnail", "pngThumbnail", "thumbnail"]);
/** Deep enough for a view-once media message quoted inside another one. */
const THUMBNAIL_SEARCH_DEPTH = 12;

export type PutResult = "inserted" | "upgraded" | "duplicate";

/** One page of a chat's messages: oldest first, `nextCursor` while older ones are left. */
export interface MessagePage {
  messages: MiawMessage[];
  /** Pass as `before` for the page of older messages */
  nextCursor?: string;
}

export interface PageOptions {
  /** Messages per page */
  limit: number;
  /** A `nextCursor`: only messages older than it */
  before?: string;
}

/** Where a message sits in its chat: by timestamp, then by when it was first stored. */
export interface MessagePosition {
  ts: number;
  seq: number;
}

/** An opaque cursor for the messages older than `position`. */
export function encodeCursor(position: MessagePosition): string {
  return Buffer.from(`${position.ts}:${position.seq}`).toString("base64url");
}

/** @throws RangeError when `cursor` was not made by encodeCursor */
export function decodeCursor(cursor: string): MessagePosition {
  const match = /^(-?\d+):(\d+)$/.exec(Buffer.from(cursor, "base64url").toString());
  if (!match) throw new RangeError(`Invalid message cursor: ${cursor}`);
  return { ts: Number(match[1]), seq: Number(match[2]) };
}

/** Whether `a` comes before `b` in a chat. */
export function isBefore(a: MessagePosition, b: MessagePosition): boolean {
  return a.ts < b.ts || (a.ts === b.ts && a.seq < b.seq);
}

export interface StoredMessageMatch {
  chatJid: string;
  message: MiawMessage;
}

/** Where `MiawClient` keeps the messages it has seen. */
export interface MessageStore {
  /** Store a message, deduplicated by id within its chat */
  put(message: MiawMessage): PutResult;
  get(chatJid: string, id: string): MiawMessage | undefined;
  /** Every stored message with this id, whatever its chat */
  findMessages(query: { id: string; fromMe?: boolean }): StoredMessageMatch[];
  /** Replace a stored message; @returns whether it was stored */
  update(chatJid: string, id: string, fn: (message: MiawMessage) => MiawMessage): boolean;
  /** The chat's messages that are not placeholders */
  list(chatJid: string): MiawMessage[];
  /**
   * The newest `limit` messages of a chat (older than `before` when given)
   * that are not placeholders, from the whole store rather than the cache.
   * @throws RangeError when `before` is not a cursor
   */
  page(chatJid: string, options: PageOptions): MessagePage;
  /** Keep a chat whose older history was just loaded from being trimmed */
  hold(chatJid: string): void;
  oldest(chatJid: string): MiawMessage | undefined;
  newest(chatJid: string): MiawMessage | undefined;
  /** Messages per chat, placeholders not counted */
  counts(): Map<string, number>;
  stats(): { chats: number; messages: number };
  /**
   * Forget every message older than `before` (Unix seconds), placeholders
   * and polls included.
   * @returns How many messages were forgotten
   */
  prune(before: number): Promise<number>;
  /** Run `fn` as one write, such as a history sync batch */
  transaction<T>(fn: () => T): T;
  /** Stop storing; every method is a no-op afterwards */
  close(): void;
  /** Close and forget every stored message */
  destroy(): void;
}

export type MessageStoreErrorCode =
  | "MESSAGE_STORE_WRITE_FAILED"
  | "MESSAGE_STORE_UNAVAILABLE";

export class MessageStoreError extends Error {
  constructor(
    readonly code: MessageStoreErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = "MessageStoreError";
  }
}

/** The message store cannot be opened: retrying the connection will not help. */
export class MessageStoreUnavailableError extends MessageStoreError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("MESSAGE_STORE_UNAVAILABLE", message, options);
    this.name = "MessageStoreUnavailableError";
  }
}

const PLACEHOLDER_STUB_TYPES = new Set<unknown>([
  2,
  39,
  75,
  "CIPHERTEXT",
  "E2E_ENCRYPTED",
  "E2E_ENCRYPTED_NOW",
]);

/**
 * Whether a message is only the stub of one that could not be decrypted yet;
 * the real message replaces it when it arrives.
 */
export function isPlaceholderMessage(message: MiawMessage): boolean {
  if (message.type !== "unknown" || message.text || message.media) {
    return false;
  }

  const rawMessage = message.raw?.message;
  if (
    rawMessage &&
    typeof rawMessage === "object" &&
    Object.keys(rawMessage).length > 0
  ) {
    return false;
  }

  return PLACEHOLDER_STUB_TYPES.has(message.raw?.messageStubType);
}

/** A stored timestamp read back from disk may not be a number. */
export function timestampOf(message: MiawMessage | null | undefined): number {
  const timestamp =
    message && typeof message === "object" ? Number(message.timestamp) : NaN;
  return Number.isFinite(timestamp) ? timestamp : 0;
}

/**
 * Whether a stored message created a poll. Votes can only be decoded while
 * that message (and its secret) is still stored, so trimming leaves it.
 */
export function isPollCreation(message: MiawMessage | null | undefined): boolean {
  const content = message && typeof message === "object" ? message.raw?.message : undefined;
  if (!content || typeof content !== "object") return false;
  return Object.keys(content).some(
    (key) => key.startsWith(POLL_CREATION_PREFIX) && content[key]
  );
}

/**
 * The `keep` newest messages of a chat, in their stored order, plus up to
 * `keepPolls` of the newest polls among the older ones. Newest is by
 * timestamp, not by position: history is stored after live messages. Among
 * equal timestamps the one stored later stays.
 * @returns The same array when nothing has to go
 */
export function newestMessages(
  bucket: MiawMessage[],
  keep: number,
  keepPolls = 0
): MiawMessage[] {
  if (bucket.length <= keep) return bucket;

  const timestamps = bucket.map(timestampOf);
  const newestFirst = bucket.map((_, index) => index);
  newestFirst.sort((a, b) => timestamps[b] - timestamps[a] || b - a);

  const kept = new Uint8Array(bucket.length);
  for (let rank = 0; rank < keep; rank++) kept[newestFirst[rank]] = 1;

  let polls = 0;
  for (let rank = keep; rank < newestFirst.length && polls < keepPolls; rank++) {
    const index = newestFirst[rank];
    if (isPollCreation(bucket[index])) {
      kept[index] = 1;
      polls++;
    }
  }

  const result = bucket.filter((_, index) => kept[index] === 1);
  return result.length === bucket.length ? bucket : result;
}

/**
 * Drop the oldest messages of an instance, whatever chat they are in, until
 * `target` are left. The newest message of every chat and every poll stay, so
 * the result can still be over `target` when there are that many chats.
 * An exempt chat is left out altogether: it is neither trimmed nor counted,
 * so what it holds does not push out the messages of other chats.
 * @returns The chats that changed, with what is left of them
 */
export function dropOldestMessages(
  store: Iterable<[string, MiawMessage[]]>,
  target: number,
  isExempt: (chatJid: string) => boolean = () => false
): Map<string, MiawMessage[]> {
  const chats: {
    jid: string;
    bucket: MiawMessage[];
    timestamps: number[];
    newest: number;
  }[] = [];
  const candidates: number[] = [];
  let total = 0;

  for (const [jid, bucket] of store) {
    if (isExempt(jid)) continue;
    total += bucket.length;
    if (bucket.length < 2) continue;

    const timestamps = bucket.map(timestampOf);
    let newest = 0;
    for (let index = 1; index < bucket.length; index++) {
      if (timestamps[index] >= timestamps[newest]) newest = index;
    }
    for (let index = 0; index < bucket.length; index++) {
      if (index !== newest && !isPollCreation(bucket[index])) {
        candidates.push(timestamps[index]);
      }
    }
    chats.push({ jid, bucket, timestamps, newest });
  }

  const changed = new Map<string, MiawMessage[]>();
  const excess = Math.min(total - target, candidates.length);
  if (excess <= 0) return changed;

  // Everything older than the cutoff goes, and as many of the cutoff's own
  // second as it takes: a whole second of a busy chat can be more than the excess.
  candidates.sort((a, b) => a - b);
  const cutoff = candidates[excess - 1];
  let older = 0;
  while (older < excess && candidates[older] < cutoff) older++;
  let atCutoff = excess - older;

  for (const { jid, bucket, timestamps, newest } of chats) {
    const left = bucket.filter((message, index) => {
      if (index === newest || isPollCreation(message)) return true;
      if (timestamps[index] < cutoff) return false;
      if (timestamps[index] === cutoff && atCutoff > 0) {
        atCutoff--;
        return false;
      }
      return true;
    });
    if (left.length !== bucket.length) changed.set(jid, left);
  }
  return changed;
}

function isBinary(value: unknown): boolean {
  if (value instanceof Uint8Array) return true;
  // A Buffer read back from the store file.
  const serialized = value as { type?: unknown; data?: unknown } | null;
  return (
    !!serialized &&
    typeof serialized === "object" &&
    serialized.type === "Buffer" &&
    Array.isArray(serialized.data)
  );
}

/**
 * Message content without its thumbnail bytes. A thumbnail is written to the
 * store file as one number per byte, which makes a media message ten or more
 * times the size of a text; nothing reads it back from the store.
 * @returns The same object when it holds no thumbnail; otherwise a copy, so
 *   the message already handed to listeners keeps its thumbnail
 */
export function withoutThumbnails<T>(value: T, depth = 0): T {
  if (
    !value ||
    typeof value !== "object" ||
    depth > THUMBNAIL_SEARCH_DEPTH ||
    value instanceof Uint8Array
  ) {
    return value;
  }

  if (Array.isArray(value)) {
    let copy: unknown[] | undefined;
    for (let index = 0; index < value.length; index++) {
      const item = withoutThumbnails(value[index], depth + 1);
      if (item === value[index]) continue;
      copy ??= value.slice();
      copy[index] = item;
    }
    return (copy ?? value) as T;
  }

  const source = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  const cloned = (): Record<string, unknown> =>
    (copy ??= Object.assign(Object.create(Object.getPrototypeOf(source)), source));

  for (const key of Object.keys(source)) {
    const child = source[key];
    if (THUMBNAIL_KEYS.has(key) && isBinary(child)) {
      delete cloned()[key];
      continue;
    }
    const next = withoutThumbnails(child, depth + 1);
    if (next !== child) cloned()[key] = next;
  }
  return (copy ?? value) as T;
}

const enum Scan {
  Start,
  FirstKey,
  Key,
  Colon,
  Value,
  FirstElement,
  Element,
  AfterElement,
  AfterValue,
  End,
}

const enum Capture {
  None,
  Container,
  String,
  Literal,
}

type CaptureTarget = "key" | "element" | "ignored";

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const COMMA = 0x2c;
const COLON = 0x3a;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

function isWhitespace(byte: number): boolean {
  return byte === 0x20 || byte === 0x0a || byte === 0x0d || byte === 0x09;
}

/** Where reading a store file can resume: just after a message of `chatJid`. */
export interface MessageStoreFilePosition {
  /** Byte offset in the file */
  offset: number;
  chatJid: string;
}

export interface MessageStoreFileHandlers {
  /** A chat's array starts */
  onChat?: (chatJid: string) => void;
  /** One element of the current chat's array, with where reading can resume after it */
  onMessage: (message: unknown, chatJid: string, next: MessageStoreFilePosition) => void;
}

/**
 * A push parser for a message-store file: it is fed the file chunk by chunk
 * and calls the handlers for each message. Started at a position from
 * `onMessage`, it reads the rest of the file from there.
 */
function createMessageStoreParser(
  handlers: MessageStoreFileHandlers,
  from?: MessageStoreFilePosition
) {
  // Set by the closures below, which assignment narrowing does not see:
  // the casts keep their full type.
  let state = (from ? Scan.AfterElement : Scan.Start) as Scan;
  let key = from?.chatJid ?? "";
  let chunk: Buffer = Buffer.alloc(0);

  // The value being cut out of the stream, which may span chunks.
  let capture = Capture.None as Capture;
  let target: CaptureTarget = "ignored";
  let captureFrom = 0;
  let earlier: Buffer[] = [];
  let depth = 0;
  let inString = false;
  let escaped = false;
  let offset = from?.offset ?? 0;

  const fail = (index: number): never => {
    throw new SyntaxError(
      `Unexpected byte in message store at position ${offset + index}`
    );
  };

  const begin = (byte: number, index: number, what: CaptureTarget): void => {
    target = what;
    captureFrom = index;
    inString = false;
    escaped = false;
    if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
      capture = Capture.Container;
      depth = 1;
    } else if (byte === QUOTE) {
      capture = Capture.String;
      inString = true;
    } else {
      capture = Capture.Literal;
    }
  };

  const finish = (end: number): void => {
    const text =
      earlier.length === 0
        ? chunk.toString("utf8", captureFrom, end)
        : Buffer.concat([...earlier, chunk.subarray(captureFrom, end)]).toString("utf8");
    earlier = [];
    capture = Capture.None;

    const value: unknown = JSON.parse(text);
    if (target === "key") {
      key = value as string;
      state = Scan.Colon;
    } else if (target === "element") {
      state = Scan.AfterElement;
      handlers.onMessage(value, key, { offset: offset + end, chatJid: key });
    } else {
      state = Scan.AfterValue;
    }
  };

  return {
    /**
     * Parse the first `length` bytes of `next`, which may be reused once this returns.
     * @returns false when the file is not an object
     */
    feed(next: Buffer, length: number): boolean {
      chunk = next;
      captureFrom = 0;
      let index = 0;

      while (index < length) {
        if (capture !== Capture.None) {
          if (inString) {
            // Most of a store file is string content: stay in a tight loop.
            while (index < length) {
              const byte = chunk[index++];
              if (escaped) {
                escaped = false;
              } else if (byte === BACKSLASH) {
                escaped = true;
              } else if (byte === QUOTE) {
                inString = false;
                break;
              }
            }
            if (!inString && capture === Capture.String) finish(index);
            continue;
          }

          const byte = chunk[index];
          if (capture === Capture.Literal) {
            if (
              isWhitespace(byte) ||
              byte === COMMA ||
              byte === CLOSE_BRACKET ||
              byte === CLOSE_BRACE
            ) {
              // The delimiter belongs to the surrounding structure.
              finish(index);
            } else {
              index++;
            }
            continue;
          }

          index++;
          if (byte === QUOTE) {
            inString = true;
          } else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
            depth++;
          } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
            if (--depth === 0) finish(index);
          }
          continue;
        }

        const byte = chunk[index];
        if (isWhitespace(byte)) {
          index++;
          continue;
        }

        switch (state) {
          case Scan.Start:
            if (byte !== OPEN_BRACE) return false;
            state = Scan.FirstKey;
            index++;
            break;
          case Scan.FirstKey:
          case Scan.Key:
            if (byte === QUOTE) {
              begin(byte, index, "key");
            } else if (byte === CLOSE_BRACE && state === Scan.FirstKey) {
              state = Scan.End;
            } else {
              fail(index);
            }
            index++;
            break;
          case Scan.Colon:
            if (byte !== COLON) fail(index);
            state = Scan.Value;
            index++;
            break;
          case Scan.Value:
            if (byte === OPEN_BRACKET) {
              handlers.onChat?.(key);
              state = Scan.FirstElement;
            } else {
              begin(byte, index, "ignored");
            }
            index++;
            break;
          case Scan.FirstElement:
          case Scan.Element:
            if (byte === CLOSE_BRACKET) {
              if (state === Scan.Element) fail(index);
              state = Scan.AfterValue;
            } else {
              begin(byte, index, "element");
            }
            index++;
            break;
          case Scan.AfterElement:
            if (byte === COMMA) {
              state = Scan.Element;
            } else if (byte === CLOSE_BRACKET) {
              state = Scan.AfterValue;
            } else {
              fail(index);
            }
            index++;
            break;
          case Scan.AfterValue:
            if (byte === COMMA) {
              state = Scan.Key;
            } else if (byte === CLOSE_BRACE) {
              state = Scan.End;
            } else {
              fail(index);
            }
            index++;
            break;
          default:
            fail(index);
        }
      }

      if (capture !== Capture.None) {
        // The read buffer is reused: keep a copy of the unfinished value.
        earlier.push(Buffer.from(chunk.subarray(captureFrom, length)));
      }
      offset += length;
      return true;
    },

    /** @throws SyntaxError when the file ended before the store did */
    end(): void {
      if (state !== Scan.End) {
        throw new SyntaxError("Unexpected end of message store");
      }
    },
  };
}

/**
 * Read a message-store file (`{"<chatJid>":[<message>,...],...}`) one message
 * at a time. The file is read in chunks and each message is parsed on its
 * own, so memory stays at what the caller keeps: a store file far larger than
 * the heap can be loaded and cut down while it is read.
 *
 * A top-level value that is not an array is skipped, like the whole-file
 * parse it replaces did.
 * @param filePath - Store file to read
 * @param handlers - `onChat` is called when a chat's array starts,
 *   `onMessage` for each of its elements, in file order
 * @param chunkBytes - Bytes read from the file at a time
 * @returns false when the file holds valid-looking JSON that is not an object
 * @throws SyntaxError when the file is not valid JSON
 */
export function readMessageStoreFile(
  filePath: string,
  handlers: MessageStoreFileHandlers,
  chunkBytes = 1024 * 1024
): boolean {
  const fd = fs.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    const parser = createMessageStoreParser(handlers);
    for (;;) {
      const length = fs.readSync(fd, chunk, 0, chunkBytes, null);
      if (length === 0) break;
      if (!parser.feed(chunk, length)) return false;
    }
    parser.end();
    return true;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * readMessageStoreFile without blocking: each chunk is read asynchronously,
 * and reading can start where an earlier read left off.
 * @param options.from - A position `onMessage` gave: read the rest of the file from there
 * @param options.stopped - Checked after each chunk: stop reading when it returns true
 * @returns false when the file holds valid-looking JSON that is not an object
 * @throws SyntaxError when the file is not valid JSON
 */
export async function readMessageStoreFileAsync(
  filePath: string,
  handlers: MessageStoreFileHandlers,
  options: {
    from?: MessageStoreFilePosition;
    stopped?: () => boolean;
    chunkBytes?: number;
  } = {}
): Promise<boolean> {
  const chunkBytes = options.chunkBytes ?? 1024 * 1024;
  const file = await fs.promises.open(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    const parser = createMessageStoreParser(handlers, options.from);
    let position = options.from?.offset ?? 0;
    for (;;) {
      const { bytesRead } = await file.read(chunk, 0, chunkBytes, position);
      if (bytesRead === 0) break;
      position += bytesRead;
      if (!parser.feed(chunk, bytesRead)) return false;
      if (options.stopped?.()) return true;
    }
    parser.end();
    return true;
  } finally {
    await file.close();
  }
}
