# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **`messageStore: "sqlite"`** keeps every message in
  `{sessionPath}/{instanceId}/messages.db` (Node.js >= 22.13, `node:sqlite`).
  Memory stays bounded: the `maxMessagesPerChat` / `maxStoredMessages` limits
  only apply to the in-memory cache in front of the database, and no file is
  rewritten as messages arrive. Default stays `"memory"`.
- **`messageRetentionDays`** (default 90, `0` = keep all): the `sqlite` store
  deletes older messages when it opens and every hour after.
  `setMessageRetentionDays()` and `setRuntimeOptions({ messageRetentionDays })`
  change it without reconnecting.
- **`getChatMessages(jid, { limit, before })`** pages through every stored
  message (both stores): `limit` 1..500 (default 50), `before` = the
  `nextCursor` of the previous page. Without options it still returns what is
  held in memory. CLI `get messages --limit N` uses it.
- **`getStoredMessage(id, chatJid?)`** returns a copy of one stored message from
  the whole store.
- `MessageStoreUnavailableError` and the error codes
  `MESSAGE_STORE_UNAVAILABLE` / `MESSAGE_STORE_WRITE_FAILED`.

### Changed

- With `sqlite`, the first `connect()` imports `messages.json` and
  `messages.json.untrimmed` (union, batches of 1000, at most two instances at
  once, resumable). The files are not renamed, so `messageStore: "memory"`
  still loads them. `logout()` / `clearSession()` delete `messages.db`;
  `dispose()` only closes it.
- `getLastMessages()` returns the newest message by timestamp in both stores,
  also after `loadMoreMessages()` put older ones after it.

### Fixed

