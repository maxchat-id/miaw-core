# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04, ke-7) — T6 selesai, commit `fc99e89`

- `src/utils/sqlite-message-store.ts` (baru): `SqliteMessageStore` — `node:sqlite` lazy via
  `process.getBuiltinModule` (dist dicek: tidak ada import statis), `isSqliteSupported()` (≥22.13, untuk cek
  constructor `MiawClient` di T7), skema v1 (`seq` PK, unique parsial `(chat_jid,id) WHERE id<>''`, index
  `(chat_jid,ts,seq)`,`(id)`,`(ts)`, `chat_counts(total,visible)` + 3 trigger, `meta`), pragma
  `auto_vacuum=INCREMENTAL`, WAL, NORMAL, `mmap_size=0`, `cache_size` opsional. Hot cache = `MemoryMessageStore`.
  Dedup ke DB (SELECT placeholder lalu INSERT/UPDATE). Tulis gagal → cache + antrean `pending` ter-pin
  (maks 10.000, buang tertua), dedup cek antrean, flush di `put` berikutnya; `onError` sekali saat gagal +
  sekali saat mulai membuang, reset saat tulis sukses. Gagal di dalam `transaction` → rollback, tulisan
  transaksi masuk `pending`, sisa `fn` jalan autocommit. `close()` coba flush lalu tutup; `destroy()` hapus
  `messages.db{,-wal,-shm}`; setelahnya semua metode no-op, `open()` boleh lagi.
- `message-store.ts`: interface + `transaction`/`close`/`destroy` (`clear` keluar dari interface, tetap di
  `MemoryMessageStore`); `MessageStoreError` (`code`) + `MessageStoreUnavailableError`.
- `memory-message-store.ts`: `transaction` = `fn()`, `close`/`destroy` = `clear` + `put` → `"duplicate"`.
- Test: `tests/unit/message-store-contract.test.ts` (12 kasus × 2 impl), `tests/unit/sqlite-message-store.test.ts`
  (15: restart, dedup DB setelah evict, `chat_counts` = GROUP BY, pragma/index, DB korup →
  `MESSAGE_STORE_UNAVAILABLE`, destroy hapus file, disk penuh via `PRAGMA max_page_count`: emit sekali,
  dedup antrean setelah evict, pulih → ada setelah restart, batas antrean, transaksi gagal/throw).
- `@types/node` → `^22.20.7` (pnpm).
- Bukti: `tests/unit` 30 suite / 548 test hijau, `npm run build` + `npm run lint` bersih.

## 2. File berubah (commit `fc99e89`)

- `src/utils/sqlite-message-store.ts` — baru: store SQLite + hot cache + antrean pending.
- `src/utils/message-store.ts` — interface + `transaction/close/destroy`, kelas error berkode.
- `src/utils/memory-message-store.ts` — implementasi metode interface baru (no-op setelah close).
- `tests/unit/message-store-contract.test.ts` — suite kontrak dijalankan ke dua impl.
- `tests/unit/sqlite-message-store.test.ts` — perilaku khusus sqlite (restart, counts, disk penuh).
- `package.json`, `pnpm-lock.yaml` — `@types/node ^22.20.7` untuk tipe `node:sqlite`.
- `tasks/{HANDOFF,plan,todo}.md` — status T6, keputusan, next T7.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris 2026-12-04 terakhir (prune→T8, paging→T7, `update` gagal tidak diantre).

## 4. Setengah jalan / masalah diketahui

- Interface belum punya `prune` (T8) dan opsi `list(chat,{limit,before})` + `nextCursor` (T7, butuh `seq`
  di memory store). Field `MiawClient.messageStore` masih `MemoryMessageStore` (`src/client/MiawClient.ts:261`,
  dibuat `:335`) dan `invalidateSessionData` masih `clear()` (`:4192`) → ganti ke `destroy()` + store baru di T7.
- `MessageStoreError`/`MessageStoreUnavailableError`/`isSqliteSupported` belum di-export dari `src/index.ts` (T7).
- Cache sqlite belum dihangatkan saat open (O5, T7): setelah restart `list()` kosong sampai ada pesan baru.
- `update()` yang gagal ditulis hanya ter-report, tidak diantre (`src/utils/sqlite-message-store.ts:288-289`); hilang saat restart.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); checkout miaw-api `fix/core-8-message-store-shutdown`;
  PR #15 belum dibuka; PR #14 masih open.

## 5. Next task: T7 — wire `MiawClient` lewat interface + flag

Langkah pertama:
1. Opsi `messageStore: "memory"|"sqlite"` (miaw-api env `MESSAGE_STORE`); constructor throw bila sqlite dan
   `!isSqliteSupported()`; `connect` → `open()`, `MessageStoreUnavailableError` → `disconnected` + `error`, tanpa
   `scheduleReconnect` (Remediasi 6); `onError` → log `code` + emit `error`.
2. Field `messageStore: MessageStore`; checkpoint JSON hanya saat memory; history sync dibungkus `transaction()`;
   `invalidateSessionData` → `destroy()` sebelum `clearSession()`.
3. Paging `list(chat,{limit,before})` + `nextCursor` (D10, `seq` di memory), `getStoredMessage` salinan (O6),
   warm cache (O5), CLI `--limit` + `media.ts:33`. Export tipe/error di `src/types`/`src/index.ts`.

Acceptance: test lifecycle/paging/getStoredMessage di kedua mode, `tests/unit` hijau, build + lint bersih.

## 6. Perintah test

```bash
# miaw-core
npm run build
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit   # semua unit (npm test ikut integrasi)
npm run lint

# miaw-api (../miaw-api, branch fix/bound-message-store)
pnpm install && pnpm build && pnpm test
```

Jangan jalankan suite integrasi di dev-mis.
