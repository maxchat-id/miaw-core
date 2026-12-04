/**
 * The in-memory message store: messages by chat, kept within the store
 * limits. A chat whose older history was just loaded can be held from
 * trimming for a while, so the caller can read what it asked for.
 */
import { CACHE_CONFIG } from "../constants/cache.js";
import { TIMEOUTS } from "../constants/timeouts.js";
import type { MiawMessage } from "../types/index.js";
import {
  decodeCursor,
  dropOldestMessages,
  encodeCursor,
  isBefore,
  isPlaceholderMessage,
  newestMessages,
  timestampOf,
  type MessagePage,
  type MessageStore,
  type PageOptions,
  type PutResult,
  type StoredMessageMatch,
} from "./message-store.js";

export interface MemoryMessageStoreLimits {
  /** Messages kept per chat; 0 = no limit */
  maxMessagesPerChat: number;
  /** Messages kept per instance; 0 = no limit */
  maxStoredMessages: number;
}

/** How many messages over `limit` are tolerated before trimming back to it. */
export function trimThreshold(limit: number): number {
  return limit + Math.max(1, Math.ceil(limit * CACHE_CONFIG.MESSAGES_TRIM_SLACK));
}

/** Position of each message id in a chat, first occurrence wins. */
export function buildMessageIdIndex(messages: MiawMessage[]): Map<string, number> {
  const index = new Map<string, number>();
  messages.forEach((message, arrayIndex) => {
    const id = message && typeof message === "object" ? message.id : undefined;
    if (typeof id === "string" && id && !index.has(id)) {
      index.set(id, arrayIndex);
    }
  });
  return index;
}

export class MemoryMessageStore implements MessageStore {
  chats: Map<string, MiawMessage[]> = new Map();
  idIndex: Map<string, Map<string, number>> = new Map();
  // Running count of stored messages. Only says when to check the instance
  // limit; the check itself counts the store.
  count = 0;
  // Chats whose loadMoreMessages() answer just arrived, and until when they
  // are left untrimmed so the caller can read what it asked for.
  private trimHolds: Map<string, number> = new Map();
  private closed = false;
  // When each message was first stored, for paging: kept by the message
  // that replaces it, as the database keeps its row.
  private seqs = new WeakMap<MiawMessage, number>();
  private nextSeq = 0;

  constructor(private readonly limits: MemoryMessageStoreLimits) {}

  /**
   * Store a message, deduplicating by id within its chat. A stored
   * placeholder is replaced by the real message.
   */
  put(message: MiawMessage): PutResult {
    if (this.closed) return "duplicate";
    const chatJid = message.from;
    const bucket = this.chats.get(chatJid);

    if (bucket) {
      const bucketIndex = this.indexOfChat(chatJid, bucket);

      // An empty id (missing key.id) can't be deduped, so append it.
      const existingIndex = message.id ? bucketIndex.get(message.id) : undefined;

      if (existingIndex !== undefined) {
        const existing = bucket[existingIndex];
        if (isPlaceholderMessage(existing) && !isPlaceholderMessage(message)) {
          bucket[existingIndex] = message;
          this.seqs.set(message, this.seqOf(existing));
          return "upgraded";
        }
        return "duplicate";
      }

      this.seqOf(message);
      const newIndex = bucket.length;
      bucket.push(message);
      if (message.id) {
        bucketIndex.set(message.id, newIndex);
      }
    } else {
      this.seqOf(message);
      this.chats.set(chatJid, [message]);
      this.idIndex.set(chatJid, message.id ? new Map([[message.id, 0]]) : new Map());
    }

    this.count++;
    this.enforceLimits(chatJid);
    return "inserted";
  }

  get(chatJid: string, id: string): MiawMessage | undefined {
    const index = this.indexOf(chatJid, id);
    return index === undefined ? undefined : this.chats.get(chatJid)?.[index];
  }

  /** Every stored message with this id, in chat order. */
  findMessages(query: { id: string; fromMe?: boolean }): StoredMessageMatch[] {
    const matches: StoredMessageMatch[] = [];
    for (const chatJid of this.chats.keys()) {
      const message = this.get(chatJid, query.id);
      if (message && (query.fromMe === undefined || message.fromMe === query.fromMe)) {
        matches.push({ chatJid, message });
      }
    }
    return matches;
  }

