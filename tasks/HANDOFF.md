# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04, ke-8) — T7 selesai, commit `c18a1d1`

- Interface `MessageStore.page(chat,{limit,before}) → {messages,nextCursor?}` (metode baru, bukan overload
  `list`): non-placeholder, `limit` terbaru lebih tua dari `before`, urut `(ts,seq)` naik. Cursor opaque
  base64url `ts:seq` (`encodeCursor`/`decodeCursor`, cursor asing → `RangeError`). Memory: `seq` via
  `WeakMap`, ikut ke pesan pengganti saat upgrade/`update` (sama seperti baris DB). Sqlite: query DB
  (`placeholder=0`, `LIMIT limit+1`), pending ikut dengan seq virtual di belakang semua baris DB.
- Warm cache (O5): `SqliteMessageStore.open()` mengisi cache dengan ≤`maxMessagesPerChat` terbaru per chat,
  total ≤`maxStoredMessages` (window `row_number()` di index `(chat_jid,ts,seq)`, payload hanya baris terpilih).
- `MiawClient`: opsi `messageStore: "memory"|"sqlite"` (default memory); constructor throw
  `MessageStoreUnavailableError` bila sqlite dan Node <22.13; field `messageStore: MessageStore` +
  `createMessageStore()` + getter `memoryStore`. `connect`: sqlite → `open()`, memory → `loadMessagesFromFile()`;
  `MessageStoreUnavailableError` → `disconnected` + `error`, tanpa `scheduleReconnect`. `onError` store →
  log `code` + emit `error` (hanya bila ada listener: dipanggil dari dalam `put`). Checkpoint JSON
  (`saveMessagesToFile`/`persistMessagesThrough`/snapshot/load) hanya saat memory. History sync dibungkus
  `transaction()`. `invalidateSessionData` → `destroy()` lalu store baru (sqlite: belum open sampai `connect`).
- `getChatMessages(jid, {limit,before}?)`: tanpa opsi = isi cache (tidak berubah); dengan opsi = `page`,
  `limit` clamp 1..500 (trunc), default 50, + `nextCursor`; cursor salah → `success:false`.
- `getStoredMessage(id, chatJidOrPhone?)` (publik, sinkron): `findMessages` (seluruh store), filter chat persis
  lalu alias @lid (`mayBelongToChat`), salinan dangkal (O6).
- CLI: `media download` → `getStoredMessage`; `get messages --limit N` → `getChatMessages(jid,{limit})` (kini
  N **terbaru** dari seluruh store, dulu N pertama dari cache), total dari `getMessageCounts()`.
- Export: `FetchChatMessagesOptions`, `MessageStoreError`, `MessageStoreUnavailableError`,
  `MessageStoreErrorCode`, `isSqliteSupported`. `FetchChatMessagesResult.nextCursor`.
- Bukti: `tests/unit` 31 suite / 578 test hijau, `tsc` + `npm run lint` + `npm run build` bersih, `dist`
  tanpa import statis `node:sqlite`.

## 2. File berubah (commit `c18a1d1`)

- `src/utils/message-store.ts` — `page`, `MessagePage`/`PageOptions`/`MessagePosition`, cursor helper.
- `src/utils/memory-message-store.ts` — `page` + `seq` WeakMap.
- `src/utils/sqlite-message-store.ts` — `page`, warm cache di `open()`, statement `page`/`warm`.
- `src/client/MiawClient.ts` — opsi/flag, lifecycle open/destroy, transaction, paging, `getStoredMessage`.
- `src/types/index.ts`, `src/index.ts` — opsi, tipe, export.
- `src/cli/commands/get.ts`, `src/cli/commands/media.ts` — `--limit` paging, `getStoredMessage`.
- `tests/unit/message-store-contract.test.ts` — paging + cursor kedua impl.
- `tests/unit/sqlite-message-store.test.ts` — warm cache, paging melewati cache, pending di paging.
- `tests/unit/message-store-client.test.ts` — baru: flag, Node lama, open saat connect, DB korup tanpa
  reconnect, transaksi history, paging/clamp/cursor salah, `getStoredMessage` (+@lid, salinan), clearSession; kedua mode.
- `tasks/{HANDOFF,plan,todo}.md`.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris T7 (paging = metode `page`, `close()` di `dispose` + cek epoch poll vote → T10).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal. Interface belum punya `prune` (T8).
- `dispose()` belum `close()` store (`src/client/MiawClient.ts:1935` `performDispose`), `handlePollVote`
  belum cek `persistenceEpoch` (`src/client/MiawClient.ts:2691`, Remediasi 9) → T10.
- Setelah `clearSession()` mode sqlite, store baru belum terbuka (`src/client/MiawClient.ts:4244`): `put` =
  no-op (`"duplicate"`) sampai `connect`.
- `connect()` yang gagal di langkah auth (error generik, `autoReconnect:false`) meninggalkan state
  `connecting` — perilaku lama (catch di `src/client/MiawClient.ts:~516`); test me-reset state manual
  (`tests/unit/message-store-client.test.ts:251`).
- `update()` yang gagal ditulis hanya ter-report, tidak diantre (`src/utils/sqlite-message-store.ts:314`); hilang saat restart.
- Warm cache (`src/utils/sqlite-message-store.ts:455`) tidak menyertakan poll lama di luar batas per chat
  (memory load menyimpannya); `get` tetap jatuh ke DB.
- Docs (`docs/USAGE.md`, `docs/CLI.md`) belum menyebut `messageStore`, paging, `getStoredMessage` → T13.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); checkout miaw-api `fix/core-8-message-store-shutdown`;
  PR #15 belum dibuka; PR #14 masih open.

## 5. Next task: T8 — retensi + incremental vacuum

Langkah pertama:
1. `prune(olderThanSec)` di interface: sqlite `DELETE … WHERE seq IN (SELECT seq … WHERE ts < ? LIMIT 5000)`
   berulang, `setImmediate` antar chunk, lalu `PRAGMA incremental_vacuum`; memory no-op. Cache ikut dibuang
   dan baca dari cache menolak ts < cutoff aktif (Remediasi 8).
2. Opsi `messageRetentionDays` (default 90, `0` = off) + timer `unref` per instance (tiap 1 jam + sekali
   setelah open); `setMessageRetentionDays(n)` + `RuntimeOptions.messageRetentionDays` (validasi integer ≥0).
3. Status `migrating` menahan prune (dipakai T9) — cukup hook/flag.

Acceptance: setelah prune/ubah retensi `get`/`list`/`page`/`counts` langsung konsisten (kedua mode),
`chat_counts` = GROUP BY setelah prune, `tests/unit` hijau, build + lint bersih.

## 6. Perintah test

Modul tersentuh T7 (cepat):

```bash
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
```

Lengkap:

```bash
# miaw-core
npm run build
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit   # semua unit (npm test ikut integrasi)
npm run lint

# miaw-api (../miaw-api, branch fix/bound-message-store)
pnpm install && pnpm build && pnpm test
```

Jangan jalankan suite integrasi di dev-mis.