- **Pairing-code login no longer fails with `loggedOut` and wipes the
  session.** The code was requested straight after the socket was created,
  before its WebSocket was open. Baileys stores the phone number as the
  account before sending, so the failed request turned the handshake into a
  login, which WhatsApp rejected with 401. The code is now requested on the
  first `qr` update of each connection attempt, once the server asks for a
  registration, and the state moves to `qr_required` while it waits, as with QR
  login. A failed request now logs its cause. An expired code (its connection
  closed before pairing completed) no longer ends in a false `loggedOut`: the
  client drops the never-paired credentials, stops in `disconnected` without
  reconnecting, and the next `connect()` issues a new code. (#24)
- **The message store no longer grows without limit.** Every message ever
  received used to stay in memory and in `messages.json`, and the whole store
  was rewritten once a second while messages kept arriving. An instance in busy
  groups reached a store of well over 100 MB and the process ran out of heap,
  disconnecting every instance it hosted. The store now keeps the newest
  `maxMessagesPerChat` messages of each chat (default 500) and at most
  `maxStoredMessages` per instance (default 10000; over it the oldest go first,
  whatever chat they are in). `0` switches a limit off. Always kept: the newest
  message of each chat, up to 20 older polls per chat (their votes need them),
  and, for two minutes, older messages loaded with `loadMoreMessages()`.
  A chat or an instance may run a tenth over its limit before it is cut back.
- **A store file over the limits is cut down while it is read.** `messages.json`
  is read one message at a time instead of parsed whole, and both limits are
  applied as it is read, so a file larger than the heap loads. The first time
  messages are dropped this way the old file is kept next to it as
  `messages.json.untrimmed` (a hard link, no copy).
- **The pre-login attempt-cap error no longer says `(no QR issued)`.** It is
  also raised when a QR was issued and left to expire; it now reads
  `Could not register with WhatsApp after N attempts`.
- **Calling `connect()` while a QR code is on screen no longer opens a second
  socket** ([#26](https://github.com/maxchat-id/miaw-core/issues/26)). In
  `qr_required` it used to build a new WebSocket without closing the old one:
  two connections for one session, and the old socket's handlers kept emitting
  `qr` and connection events into the client. `connect()` now returns early in
  `qr_required` and the current QR stays valid; the next QR still comes from
  the same socket.

### Changed

- **`maxReconnectAttempts: 0` now means "never reconnect".** The constructor
  read the option with `||`, so `0` silently became `Infinity` and the client
  retried for ever. A connection that closes now stays `disconnected`, with
  no retry timer, and a failed `connect()` is not retried, as with
  `autoReconnect: false`; this includes the post-pairing restart, so a client
  that has to pair needs at least one attempt. Leaving the option out still
  means `Infinity`, and so do a negative number, a fraction or `NaN`.
  **Anyone passing `0` today gets no automatic reconnect after upgrading.**
  `setRuntimeOptions({ maxReconnectAttempts: 0 })` already stopped retries,
  but by emitting `error` "Max reconnection attempts reached" and leaving the
  state `reconnecting` until the stuck-state watchdog; it now goes straight
  to `disconnected` without that `error`.
- `reconnectDelay`, `stuckStateTimeout`, `qrGracePeriod`, `qrScanTimeout` and
  `connectionTimeout` fall back to their defaults for a negative number or
  `NaN`, as they already did for `0`. A negative `reconnectDelay` used to be
  kept and retried with no delay.
- Message history now persists through compact, asynchronous, atomic checkpoints
  instead of rewriting the full store synchronously for every live message.
  A checkpoint is written once the store has been quiet for a second. A store
  that keeps changing gets one every ten seconds: not sooner after the previous
  one, whatever the pace of the messages, and not later after the first change
  still waiting. Large snapshots yield to the event loop, and graceful
  `disconnect()` / `dispose()` flush the latest revision. `SIGKILL` or host
  power loss can still lose changes since the last completed checkpoint; the
  previous checkpoint remains valid.
- Stored messages no longer hold media thumbnails (`jpegThumbnail` and the
  like), which made a stored media message ten or more times larger. The
  message handed to `message` listeners is unchanged. A quote or forward of a
  stored media message goes out without its preview thumbnail; set
  `storeMessageThumbnails: true` to keep them.

## [1.11.0] - 2026-08-15

**Runtime-tunable options, own-send and receipt events.** All additive; no
breaking changes.

### Added

- **`getRuntimeOptions()` / `setRuntimeOptions()`** and the `RuntimeOptions`
  type. `debug`, `autoReconnect`, `maxReconnectAttempts` and `reconnectDelay`
  can now be changed on a live client. Previously only `enableDebug()` /
  `disableDebug()` were reachable at runtime, so changing a reconnect setting
  meant rebuilding the client — and rebuilding rebinds the transport, which for
  a proxied session means a new IP mid-session. The four are deliberately the
  only ones: `proxy`, `agent` and `browser` are bound when the socket is built,
  and the pairing options only matter while pairing. Reconnect values are read
  when an attempt is made, so they apply from the next attempt onward.
- **`message_receipt` event** — surfaces 1:1 delivery, read and played
  acknowledgements, which were previously dropped.
- **`message_own` event** — fires for a message sent from the paired phone
  rather than through this client, so a bot can see the other half of the
  conversation. Sends made through the client are suppressed: baileys replays
  them through `messages.upsert`, and echoing those would double-count.
- **`quotedMessageId`** on normalized messages, read from
  `contextInfo.stanzaId`, so a reply can be tied to what it replies to.

### Fixed

- `documentWithCaptionMessage` is normalized as a `document`. It was falling
  through as an unknown type, so captioned documents arrived with no media
  metadata.
- `checkNumbers()` mapped results to the wrong input when WhatsApp returned
  them out of order or omitted an entry; a batch could report the wrong number
  as registered.
- Group admin JIDs are resolved through the LID cache, so a privacy-masked
  admin is no longer reported as a different participant.
- `dispose()` no longer leaves a reconnect attempt scheduled. The attempt would
  fire against a disposed client and emit an unhandled `error`, crashing the
  process.

## [1.10.0] - 2026-07-29

**Proxy files, rotation, and CLI diagnostics** - builds on the v1.3.0 proxy core.
All additive; no breaking changes.

### Added

- **`socks5h://` and `socks4a://` support.** These resolve DNS *at the proxy*;
  plain `socks5://` / `socks4://` resolve locally, so the destination hostname still
  leaks to your DNS resolver even though the connection is tunnelled. Both variants
  were previously rejected as unsupported protocols despite the underlying agent
  supporting them.
- **Proxy list files** - `loadProxyList()` / `loadProxyListSync()` / `parseProxyList()`
  read TXT (one per line, `#`/`;` comments, optional `weight=` and `label=` tokens,
  scheme-less `host:port[:user:pass]` vendor forms) or JSON (array of strings and/or
  objects, or a `{ "proxies": [...] }` wrapper). Format is auto-detected by extension
  then by content. `validateProxyList()` partitions a list; `watchProxyList()` hot-reloads
  a file.
- **`ProxyRotator`** - `round-robin`, `random`, `weighted`, and `deterministic`
  strategies, plus `ProxyRotator.fromFile()`, `setProxies()`, `getStats()`, and `close()`.
  It returns a `ProxyPoolEntry` you pass to `new MiawClient({ proxy })`, so `getProxyInfo()`
  and proxy validation keep working for rotated instances.
- **`maskProxyUrl()`** - exported credential masking; `getProxyInfo()` now uses it.
- **CLI**: `proxy list` (alias `ls`), `proxy test <url>`, `proxy test-all`. These need
  **no WhatsApp connection** - they probe the proxy through the same agent Baileys uses,
  so you can validate a proxy before spending a pairing attempt on it. `proxy test-all`
  exits non-zero if any proxy fails, so it can gate a deploy.
- **CLI global flags**: `--proxy-file <path>`, `--proxy-strategy <strategy>`
  (default `deterministic`; `instance` accepted as an alias). Env fallbacks:
  `MIAW_PROXY`, `MIAW_PROXY_FILE`, `MIAW_PROXY_STRATEGY`.
- **[.env.example](./.env.example)** - documents every `MIAW_*` runtime variable,
  including `MIAW_INSTANCE_ID` and `MIAW_SESSION_PATH`, which the CLI has always
  read but which were never written down anywhere.
- **[docs/DEPLOYMENT_PROXY.md](./docs/DEPLOYMENT_PROXY.md)** - operational notes for
  deploying with proxies: why `instanceId` must be stable across rollouts, treating
  proxy files as secrets, ConfigMap-safe hot reload, egress firewall rules, and the
  sticky-session requirement.
- **[docs/PROXY.md](./docs/PROXY.md)** - dedicated proxy guide covering configuration,
  proxy files, rotation, CLI diagnostics, troubleshooting, security, and provider
  selection. Replaces the internal `docs/PROXY_SUPPORT_PLAN.md`, which is removed.
- 97 new tests (42 loader, 33 rotator, 22 CLI). The CLI proxy tests are the first in
  `tests/integration/cli/` that run without a WhatsApp session.

### Fixed

- **Media uploads through a proxy were broken and always had been** (since v1.3.0).
  `fetchAgent` was set to an undici `ProxyAgent`, but Baileys declares it as an
  `https.Agent` and its Node upload path hands it to `https.request({ agent })`, which
  cannot use a Dispatcher. Every `sendImage`/`sendVideo`/`sendDocument` through a proxy
  failed with "Media upload failed on all hosts". `fetchAgent` is now the same
  `http.Agent` as `wsAgent`. **Uploads are consequently proxied on SOCKS too**, which
  the previous documentation said was impossible.
- **Media downloads were never proxied.** Baileys downloads with
  `fetch(url, { dispatcher })` and never wires a proxy into that path, and
  `downloadMedia()` passed no options — so every download revealed the real IP
  regardless of proxy settings. It now passes an undici Dispatcher explicitly.
  This works for HTTP/HTTPS proxies; SOCKS downloads remain direct because undici
  has no SOCKS transport.
- `proxy test` reported a **407 Proxy Authentication Required as success**. A 407 comes
  from the proxy itself and means the tunnel was refused, so nothing ever reached
  WhatsApp - but the probe counted any HTTP status as reachable. `proxy test-all` would
  therefore green-light a proxy list with wrong credentials, defeating the pre-flight
  check it exists to provide. It now fails with `EPROXYAUTH` and a non-zero exit code.
- Proxy credentials leaked in two places: `MiawClient` interpolated the raw proxy URL,
  password included, into its "Invalid proxy configuration" error (which lands in logs
  and stack traces), and the CLI printed the raw `--proxy` URL to the REPL startup
  banner. Both are masked now.

### Notes

- `--proxy-strategy` defaults to `deterministic` so a given `instanceId` keeps a stable
  egress IP across runs. **Rotation is for distributing instances across proxies, never
  for rotating a live session's IP** - WhatsApp treats a session's source IP as a trust
  signal, and churning it looks like account takeover.
- Deterministic selection uses rendezvous hashing rather than `hash % length`, so adding
  or removing a proxy remaps only the instances that were on it. Under modulo, one edit
  to your proxy file would change the egress IP of every live session at once.
- SOCKS proxies still route media over a direct connection: Node's `fetch()` requires an
  undici dispatcher and undici has no SOCKS transport. `proxy list` and `proxy test`
  report this per proxy. See [docs/PROXY.md](./docs/PROXY.md).

## [1.9.2] - 2026-07-09

**CommonJS-consumer fix** - Let `require()` resolve the package.

### Fixed

- The `exports` map only declared the `import` condition, so CommonJS /
  `require()` resolution (e.g. `ts-node` compiling to CJS) failed with
  `ERR_PACKAGE_PATH_NOT_EXPORTED`. Added a `default` condition pointing at the
  same ESM build; on Node >=22.12 `require(esm)` now resolves it. The package
  stays ESM-only — no separate CJS build was added.

## [1.9.1] - 2026-07-07

**Message receipts** - Observe delivery/read/played status of messages you send.

### Added

- New `message_receipt` event (`MessageReceiptUpdate`) surfaced from Baileys'
  `message-receipt.update`: `{ messageId, chatId, recipientId, type, timestamp, fromMe }`
  where `type` is `'delivery' | 'read' | 'played'` (derived from the receipt
  timestamps). This is the observe half of read-receipts — `markAsRead` sends
  them, `message_receipt` now reports incoming ones.
- Added `docs/DEFERRED_FEATURES.md` tracking the remaining deferred backlog
  (group/community admin, privacy & blocklist, calls, leftover message types).

## [1.9.0] - 2026-07-07

**Communities** - Wrap Baileys' `community*` API (communities are hubs that link
multiple groups). All additive.

### Added

- **Lifecycle**: `createCommunity`, `getCommunityInfo`, `getCommunityParticipants`,
  `getAllCommunities`, `updateCommunityName`, `updateCommunityDescription`,
  `leaveCommunity`.
- **Linking**: `createCommunityGroup` (create a sub-group inside a community),
  `linkGroupToCommunity` / `unlinkGroupFromCommunity`, `getLinkedGroups`.
- **Participants**: `addCommunityMembers` / `removeCommunityMembers` /
  `promoteCommunityMembers` / `demoteCommunityMembers`.
- **Invites**: `getCommunityInviteLink` / `revokeCommunityInvite` /
  `acceptCommunityInvite` / `getCommunityInviteInfo`.
- **CLI**: `community list|info|create|leave|name|description|linked|link|unlink|group|members|invite`.
- New types: `CommunityInfo`, `LinkedGroup`, `CreateCommunityResult`, `CommunityOperationResult`.

### Notes

- Community admin (settings: announce-only/member-add/join-approval/ephemeral,
  and join-request approve/reject) is deferred to a future phase alongside the
  equivalent group-admin work.

## [1.8.0] - 2026-07-07

**Status posting + business extras** - All additive.

### Added

#### Status / Stories

- `postTextStatus(text, recipients?, opts?)` - text status (backgroundColor, font)
- `postImageStatus(image, recipients?, opts?)` / `postVideoStatus(video, ...)` - media status (caption)
- `recipients` sets the audience (`statusJidList`); when omitted it defaults to
  all individual contacts in the store.
- **CLI**: `story text | image | video` (named `story` to avoid the existing
  `status` connection-status command).

#### Business extras (WhatsApp Business)

- `updateBusinessProfile(updates)` - address, `websites[]`, email, description, hours
- `updateCoverPhoto(image)` (returns a cover id) / `removeCoverPhoto(id)`
- `getOrderDetails(orderId, tokenBase64)` - order details (token comes from a
  received order message)
- `addQuickReply({ shortcut, message, keywords? })` / `removeQuickReply(timestamp)`
- **CLI**: `business profile […]` and `business cover set|remove`
  (order details + quick replies are library-only).
- New types: `PostStatusOptions`, `BusinessProfileUpdate` (+ `BusinessHours`/`BusinessHoursDay`), `CoverPhotoResult`, `OrderInfo` (+ `OrderProductInfo`), `QuickReplyInput`.

## [1.7.2] - 2026-07-07

**REPL quoted-argument fix** - Quoted multi-word arguments (e.g. captions) no
longer get split apart in the interactive REPL.

### Fixed

- **REPL command parsing broke quoted multi-word args**: the REPL split raw
  input on whitespace only (`commandInput.split(/\s+/)`), so
  `send image <phone> <path> "Ini ok"` produced two broken tokens (`"Ini` and
  `ok"`) instead of one caption. Added a quote-aware tokenizer (respects
  `"..."` and `'...'`) used for REPL command dispatch. One-shot CLI usage
  (`npx miaw-cli ...`) was unaffected — the shell already handles quoting there.

## [1.7.1] - 2026-07-07

**Outbound message capture** - Messages you send now appear in the message store
and `get messages`.

### Fixed

- **Outbound messages missing from `getChatMessages` / CLI `get messages`**: the
  `messages.upsert` handler dropped every upsert whose type was not `notify`, but
  Baileys tags our own sends — and any message flushed from the offline/reconnect
  backlog — as `append`. The upsert `type` is a live-vs-backlog signal, **not** a
  direction signal (direction is `key.fromMe`). Both `notify` and `append` are now
  processed, so messages you send (via miaw/CLI **or** from your phone / another
  linked device) are stored under the chat and returned by `getChatMessages`
  (shown as "Me" in the CLI `get messages` output). As a side effect, this also
  stops **inbound** messages that arrive in the offline backlog on reconnect from
  being silently dropped.
- Stored messages are now **deduplicated by id** on insert, so a message
  re-delivered via multiple routes (our send echo, reconnect backlog, history
  sync) is stored only once.

### Notes

- Outbound (`fromMe`) messages are **stored but not emitted** on the `message`
  event, so existing bots don't reply to their own sends. The `message` event now
  fires only for newly-stored **inbound** messages. Behavior change: a message you
  send live from your phone previously emitted `message`; it is now stored silently
  (still visible via `getChatMessages` / `get messages`). No new events were added.

## [1.7.0] - 2026-07-07

**Chat management** - Inbox-style automation via `socket.chatModify`. All additive.

### Added

- Chat operations (take a JID or phone number), returning `ChatOperationResult`:
  - `archiveChat` / `unarchiveChat`
  - `pinChat` / `unpinChat`
  - `muteChat(jid, durationMs?)` / `unmuteChat` (default 8h; stored as an absolute
    mute-end timestamp)
  - `markChatRead` / `markChatUnread` (whole-chat; distinct from per-message
    `markAsRead`)
  - `clearChat` / `deleteChat`
- Message operations: `starMessage(message)` / `unstarMessage(message)`.
- **CLI**: `chat archive|unarchive|pin|unpin|mute|unmute|read|unread|clear|delete <jid|phone>`.
- New `ChatOperationResult` type; `isMuted?` added to `ChatInfo`.

### Notes

- `archive` / `clear` / `delete` / `markChatRead` require the chat's last message
  (`lastMessages`), pulled from the in-memory message store — less reliable for a
  chat with no synced/received messages yet.
- `star` / `unstar` are library-only (they operate on a message object, not a JID).

## [1.6.1] - 2026-07-07

**Fresh-login fix + connection hardening** - Restores QR/pairing registration
after WhatsApp's ~2026-06-29 server-side change, and makes connection failures
fast and honest instead of a silent 120s timeout.

### Fixed

- **Fresh registration rejected with 428 (no QR)**: WhatsApp now rejects the
  legacy "Desktop" client identity (`webSubPlatform` DARWIN/WIN32) during
  registration. The default browser tuple changed from
  `Browsers.macOS("Desktop")` to `Browsers.macOS("Chrome")`, which still pairs.
  Already-paired sessions reconnect without re-pairing. Note: the linked device
  now shows as "Chrome (Mac OS)" on the phone, and history sync may be
  shallower than the old Desktop identity delivered.
  ([Baileys #2671](https://github.com/WhiskeySockets/Baileys/issues/2671),
  [#2677](https://github.com/WhiskeySockets/Baileys/issues/2677))
- **CLI hid connection failures**: a connection closed before QR/ready now
  surfaces immediately (e.g. `Connection closed (428: connectionClosed)`)
  instead of blocking for the full 120s connection timeout and reporting a
  misleading `state: connecting`.
- **Reconnect storm**: reconnection now uses exponential backoff
  (3s → 6s → … capped at 60s) instead of a flat 3s, and never-registered
  sessions stop after 5 attempts with an `error` event — previously a
  persistent pre-QR rejection fired ~40 registration attempts per 2 minutes
  and risked rate-limiting the IP.
- **Stale WA version**: version resolution now prefers the real current
  WhatsApp Web version (`fetchLatestWaWebVersion`) with fallback to
  `fetchLatestBaileysVersion` and the bundled default, guarded by an 8s
  timeout and cached across reconnects.

### Added

- New `browser` option on `MiawClientOptions` (`[os, browserName, version]`)
  to override the client identity tuple without a library release.
- `disconnected` event now carries the Baileys `DisconnectReason` status code
  as a second argument: `(reason?: string, statusCode?: number)`.

## [1.6.0] - 2026-06-27

**Rich messages + pairing-code auth** - The standard message types every
comparable WhatsApp library ships, plus QR-free authentication. All additive.

### Added

- **Rich message types** (thin `sendMessage` wrappers):
  - `sendLocation(to, latitude, longitude, opts?)` - share a location
  - `sendContact(to, contacts, opts?)` - share contact card(s) as vCards
    (single object or array)
  - `sendSticker(to, sticker, opts?)` - send a WebP sticker
  - `sendPoll(to, name, options, opts?)` - send a poll (selectableCount, ≥2 options)
  - `mentions` option on `sendText` / `sendImage` / `sendVideo` (group @mentions)
- **Poll-vote reading** - a `messages.update` handler decodes incoming votes
  (`getAggregateVotesInPollMessage`) and emits a new `poll_vote` event with the
  aggregated tally.
- **Pairing-code authentication** - new `usePairingCode` + `phoneNumber` options;
  on a fresh session miaw requests an 8-char code and emits the new
  `pairing_code` event (QR suppressed). Headless/server friendly.
- **CLI**: `send location | contact | poll | sticker` subcommands.
- New types: `ContactCard`, `SendLocationOptions`, `SendContactOptions`,
  `SendStickerOptions`, `SendPollOptions`, `PollVoteUpdate`; new events
  `poll_vote` and `pairing_code`.

## [1.5.0] - 2026-06-26

**Native LID management** - Adopt Baileys 7.0.0-rc13's native LID infrastructure
(`signalRepository.lidMapping`) as a resolution layer behind the existing LRU
cache. Fully additive — synchronous `resolveLidToJid` / `getPhoneFromJid` are
unchanged.

### Added

- `resolveLidToJidAsync()` / `getPhoneFromJidAsync()` - async LID resolution that
  consults Baileys' native LID store (`getPNForLID`, server/USync-backed) on a
  local cache miss and back-fills the cache.
- `resolveLidsToPhones(lids)` - bulk resolution: cache hits served locally, the
  remaining misses sent in a single `getPNsForLIDs` query.
- `getLidForPhone(phone)` - reverse resolution (phone number → LID) via
  `getLIDForPN`, seeding the local cache.
- Inbound `messages.upsert` now falls back to the native store when a sender's
  `@lid` is not yet cached, improving `senderPhone` resolution.
- `LidMapping` type exported for typing native LID mappings / `lidPnMappings`.

### Changed

- JIDs returned by the native store (which are device-specific, e.g.
  `6281234567890:0@s.whatsapp.net`) are normalized via `jidNormalizedUser`
  before caching, so `message.from` and `messagesStore` keys stay consistent
  with every other resolution path.

- History sync now ingests the dedicated `lidPnMappings` array Baileys provides
  on `messaging-history.set` (previously ignored) as a high-confidence source.
- `makeWASocket` sets `enableAutoSessionRecreation: true` explicitly (already the
  rc13 default) to document reliance on Baileys' automatic PN↔LID session
  migration; no behavior change.

### Notes

- `signalRepository.migrateSession` is intentionally **not** wrapped — Baileys
  already calls it internally on message decode, so a manual method would be
  redundant.

## [1.4.1] - 2026-06-26

**Baileys upgrade** - Move to the latest Baileys release (7.0.0-rc13).

### Changed

- Upgraded `@whiskeysockets/baileys` from `7.0.0-rc.9` to `7.0.0-rc13` (pinned
  exactly). Picks up security fixes (GHSA-qvv5-jq5g-4cgg, a protocolMessage parse
  regression), performance/stability work, and libsignal published to the npm
  registry. No public API changes.

### Fixed

- LID->phone resolution now reads `Contact.phoneNumber` / `Chat.pnJid` for
  LID-keyed entries. Baileys rc10 removed the `Contact.jid` field, which the
  mapping builders still relied on, so mappings derived from contacts/chats were
  silently dropped.
- Message LID->phone resolution now uses the rc13 message-key alt fields
  (`remoteJidAlt` / `participantAlt` / `addressingMode`). rc13 no longer sets
  `senderPn` / `participantPn` / `senderLid` on keys, so for privacy/LID accounts
  the per-message mapping never fired and `senderPhone` came back empty. Applied
  on both the live (`messages.upsert`) and history-sync paths, and in
  `MessageHandler.normalize`.
- `BaileysMessage.message` is now typed `... | null` to match Baileys (which
  emits `null` messages for protocol/placeholder entries).
- Repaired pre-existing unit/integration test fixtures that no longer compiled
  under strict typing (missing message `type`, incomplete `createProduct` input).
- `05-media-send` integration suite used `__dirname`, which is undefined under the
  ESM/ts-jest setup, so the suite failed to run. Derived it from `import.meta.url`.

### Verified

- Live integration run against Baileys rc13: messaging, media send/download,
  contacts, groups, presence, business, profile, and inbound `senderPhone`
  resolution (including the rc13 alt-field path) confirmed working. Unit suite
  113/113. Known live-only gaps: newsletter create id (upstream), and tests that
  require an inbound message / second party.

**CLI Major Expansion** - Business features, contact/profile management, and complete messaging commands

### Added

#### CLI Messaging Commands

- `send video <phone> <path>` - Send video files with optional caption
  - `--caption` - Add caption to video
  - `--gif` - Send as GIF (loops, no audio)
  - `--ptv` - Send as video note (circular format)
- `send audio <phone> <path>` - Send audio files
  - `--ptt` - Send as voice note (push-to-talk)
- `media download <jid> <messageId> <output>` - Download media from messages

#### CLI Business Commands

- `label add <name> [--color <color>]` - Create or edit labels
- `label chats <labelId>` - List chats with a specific label
- `label chat add <jid> <labelId>` - Add label to a chat
- `label chat remove <jid> <labelId>` - Remove label from a chat
- `catalog list [jid]` - List products in catalog
- `catalog collections [jid]` - List catalog collections
- `catalog product create <name> <price> <currency>` - Create a product
- `catalog product update <productId>` - Update a product
- `catalog product delete <productId>` - Delete a product

#### CLI Contact Commands

- `contact list` - List all contacts
- `contact info <jid>` - Get contact information
- `contact business <jid>` - Get business profile
- `contact picture <jid>` - Get profile picture URL
- `contact add <phone> <name>` - Add a contact
- `contact remove <phone>` - Remove a contact

#### CLI Profile Commands

- `profile picture set <path>` - Set profile picture
- `profile picture remove` - Remove profile picture
- `profile name set <name>` - Set display name
- `profile status set <status>` - Set status message

### Changed

- **Help system** - Added topic-specific help sub-commands (`help send`, `help group`, etc.)
- **Autocomplete** - Enhanced tab completion for all new commands and flags
- **CLI statistics** - 63 commands implemented (up from 60), 59% coverage

---

## [1.3.0] - 2026-03-13

**Proxy support** - route a WhatsApp connection through a proxy, per instance.

_Backfilled: this release shipped in commit `8def495` but was never recorded here._

### Added

- `proxy` option on `MiawClientOptions`, accepting a URL string or a `ProxyConfig`
  object (`{ url, username?, password? }`). Supports HTTP, HTTPS, SOCKS4, and SOCKS5.
- `createProxyAgents()` and `validateProxyConfig()` in `src/utils/proxy-agent.ts`.
  Dual-agent approach: `https-proxy-agent` / `socks-proxy-agent` for the WebSocket
  transport, `undici`'s `ProxyAgent` for media upload/download.
- `agent` and `fetchAgent` escape-hatch options for supplying custom transports.
- `MiawClient.getProxyInfo()` for inspecting the active proxy.
- `--proxy <url>` CLI flag.

### Notes

- SOCKS proxies tunnel the WebSocket but not media transfers: Node's `fetch()` needs an
  undici dispatcher and undici has no SOCKS transport, so media falls back to a direct
  connection.

## [1.2.0] - 2026-01-20

**Code quality release** - configurable timeouts, validation utilities, and type safety.

_Backfilled: this release shipped in commit `2e922d2` but was never recorded here._

### Added

- Configurable timeouts and exported `TIMEOUTS` / `THRESHOLDS` constants.
- Validation utilities and type-guard helpers (`isError`, `getErrorMessage`,
  `isBaileysMessage`, `isBaileysMessageUpsert`).
- Custom logger support.
- CLI: `send video`, `send audio`, `media download`; topic-specific help sub-commands
  and expanded autocomplete.

### Changed

- Type-safety improvements throughout; 14 of 15 issues from the code review report
  resolved. No breaking changes.

## [1.1.0] - 2026-01-02

**Baileys v7 Migration** - ESM-only release with improved session stability

### BREAKING CHANGES

- **ESM-only** - Package now uses `"type": "module"`. CommonJS `require()` is no longer supported.
- **Node.js >= 18.0.0** required

### Fixed

- **Session reconnection issue** - Fixed bug where app couldn't reconnect after QR scan and restart without re-pairing
- Includes fixes from Baileys v7: #1735, #1822, #1663, #1697

### Changed

- **Baileys** upgraded from v6.7.21 to v7.0.0-rc.9
- TypeScript target updated to ES2022
- All imports now use `.js` extensions for ESM compatibility
- Node.js built-in imports use `node:` prefix

### Migration

For users upgrading from v1.0.x:

```typescript
// No code changes needed if already using ESM imports
import { MiawClient } from "miaw-core";

// If using CommonJS, migrate to ESM:
// Before (CommonJS - no longer supported):
// const { MiawClient } = require('miaw-core');

// After (ESM):
import { MiawClient } from "miaw-core";
```

Ensure your `package.json` has `"type": "module"` or use `.mjs` file extension.

---

## [1.0.0] - 2025-12-24

**First Stable Release!** 🎉

This is the first stable release of Miaw Core. After 9 pre-releases, the API is now stable and ready for production use.

### Stability Guarantee

- **No breaking changes** in v1.x.x releases
- New features will be additive only
- Deprecations will be marked at least 1 minor version before removal
- Migration guides provided for any breaking changes in v2.x

### What's New Since v0.9.1

#### LID Cache Management

- `getLidCacheSize()` - Get current LID to JID cache size
- `clearLidCache()` - Clear the LID cache
- `getLidMappings()` - Returns `Record<string, string>` instead of `Map`

#### Resource Cleanup

- `dispose()` - Properly clean up resources before shutdown
- Recommended to call on process exit for clean session save

#### Performance Improvements

- LID mappings now use LRU cache with max size of 1000 entries
- Automatic eviction of least recently used mappings
- Improved memory management for long-running bots

### API Surface

81 public methods across 10 categories:

- Core Client (7 methods)
- Messaging (6 methods)
- Media (5 methods)
- Contact Info (5 methods)
- Group Management (11 methods)
- Profile Management (4 methods)
- Label Operations (5 methods, Business only)
- Catalog Operations (5 methods, Business only)
- Newsletter Operations (17 methods)
- Contact Management (2 methods)
- LID Mapping (6 methods)
- UX Features (6 methods)

### Documentation

- API Stability Review (`docs/API_STABILITY_REVIEW.md`)
- Comprehensive examples (11 basic + 2 real-world examples)
- Migration guide with version compatibility matrix
- Complete type definitions with TypeScript strict mode

### Testing

- 68 unit tests (100% passing)
- 144 integration tests (require WhatsApp authentication)
- Full test coverage for all API methods

### Known Changes from v0.9.x

- `getLidMappings()` now returns `Record<string, string>` instead of `Map`
  - Use `Object.entries()` or Object methods instead of Map methods

## [0.9.1] - 2025-12-24

### Added

#### Examples

- `01-basic-bot.ts` - Core client, QR authentication, echo bot (v0.1.0)
- `02-media-bot.ts` - Media sending and downloading (v0.2.0)
- `03-message-context.ts` - Reply, edit, delete, reactions (v0.3.0)
- `04-validation-social.ts` - Number validation, contact/group info (v0.4.0)
- `05-ux-polish.ts` - Read receipts, typing, presence (v0.5.0)
- `06-advanced-messaging.ts` - Reactions, forward, edit, delete (v0.6.0)
- `07-group-management.ts` - Full group admin features (v0.7.0)
- `08-profile-management.ts` - Profile picture, name, status (v0.8.0)
- `09-business-social.ts` - Labels, catalog, newsletter, contacts (v0.9.0)
- `examples/README.md` - Examples overview and usage guide

### Changed

- Updated README.md with v0.9.0 capabilities and changelog link

## [0.9.0] - 2025-12-24

### Added

#### Label Operations (WhatsApp Business only)

- `addLabel()` - Create or edit labels
- `addChatLabel()` - Add a label to a chat
- `removeChatLabel()` - Remove a label from a chat
- `addMessageLabel()` - Add a label to a message
- `removeMessageLabel()` - Remove a label from a message
- `LabelColor` enum - 20 predefined colors
- `PredefinedLabelId` enum - 5 WhatsApp predefined labels
- `Label`, `LabelOperationResult` types

#### Catalog/Product Operations (WhatsApp Business only)

- `getCatalog()` - Fetch product catalog with pagination support
- `getCollections()` - Fetch catalog collections
- `createProduct()` - Add new products to catalog
- `updateProduct()` - Modify existing products
- `deleteProducts()` - Remove products from catalog
- `Product`, `ProductCollection`, `ProductCatalog`, `ProductOperationResult`, `ProductOptions` types

#### Newsletter/Channel Operations

- `createNewsletter()` - Create WhatsApp channels/newsletters
- `getNewsletterMetadata()` - Get newsletter information
- `followNewsletter()` - Follow/subscribe to newsletters
- `unfollowNewsletter()` - Unsubscribe from newsletters
- `muteNewsletter()` - Mute newsletter notifications
- `unmuteNewsletter()` - Unmute newsletter notifications
- `updateNewsletterName()` - Update newsletter name
- `updateNewsletterDescription()` - Update newsletter description
- `updateNewsletterPicture()` - Update newsletter cover image
- `removeNewsletterPicture()` - Remove newsletter cover image
- `reactToNewsletterMessage()` - React to newsletter posts
- `fetchNewsletterMessages()` - Get newsletter message history
- `subscribeNewsletterUpdates()` - Subscribe to live newsletter updates
- `getNewsletterSubscribers()` - Get subscriber count
- `getNewsletterAdminCount()` - Get admin count
- `changeNewsletterOwner()` - Transfer newsletter ownership
- `demoteNewsletterAdmin()` - Demote a newsletter admin
- `deleteNewsletter()` - Delete a newsletter
- `NewsletterMetadata`, `NewsletterMessage`, `NewsletterMessagesResult`, `NewsletterOperationResult`, `NewsletterSubscriptionInfo` types

#### Contact Management

- `addOrEditContact()` - Add or update contacts
- `removeContact()` - Remove contacts
- `ContactData`, `ContactOperationResult` types

#### Tests

- Integration tests for all v0.9.0 features (`12-business-features.test.ts`, `13-newsletter-features.test.ts`)

## [0.8.0] - 2025-12-21

### Added

- **Profile Picture Management**

  - `updateProfilePicture()` - Update your own profile picture (file path, URL, or Buffer)
  - `removeProfilePicture()` - Remove your profile picture

- **Profile Information**

  - `updateProfileName()` - Update your display name (push name)
  - `updateProfileStatus()` - Update your "About" text

- **New Types**

  - `ProfileOperationResult` - Result type for profile operations (success/error)

- **Integration Tests**
  - Profile management tests for all v0.8.0 features

## [0.7.0] - 2025-12-21

### Added

- **Group Creation**

  - `createGroup()` - Create new WhatsApp groups with initial participants
  - Returns `CreateGroupResult` with group JID and metadata

- **Participant Management**

  - `addParticipants()` - Add members to a group (requires admin)
  - `removeParticipants()` - Remove members from a group (requires admin)
  - `leaveGroup()` - Leave a group
  - Returns `ParticipantOperationResult[]` with status for each participant

- **Admin Management**

  - `promoteToAdmin()` - Promote members to group admin
  - `demoteFromAdmin()` - Demote admins to regular members

- **Group Settings**

  - `updateGroupName()` - Change group name/subject
  - `updateGroupDescription()` - Set or clear group description
  - `updateGroupPicture()` - Change group profile picture

- **Group Invites**

  - `getGroupInviteLink()` - Get group invite link (https://chat.whatsapp.com/...)
  - `revokeGroupInvite()` - Revoke current link and get new one
  - `acceptGroupInvite()` - Join group via invite code or URL
  - `getGroupInviteInfo()` - Preview group info before joining

- **New Types**

  - `ParticipantOperationResult` - Result of add/remove/promote/demote operations
  - `CreateGroupResult` - Result of group creation with metadata
  - `GroupOperationResult` - Generic success/error result for group operations
  - `GroupInviteInfo` - Group preview info from invite code

- **Integration Tests**
  - Group management tests for all v0.7.0 features

## [0.6.0] - 2025-12-14

### Added

- **Send Reactions**

  - `sendReaction()` - Send emoji reactions to messages (e.g., '❤️', '👍')
  - `removeReaction()` - Remove your reaction from a message

- **Forward Messages**

  - `forwardMessage()` - Forward any message to another chat

- **Edit Messages**

  - `editMessage()` - Edit your own messages (within WhatsApp's 15-minute window)

- **Delete Messages**
  - `deleteMessage()` - Delete messages for everyone (your own messages)
  - `deleteMessageForMe()` - Delete messages locally (only for yourself)

## [0.5.0] - 2025-12-14

### Added

- **Read Receipts**

  - `markAsRead()` - Mark messages as read (send read receipt)
  - Returns boolean indicating success

- **Typing & Recording Indicators**

  - `sendTyping()` - Send "typing..." indicator to a chat
  - `sendRecording()` - Send "recording audio..." indicator
  - `stopTyping()` - Stop typing/recording indicator (send paused state)
  - Works with both individual contacts and groups

- **Presence Management**

  - `setPresence()` - Set bot's online/offline status ('available' or 'unavailable')
  - `subscribePresence()` - Subscribe to contact's presence updates
  - `presence` event - Emitted when subscribed contact's presence changes

- **New Types**

  - `PresenceStatus` - Union type for 'available' | 'unavailable'
  - `PresenceUpdate` - Presence notification data (jid, status, lastSeen)

- **Integration Tests**
  - UX polish tests for all v0.5.0 features

## [0.4.0] - 2025-12-14

### Added

- **Contact Validation**

  - `checkNumber()` - Verify if phone number is on WhatsApp
  - `checkNumbers()` - Batch check multiple phone numbers
  - Returns `CheckNumberResult` with exists flag and JID

- **Contact Information**

  - `getContactInfo()` - Fetch contact info including status
  - `getBusinessProfile()` - Get business account profile details
  - `getProfilePicture()` - Get profile picture URL (supports low/high res)

- **Group Information**

  - `getGroupInfo()` - Fetch group metadata (name, description, settings)
  - `getGroupParticipants()` - List all group members with roles

- **New Types**

  - `CheckNumberResult` - Result of number validation
  - `ContactInfo` - Contact information structure
  - `BusinessProfile` - Business profile data
  - `GroupInfo` - Group metadata
  - `GroupParticipant` - Group member with role

- **Integration Tests**
  - Contact validation tests
  - Group info tests

## [0.3.0] - 2025-12-14

### Added

- **Reply to Messages (Quoted)**

  - All send methods now support `quoted` option
  - Pass `MiawMessage` to reply to specific messages
  - Works with `sendText()`, `sendImage()`, `sendDocument()`, `sendVideo()`, `sendAudio()`

- **Edit Notifications**

  - `message_edit` event when messages are edited
  - `MessageEdit` type with messageId, chatId, newText, editTimestamp

- **Delete Notifications**

  - `message_delete` event when messages are deleted/revoked
  - `MessageDelete` type with messageId, chatId, fromMe, participant

- **Reactions**

  - `message_reaction` event when messages receive reactions
  - `MessageReaction` type with messageId, chatId, reactorId, emoji, isRemoval

- **New Types**

  - `MessageEdit` - Edit notification data
  - `MessageDelete` - Delete notification data
  - `MessageReaction` - Reaction notification data

- **Integration Tests**
  - Message context tests for all v0.3.0 features

### Changed

- `SendTextOptions.quoted` now accepts `MiawMessage` instead of string
- `SendImageOptions.quoted`, `SendDocumentOptions.quoted`, `SendVideoOptions.quoted`, `SendAudioOptions.quoted` now accept `MiawMessage`

## [0.2.0] - 2025-12-14

### Added

- **Media Sending Methods**

  - `sendImage()` - Send images with caption and view-once support
  - `sendDocument()` - Send documents with auto-mimetype detection
  - `sendVideo()` - Send videos with caption, GIF playback, and PTV (video notes)
  - `sendAudio()` - Send audio with PTT (voice notes) support

- **Media Download**

  - `downloadMedia()` - Download media from received messages as Buffer

- **Media Metadata**

  - `MediaInfo` type with full metadata extraction
  - Support for mimetype, fileSize, dimensions, duration
  - PTT detection for voice notes
  - GIF playback detection for videos
  - View-once message detection

- **New Types**

  - `MediaSource` - Flexible input type (path/URL/Buffer)
  - `SendImageOptions`, `SendDocumentOptions`, `SendVideoOptions`, `SendAudioOptions`
  - `MediaInfo` - Media metadata interface

- **Integration Tests**
  - Media sending tests for all media types
  - Media download tests

### Changed

- Enhanced `MessageHandler.normalize()` with media metadata extraction
- `MiawMessage` now includes optional `media` field for metadata

### Removed

- Removed unused `SessionStorage` utility (`src/utils/storage.ts`)

## [0.1.0] - 2025-11-19

### Added

- **Core Client**

  - `MiawClient` class with event-driven architecture
  - Connection management with auto-reconnection
  - Session persistence using Baileys multi-file auth state
  - Multiple instance support with isolated sessions

- **Messaging**

  - `sendText()` - Send text messages to individuals and groups
  - Message normalization with `MiawMessage` format
  - Support for @s.whatsapp.net, @lid, @g.us JID formats

- **LID Support**

  - Handle WhatsApp's @lid privacy format
  - LID to phone number mapping
  - `resolveLidToJid()`, `getPhoneFromJid()`, `registerLidMapping()`

- **Events**

  - `qr` - QR code for authentication
  - `ready` - Client connected and ready
  - `message` - Incoming message received
  - `disconnected` - Client disconnected
  - `reconnecting` - Reconnection attempt
  - `error` - Error occurred
  - `session_saved` - Session persisted

- **Developer Experience**
  - Full TypeScript support with strict mode
  - Comprehensive type definitions
  - Debug logging option

### Dependencies

- @whiskeysockets/baileys ^6.7.21
- @hapi/boom ^10.0.1
- pino ^8.19.0

[0.6.0]: https://github.com/biji-dev/miaw-core/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/biji-dev/miaw-core/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/biji-dev/miaw-core/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/biji-dev/miaw-core/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/biji-dev/miaw-core/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/biji-dev/miaw-core/releases/tag/v0.1.0
