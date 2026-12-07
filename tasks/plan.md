# Plan — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 · Todo: [todo.md](todo.md) · Handoff: [HANDOFF.md](HANDOFF.md)
Asal: HANDOFF-16 §4 (celah yang ditemukan saat review #16). Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md).

Status: **rencana**, belum ada kode.

## Asumsi (A1 dikonfirmasi user 2026-12-07)

- A1 Branch `fix/19-store-connect-gaps` dari `feat/16-sqlite-message-store`, PR bertumpuk di atas core #18, karena
  item 1 dan 3 hanya ada di kode sqlite #16. Alternatif: item 2 dipisah ke PR dari `main`, karena bug-nya lama
  dan tidak bergantung pada sqlite. Rekomendasi: satu branch, kecuali item 2 perlu cepat ke PROD sebelum #18 merge.
- A2 Hanya miaw-core. miaw-api tidak berubah (API `status` membaca `connectionState` yang sudah benar setelah fix 2).
- A3 Tiga commit terpisah, satu per item, masing-masing test-first (failing test → fix).

## Item 2 — `connect()` gagal sebelum socket dibuat (prioritas tertinggi)

Root cause (`src/client/MiawClient.ts`):
- `connect()` set `connecting` di awal (`:499`). Error sebelum socket (mis. `authHandler.initialize()`) masuk
  `catch` (`:593-606`): emit `error`, panggil `scheduleReconnect()`, state **tidak** diubah.
- `scheduleReconnect()` (`:2150-2205`) sengaja tidak set state ("let connect() handle"). Timer `reconnectDelay`
  (3 s) memanggil `connect()`, yang melihat `connecting` < `stuckStateTimeout` (30 s) dan keluar (`:477-481`)
  tanpa menjadwalkan ulang.
- Watchdog (`:2230-2250`) set `disconnected` setelah 30 s, tanpa reconnect → auto-reconnect mati total.

Fix (minimal): di `catch` untuk error non-`MessageStoreUnavailableError`, set state sebelum emit/reschedule:
`reconnecting` bila `autoReconnect` (cocok dengan `handleDisconnect`), selain itu `disconnected`. Guard
`connect()` hanya menahan `connecting`, jadi reconnect terjadwal jalan. Cek: watchdog untuk `reconnecting`
tidak memotong backoff panjang (`RECONNECT_MAX_DELAY` vs `stuckStateTimeout`) — bila memotong, catat dan tangani.

Test (unit, socket/auth di-mock): `authHandler.initialize` reject sekali lalu sukses →
(a) `autoReconnect: true`: percobaan ke-2 benar-benar jalan dan berakhir `connecting` → socket dibuat;
(b) `autoReconnect: false`: state `disconnected` segera, `connect()` manual langsung jalan;
(c) `maxReconnectAttempts` tetap dihormati.

## Item 1 — `update()` yang gagal ditulis hilang dari DB

Root cause (`src/utils/sqlite-message-store.ts`):
- `update()` (`:369-389`): bila `write(..., "upgraded")` gagal, error dilaporkan lalu dibuang; cache memegang versi
  baru, DB versi lama.
- Antrean `pending` tidak bisa dipakai apa adanya: `writePending()` (`:752-771`) memakai `dedup()`, yang
  mengembalikan `duplicate` untuk baris non-placeholder → update dibuang. Sama untuk update yang ikut
  transaksi yang di-rollback (`rollback`/`writeFailed` memindahkan `transactionWrites` ke pending).
- Pemakai: suara poll (`MiawClient.ts:2799`), nomor `mentions` (`MiawClient.ts:1976`).

Fix (usulan, finalkan di T2): antrean terpisah `pendingUpdates: Map<key, MiawMessage>` yang ditulis dengan
statement `replace` (UPDATE baris yang ada; tidak pernah INSERT), di-flush di `writePending()` sebelum/bersama
pending insert. Update berikutnya ke key yang sama menimpa entri antrean. Batas ukuran ikut `maxPendingWrites`.
Prune retensi dan `close()` memperlakukannya seperti `pending`. Update untuk pesan yang masih di `pending`
(insert) tetap seperti sekarang (`:376-377`). Rollback transaksi: tulisan berlabel `upgraded` kembali ke
`pendingUpdates`, bukan `pending`.

Test (suite kontrak + `sqlite-message-store.test.ts`, tulisan dipaksa gagal lalu pulih): update poll dan
mention tersimpan di DB setelah pulih; tidak menimpa pesan lain; update yang di-rollback tidak hilang;
`maxPendingWrites` dihormati; kontrak mode memory tidak berubah.

## Item 3 — migrasi `messages.json` korup diulang tiap connect

Root cause: `runMigration()` (`src/utils/sqlite-message-store.ts:548-620`) melempar `SyntaxError` untuk isi
rusak (`:601-604`, dan dari reader JSON); tanda `migrated_json` hanya ditulis saat sukses (`:609`).
`migrateMessagesFile()` (`MiawClient.ts:394-413`) log warn. Connect berikutnya mengulang dari batch terakhir.

Fix: bedakan gagal isi (parse/bentuk) dari gagal I/O. Gagal isi → simpan meta `migration_failed` =
signature (size+mtime) + error singkat, dalam transaksi bersama progress yang sudah ter-commit; `runMigration`
keluar lebih awal bila signature sama; log **error** sekali. Gagal I/O tetap diulang seperti sekarang. File
diganti (signature beda) → dimigrasi lagi dan meta dihapus saat sukses.

Test: file terpotong → connect pertama impor sebagian + tanda gagal; connect ke-2 tidak membaca file (spy
reader / hitung `onProgress`) dan tidak log ulang; file diganti dengan JSON valid → migrasi jalan, union tetap
tanpa duplikat; error I/O sementara tetap diulang.

## Verifikasi

Per item: test baru merah dulu, lalu hijau. Akhir: core `npm run build && NODE_OPTIONS='--experimental-vm-modules'
npx jest --runInBand tests/unit && npm run lint`. miaw-api tidak berubah, tapi jalankan
`npx vitest run test/unit/routes` sekali karena bergantung pada `file:../miaw-core`. Serial, RAM < 90%.
QA dev-mis opsional untuk item 2 (simulasi: rusak `creds.json` di salinan sesi lokal, bukan di dev-mis).

## Decisions log

| Tanggal | Keputusan | Alasan |
|---|---|---|
| 2026-12-07 | Tiga celah digabung dalam satu issue (#19) | User |
| 2026-12-07 | A1: satu branch `fix/19-store-connect-gaps` dari `feat/16-sqlite-message-store`, PR bertumpuk di atas #18 | User |
