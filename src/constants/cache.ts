/**
 * Cache configuration constants
 */

export const CACHE_CONFIG = {
  /** Maximum size for LID to JID mapping cache */
  LID_MAP_MAX_SIZE: 1000,
  /** Groups whose members' LID -> phone pairs are kept (learned from group metadata) */
  GROUP_MEMBERS_MAX_GROUPS: 200,
  /** Total LID -> phone pairs kept across those groups (oldest groups go first) */
  GROUP_MEMBERS_MAX_ENTRIES: 20_000,
  /** An unresolved LID is logged at most once in this window */
  LID_WARN_WINDOW_MS: 10 * 60 * 1000,
  /** Unresolved LIDs remembered for the log window before the list is reset */
  LID_WARN_MAX_ENTRIES: 1000,
  /** Newest messages kept per chat in the message store (`maxMessagesPerChat`) */
  MESSAGES_MAX_PER_CHAT: 500,
  /** Messages kept per instance across all its chats (`maxStoredMessages`) */
  MESSAGES_MAX_PER_INSTANCE: 10_000,
  /** Days a message stays in the sqlite store (`messageRetentionDays`) */
  MESSAGE_RETENTION_DAYS: 90,
  /**
   * How far over its limit a chat or an instance may go before it is cut back
   * (a tenth), so a busy chat is trimmed once in a while and not per message
   */
  MESSAGES_TRIM_SLACK: 0.1,
  /** Polls older than a chat's kept messages that stay, so their votes still decode */
  MESSAGES_MAX_OLD_POLLS_PER_CHAT: 20,
} as const;
