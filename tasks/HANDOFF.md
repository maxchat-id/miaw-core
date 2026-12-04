# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04, ke-9) — T8 selesai, commit `2469f8b`

- Interface `MessageStore.prune(before: number /* unix detik */): Promise<number>` — buang semua pesan
  ts < before (placeholder + poll ikut), return jumlah terhapus.
- Memory: prune sungguhan (sinkron, dibungkus Promise) — dipakai sebagai cache sqlite; client **tidak**
  memanggilnya di mode memory (batas jumlah #15 tetap).
- Sqlite: cache + pending di-prune sinkron di awal (sebelum chunk pertama), lalu
  `DELETE … WHERE seq IN (SELECT seq … WHERE ts < ? LIMIT 5000)` berulang, `setImmediate` antar chunk,
  berhenti bila store di-close di tengah, lalu `PRAGMA incremental_vacuum`. Gagal → `reportFailure`, tidak throw.
  Field privat `migrating` (selalu false) → prune return 0; T9 yang menyetelnya.
- `MiawClient`: opsi `messageRetentionDays` (default 90 = `CACHE_CONFIG.MESSAGE_RETENTION_DAYS`, tak valid → 90,
  `0` = off). `connect` sqlite: `open()` → `startMessageRetention()` = prune sekarang + `setInterval` 1 jam
  `unref` (`TIMEOUTS.MESSAGE_RETENTION_INTERVAL`), timer dibuat sekali, dihapus di `performDispose`.
  Prune berantai di `messageRetentionRun` (satu per satu, error → log warn). `setMessageRetentionDays(n)`
  publik: `RangeError` bila bukan integer ≥0, lalu prune langsung (return Promise). `RuntimeOptions.messageRetentionDays`
  di get/setRuntimeOptions (validasi sebelum key lain diubah).
- Keputusan baru: Decisions log plan.md baris T8 (memory prune sungguhan, `put` tidak menolak ts lama,
  setter langsung prune).
- Bukti: `tests/unit` 31 suite / 593 test hijau, `tsc --noEmit`, `npm run lint`, `npm run build` bersih,
  `dist` tanpa import statis `node:sqlite`.

## 2. File berubah (commit `2469f8b`)

- `src/utils/message-store.ts` — `prune` di interface.
- `src/utils/memory-message-store.ts` — `prune`.
- `src/utils/sqlite-message-store.ts` — `PRUNE_CHUNK`, statement `prune`, `migrating`, `prune()`.
- `src/client/MiawClient.ts` — opsi, `startMessageRetention`/`runMessageRetention`/`setMessageRetentionDays`,
  timer di dispose, runtime options.
- `src/constants/cache.ts`, `src/constants/timeouts.ts`, `src/types/index.ts` — default, interval, tipe.
- `tests/unit/message-store-contract.test.ts` — prune konsisten di semua baca (kedua impl), prune setelah close.
- `tests/unit/sqlite-message-store.test.ts` — chunk >5000 + `chat_counts` = GROUP BY, vacuum, cache, pending,
  close di tengah, `migrating`.
- `tests/unit/message-store-client.test.ts` — `makeClient` default `messageRetentionDays: 0` (pesan test ts 1970);
  default/validasi, prune saat open + timer unref, setter langsung prune, 0 = off, runtime options, memory diabaikan, dispose.
- `tasks/{HANDOFF,plan,todo}.md`.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris T7 (paging = metode `page`, `close()` di `dispose` + cek epoch poll vote → T10).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal.
- miaw-api belum tahu `RuntimeOptions.messageRetentionDays` (schema respons runtime options bisa menolak
  field baru) → T10 (O7, 4 schema).
- Prune saat disk penuh: DELETE bisa gagal → hanya dilaporkan sekali per episode (`failing`), dicoba lagi jam berikutnya.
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

## 5. Next task: T9 — migrasi `messages.json` → SQLite

Lihat plan.md Remediasi T4 butir 7 + plan-review-1.md (O1/O3a/D2/D8). Langkah pertama:
1. Saat `open()` sqlite dan ada `messages.json` dan/atau `messages.json.untrimmed` (`src/client/MiawClient.ts:4693`)
   → impor **union** (`messages.json` dulu, lalu `.untrimmed`) lewat `put` (dedup + upgrade placeholder),
   transaksi per 5000 pesan + `meta.migration_progress` (posisi byte per file), resume dari progress.
   Reader async resumable (posisi byte + state parser; kini `readMessageStoreFile` sinkron di
   `src/utils/message-store.ts`), yield antar batch. File asli **tidak** di-rename; `meta.migrated_json` =
   size+mtime keduanya → file berubah diimpor ulang (dedup).
2. Field `migrating` di `SqliteMessageStore` = true selama migrasi (prune sudah menunggu); `destroy`/`close`
   menunggu batch berjalan lalu berhenti; `connect` await migrasi sebelum `makeWASocket` (invarian + test).
3. Maks 2 migrasi bersamaan per proses (D8); progress di-log.

Acceptance: migrasi union benar (dedup, placeholder di-upgrade), resume setelah kill di tengah, file
berubah diimpor ulang, prune tertahan selama migrasi, `tests/unit` hijau, build + lint bersih.

## 6. Perintah test

Modul tersentuh T7/T8 (cepat):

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