  /**
   * Replace a stored message with what `fn` makes of it. The stored object
   * is not mutated, so an active checkpoint's snapshot cannot change.
   * @returns Whether the message was stored
   */
  update(chatJid: string, id: string, fn: (message: MiawMessage) => MiawMessage): boolean {
    const bucket = this.chats.get(chatJid);
    const index = this.indexOf(chatJid, id);
    if (!bucket || index === undefined) return false;
    const previous = bucket[index];
    bucket[index] = fn(previous);
    this.seqs.set(bucket[index], this.seqOf(previous));
    return true;
  }

  /** The stored messages of a chat that are not placeholders, in stored order. */
  list(chatJid: string): MiawMessage[] {
    return (this.chats.get(chatJid) ?? []).filter(
      (message) => !isPlaceholderMessage(message)
    );
  }

  page(chatJid: string, { limit, before }: PageOptions): MessagePage {
    const cursor = before === undefined ? undefined : decodeCursor(before);
    const positioned = this.list(chatJid)
      .map((message) => ({ message, at: { ts: timestampOf(message), seq: this.seqOf(message) } }))
      .filter(({ at }) => !cursor || isBefore(at, cursor))
      .sort((a, b) => a.at.ts - b.at.ts || a.at.seq - b.at.seq);

    const start = Math.max(0, positioned.length - limit);
    const messages = positioned.slice(start).map(({ message }) => message);
    return start > 0 ? { messages, nextCursor: encodeCursor(positioned[start].at) } : { messages };
  }

  /** The first stored message with the lowest timestamp. */
  oldest(chatJid: string): MiawMessage | undefined {
    let oldest: MiawMessage | undefined;
    let oldestTimestamp = Infinity;
    for (const message of this.chats.get(chatJid) ?? []) {
      if (message.timestamp < oldestTimestamp) {
        oldestTimestamp = message.timestamp;
        oldest = message;
      }
    }
    return oldest;
  }

  /**
   * The message with the highest timestamp; among equal timestamps the one
   * stored last. Not simply the last one stored: Load Older stores older
   * messages after the newer ones.
   */
  newest(chatJid: string): MiawMessage | undefined {
    let newest: MiawMessage | undefined;
    let newestTimestamp = -Infinity;
    for (const message of this.chats.get(chatJid) ?? []) {
      const timestamp = timestampOf(message);
      if (timestamp >= newestTimestamp) {
        newestTimestamp = timestamp;
        newest = message;
      }
    }
    return newest;
  }

