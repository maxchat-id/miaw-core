# HANDOFF — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md) (#16 belum tutup, sisa non-coding)
Branch: `fix/19-store-connect-gaps` (dari `feat/16-sqlite-message-store` @ `6325d65`; PR nanti bertumpuk di atas core #18)

## 1. Yang baru dikerjakan

Sesi 2026-12-07 ke-2 — T2 (item 1) selesai, commit `cac0b62`:
- Test-first: 9 test baru `describe("when an update cannot be written")` di `tests/unit/sqlite-message-store.test.ts`
  (7 merah sebelum fix, dicek dengan stash; 2 guard hijau: update placeholder/ts tidak diantre, prune).
- `src/utils/sqlite-message-store.ts`: `pendingUpdates` (hanya update dengan from/id/ts/placeholder sama),
  `PendingWrite {message, update}` di `transactionWrites` + `writeFailed` (antre ulang berurutan, update ke key di
  `pending` menimpa insert), `writePending` flush insert lalu UPDATE, overlay `get`/`findMessages`/`page`/`edge`
  (`withPendingUpdate`), batas buang update tertua dulu, `writeSucceeded` cek dua antrean, prune/shutDown.
  `write()` menghapus `pendingUpdates[key]` setelah tulis sukses (versi antrean lebih tua).
- Perilaku baru kecil: update gagal **di dalam transaksi** kini lewat `writeFailed` (rollback transaksi, tulisan
  diantre) — dulu hanya `reportFailure` dan transaksi lanjut.
- Build + lint bersih, suite unit 32/623.

Sesi 2026-12-07 ke-1:

- Issue #19 dibuat dari HANDOFF-16 §4 (tiga celah, satu issue). Trio #16 diarsipkan ke `-16`; trio #19 dibuat.
- Tier Full. Plan + Impact Analysis → cross-check `pi-review --plan` (10 temuan, semua dicek benar) → plan direvisi
  (R1, R2, R4–R10 diterima; R3 di luar scope) → **disetujui user**. Tabel disposisi di plan.md "Cross-check".
- T1 (item 2) selesai, test-first: `tests/unit/connect-failure-state.test.ts` (7 test, 5 merah sebelum fix).
  `src/client/MiawClient.ts`: `scheduleReconnect()` → `boolean` + timer di-`null`-kan saat jalan; `catch` di
  `connect()` set `reconnecting`/`disconnected` sesuai jadwal; close handler set `disconnected` di batas attempt;
  watchdog melewati `reconnecting` selama timer menunggu. Build + lint bersih, suite unit 32/614.

## 2. File berubah

- `tasks/{HANDOFF,plan,todo}-16.md` (rename), `tasks/plan-review*.md` + `tasks/HANDOFF-15.md` (link).
- `tasks/{HANDOFF,plan,todo}.md` baru untuk #19.
- T1: `src/client/MiawClient.ts`, `tests/unit/connect-failure-state.test.ts` (baru).
- T2: `src/utils/sqlite-message-store.ts`, `tests/unit/sqlite-message-store.test.ts`.

## 3. Keputusan

- Tiga celah satu issue (#19), user. CI merah miaw-api tidak termasuk (repo lain).
- A1: satu branch, bertumpuk di atas #18 (user). T0 selesai.
- Plan revisi R1–R10 disetujui; R3 (`maxReconnectAttempts: 0` → `Infinity`) di luar scope, kandidat issue terpisah.

## 4. Setengah jalan / masalah diketahui

- Nomor baris di plan.md diambil dari `feat/16-sqlite-message-store` @ `6325d65`; `sqlite-message-store.ts` sudah
  bergeser oleh T2 (+~50 baris) — cari dengan nama fungsi.
- Update **non-antre** (ubah ts/placeholder) yang ikut transaksi yang di-rollback tetap masuk `pending` sebagai
  insert (perilaku lama; placeholder→nyata jadi `upgraded` saat flush, sisanya `duplicate`). Tidak diubah.

## 5. Next task: T3 (item 3 — migrasi file korup ditandai gagal)

Desain final di plan.md "Item 3" (R8–R10). Baca `src/utils/sqlite-message-store.ts`: `migrate`/`runMigration`
(cari `runMigration`), `importBatch`; `src/utils/message-store.ts`: `readMessageStoreFileAsync` (SyntaxError reader
`:600,629` sebelum #19), `isStoreFile`; `MiawClient.ts` `migrateMessagesFile` (`:394-413`). Test: `describe("migrate")`
di `tests/unit/sqlite-message-store.test.ts` (helper `writeStoreFile`, `many`; test "rejects a file that is JSON but
not an object of chats, and retries it later" **akan berubah perilaku** → sesuaikan sesuai plan).

Acceptance T3: test plan "Item 3" merah sebelum fix, hijau setelahnya; suite unit core tetap hijau; build + lint bersih.

## 6. Perintah test

```bash
npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
```

Serial, RAM < 90%.