  /** Messages per chat, placeholders not counted. */
  counts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const jid of this.chats.keys()) {
      counts.set(jid, this.list(jid).length);
    }
    return counts;
  }

  stats(): { chats: number; messages: number } {
    return { chats: this.chats.size, messages: this.count };
  }

  /** Leave a chat untrimmed for a while, and forget the holds that ran out. */
  hold(chatJid: string): void {
    const now = Date.now();
    for (const [jid, until] of this.trimHolds) {
      if (until <= now) this.trimHolds.delete(jid);
    }
    this.trimHolds.set(chatJid, now + TIMEOUTS.LOADED_HISTORY_HOLD);
  }

  isHeld(chatJid: string): boolean {
    const until = this.trimHolds.get(chatJid);
    return until !== undefined && Date.now() < until;
  }

  /** Every chat with its messages, as stored. */
  entries(): IterableIterator<[string, MiawMessage[]]> {
    return this.chats.entries();
  }

  /**
   * Replace the whole store with chats read from disk, trimmed to the
   * instance limit if they are over it.
   * @returns How many messages are stored
   */
  load(chats: Map<string, MiawMessage[]>): number {
    let loaded = 0;
    const index = new Map<string, Map<string, number>>();
    for (const [jid, messages] of chats) {
      index.set(jid, buildMessageIdIndex(messages));
      // A file from an older version can hold values that are not messages.
      for (const message of messages) {
        if (message && typeof message === "object") this.seqOf(message);
      }
      loaded += messages.length;
    }

    this.chats = chats;
    this.idIndex = index;
    this.count = loaded;
    const perInstance = this.limits.maxStoredMessages;
    if (perInstance > 0 && loaded > trimThreshold(perInstance)) {
      this.trimTo(perInstance);
    }

    let total = 0;
    for (const messages of this.chats.values()) total += messages.length;
    this.count = total;
    return total;
  }

  /** Forget every message and hold. */
  clear(): void {
    this.chats.clear();
    this.idIndex.clear();
    this.count = 0;
    this.trimHolds.clear();
  }

  /**
   * Retention for the cache of the sqlite store; the client does not prune
   * the memory store itself, which is kept to its count limits.
   */
  prune(before: number): Promise<number> {
    let pruned = 0;
    for (const [jid, bucket] of this.chats) {
      const left = bucket.filter((message) => timestampOf(message) >= before);
      if (left.length === bucket.length) continue;
      pruned += bucket.length - left.length;
      if (left.length > 0) {
        this.replaceBucket(jid, left);
      } else {
        this.count -= bucket.length;
        this.chats.delete(jid);
        this.idIndex.delete(jid);
      }
    }
    // The count can be below the total after trimTo().
    this.count = Math.max(0, this.count);
    return Promise.resolve(pruned);
  }

  transaction<T>(fn: () => T): T {
    return fn();
  }

  /** Forget every message and store nothing more. */
  close(): void {
    this.clear();
    this.closed = true;
  }

  destroy(): void {
    this.close();
  }

  private seqOf(message: MiawMessage): number {
    let seq = this.seqs.get(message);
    if (seq === undefined) {
      seq = this.nextSeq++;
      this.seqs.set(message, seq);
    }
    return seq;
  }

  /** Index of a stored message in its chat bucket, by message id. */
  indexOf(chatJid: string, id: string): number | undefined {
    const bucket = this.chats.get(chatJid);
    if (!bucket) return undefined;
    return this.indexOfChat(chatJid, bucket).get(id);
  }

  private indexOfChat(chatJid: string, bucket: MiawMessage[]): Map<string, number> {
    let bucketIndex = this.idIndex.get(chatJid);
    if (!bucketIndex) {
      bucketIndex = buildMessageIdIndex(bucket);
      this.idIndex.set(chatJid, bucketIndex);
    }
    return bucketIndex;
  }

  /**
   * Keep the store within `maxMessagesPerChat` and `maxStoredMessages` after
   * a message went into `chatJid`. Trimming replaces the chat's array, so an
   * active checkpoint keeps the snapshot it took.
   */
  private enforceLimits(chatJid: string): void {
    const perChat = this.limits.maxMessagesPerChat;
    const bucket = this.chats.get(chatJid);
    if (
      perChat > 0 &&
      bucket &&
      bucket.length > trimThreshold(perChat) &&
      !this.isHeld(chatJid)
    ) {
      this.replaceBucket(
        chatJid,
        newestMessages(bucket, perChat, CACHE_CONFIG.MESSAGES_MAX_OLD_POLLS_PER_CHAT)
      );
    }

    const perInstance = this.limits.maxStoredMessages;
    if (perInstance > 0 && this.count > trimThreshold(perInstance)) {
      this.trimTo(perInstance);
    }
  }

  /** Drop the oldest messages of the instance until `limit` are left. */
  private trimTo(limit: number): void {
    const changed = dropOldestMessages(this.chats, limit, (jid) => this.isHeld(jid));
    for (const [jid, bucket] of changed) {
      this.replaceBucket(jid, bucket);
    }

    let total = 0;
    for (const bucket of this.chats.values()) total += bucket.length;
    // Still over when the rest cannot go (one message per chat, polls, held
    // chats): count from the limit again so the next check is not per message.
    this.count = Math.min(total, limit);
  }

  private replaceBucket(chatJid: string, bucket: MiawMessage[]): void {
    const previous = this.chats.get(chatJid);
    if (previous === bucket) return;
    this.count -= (previous?.length ?? 0) - bucket.length;
    this.chats.set(chatJid, bucket);
    this.idIndex.set(chatJid, buildMessageIdIndex(bucket));
  }
}
