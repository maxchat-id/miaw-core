# Plan — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 · Todo: [todo-19.md](todo-19.md) · Handoff: [HANDOFF-19.md](HANDOFF-19.md)
Asal: HANDOFF-16 §4 (celah yang ditemukan saat review #16). Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md).

Status: plan disetujui user 2026-12-07 (setelah cross-check R1–R10). T1, T2, T3 **selesai**; CP1 hijau; T4 review + remediasi selesai; T5 selesai (PR #20, MC-642); QA dev-mis item 1–3 lulus (2026-12-07). Tunggu #18 merge (user: beberapa hari). Tier: Full (reconnect state machine + store/migrasi). Root cause: escape (jelas dari baca kode).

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

Fix (revisi setelah cross-check, R1–R3):
- `scheduleReconnect()` mengembalikan `boolean` (timer dijadwalkan atau tidak; `false` bila disposed atau batas
  attempt tercapai). Callback timer men-`null`-kan `reconnectTimer` saat jalan (sekarang tidak, `:2199-2204`).
- `catch` di `connect()` (error non-`MessageStoreUnavailableError`): state `reconnecting` bila
  `autoReconnect && scheduleReconnect()`, selain itu `disconnected`.
- `handleDisconnect()` jalur close: bila `willReconnectAfter()` true tapi `scheduleReconnect()` menolak (batas
  tercapai), state dikoreksi ke `disconnected` (sekarang tertahan `reconnecting` sampai watchdog, 30 s).
- Watchdog (`:2230-2250`): tidak mereset `reconnecting` selama `reconnectTimer` masih menunggu (backoff ≥ 48 s
  > watchdog 30 s membuat state palsu `disconnected` dan membuka jalan `connectIfIdle()` menyela, `:2105-2110`).
  `connecting` tetap diawasi seperti sekarang.

Test (unit, socket/auth di-mock): `authHandler.initialize` reject sekali lalu sukses →
(a) `autoReconnect: true`: percobaan ke-2 benar-benar jalan dan berakhir `connecting` → socket dibuat;
(b) `autoReconnect: false`: state `disconnected` segera, `connect()` manual langsung jalan;
(c) batas attempt tercapai → `disconnected`, bukan `reconnecting`; sama untuk jalur close `handleDisconnect`;
(d) backoff 48/60 s tetap `reconnecting` melewati watchdog 30 s; watchdog masih mereset `connecting` macet;
(e) timer yang sudah jalan di-`null`-kan; penjadwalan ganda sebelum timer jalan tidak membuat dua timer.

## Item 1 — `update()` yang gagal ditulis hilang dari DB

Root cause (`src/utils/sqlite-message-store.ts`):
- `update()` (`:369-389`): bila `write(..., "upgraded")` gagal, error dilaporkan lalu dibuang; cache memegang versi
  baru, DB versi lama.
- Antrean `pending` tidak bisa dipakai apa adanya: `writePending()` (`:752-771`) memakai `dedup()`, yang
  mengembalikan `duplicate` untuk baris non-placeholder → update dibuang. Sama untuk update yang ikut
  transaksi yang di-rollback (`rollback`/`writeFailed` memindahkan `transactionWrites` ke pending).
- Pemakai: suara poll (`MiawClient.ts:2799`), nomor `mentions` (`MiawClient.ts:1976`).

Fix (revisi setelah cross-check, R4–R7): antrean `pendingUpdates: Map<key, MiawMessage>` **terbatas** pada
update yang tidak mengubah posisi/visibilitas: `next` punya `ts` (`timestampOf`), `from`, `id`, dan status
placeholder yang sama dengan `current`. Kedua pemakai (poll `:2799`, mention `:1976`) memenuhi ini (spread
`...stored`, hanya `raw`/`mentions` yang berubah). Update lain (mis. placeholder → nyata, yang diuji langsung di
`tests/unit/sqlite-message-store.test.ts:259`) tetap seperti sekarang: gagal → dilaporkan, tidak diantre.
Akibatnya `counts`, `stats`, urutan `page`, dan `prune` tidak berubah; overlay cukup mengganti payload.
- Tulis ulang: `writePending()` mem-flush insert (`pending`) dulu, lalu `pendingUpdates` dengan statement
  `replace` (UPDATE saja; baris yang sudah dipangkas/dihapus = no-op), dalam transaksi yang sama.
- Urutan saat rollback: `transactionWrites` mencatat jenis tulisan (`put`/`update`) dan diantre ulang **berurutan**;
  update ke key yang sudah ada di `pending` (insert) menimpa entri insert itu (aturan `:376-377` yang sudah ada),
  sehingga insert→update dalam satu transaksi gagal menjadi satu insert versi terbaru.
- Overlay baca: `get`, `findMessages`, `page` (ganti payload baris DB dengan key sama), `oldest`/`newest`.
  `list()` cache-only dan cache sudah memegang versi baru; jaminan "baca setelah evict" hanya untuk 4 jalur itu.
- Batas: `pending.size + pendingUpdates.size ≤ maxPendingWrites`; yang dibuang lebih dulu = update tertua.
- Bookkeeping: `writeSucceeded()` mereset `failing`/`droppingReported` hanya bila **kedua** antrean kosong (`:842-845`).
- `prune` membuang entri < cutoff; `close` mencoba flush; `destroy` mengosongkan.

Test (suite kontrak + `sqlite-message-store.test.ts`, tulisan dipaksa gagal lalu pulih): update poll dan
mention tersimpan di DB setelah pulih; tidak menimpa pesan lain; update yang di-rollback tidak hilang;
`maxPendingWrites` dihormati; insert+update satu transaksi lalu commit gagal → versi terbaru tersimpan; update
yang mengubah placeholder tetap tidak diantre; update gagal berulang memicu satu `error` sampai antrean kosong;
kontrak mode memory tidak berubah.

## Item 3 — migrasi `messages.json` korup diulang tiap connect

Root cause: `runMigration()` (`src/utils/sqlite-message-store.ts:548-620`) melempar `SyntaxError` untuk isi
rusak (`:601-604`, dan dari reader JSON); tanda `migrated_json` hanya ditulis saat sukses (`:609`).
`migrateMessagesFile()` (`MiawClient.ts:394-413`) log warn. Connect berikutnya mengulang dari batch terakhir.

Fix (revisi setelah cross-check, R8–R10):
- Error khusus `CorruptStoreFileError` dilempar hanya dari sekitar `readMessageStoreFileAsync()` (SyntaxError reader,
  `src/utils/message-store.ts:600,629`) dan cek bentuk `isStoreFile` (`:601-604`). `SyntaxError` lain (meta
  progress, callback `prepare`/`onProgress`) tetap error biasa → diulang seperti sekarang.
- Per file: file korup → **commit batch yang sudah terkumpul** (≤ 999 pesan lengkap sebelum titik rusak) bersama
  tanda gagal untuk file itu saja, lalu **lanjut ke file berikutnya** (`.untrimmed`). Tanda tersimpan di
  `migration_progress`/meta per signature file; `migrated_json` ditulis bila semua file selesai atau ditandai gagal.
  Connect berikutnya dengan signature sama → tidak membaca ulang, tidak log ulang.
- Prioritas sumber: file utama menang atas `.untrimmed` (urutan sekarang). Bila utama korup lalu nanti diganti
  (signature beda), migrasi jalan lagi; baris yang sudah ada dari `.untrimmed` **tidak** ditimpa (dedup tidak
  mengganti baris non-placeholder). Diterima: `.untrimmed` adalah salinan lama dari pesan yang sama.
- Log `error` sekali per file korup (bukan warn tiap connect).

Test: file terpotong setelah < 1 batch dan setelah `MIGRATION_BATCH + N` pesan → semua pesan lengkap masuk + tanda
gagal; utama korup + `.untrimmed` valid → `.untrimmed` tetap diimpor; meta progress rusak dan `prepare` melempar
`SyntaxError` → **tidak** ditandai korup; connect ke-2 tidak membaca file (spy
reader / hitung `onProgress`) dan tidak log ulang; file diganti dengan JSON valid → migrasi jalan, union tetap
tanpa duplikat; error I/O sementara tetap diulang.

## Impact Analysis

| Yang berubah | Pemanggil / pembaca | Invariant | Bagaimana dijaga |
|---|---|---|---|
| State setelah `connect()` gagal pra-socket: `connecting` → `reconnecting`/`disconnected` | event `connection` → miaw-api (instance registry, webhook `reconnecting`/`disconnected`, `connectIfIdle()`), CLI instance registry, `isConnected()` | `reconnecting` = reconnect memang terjadwal; `connectIfIdle()` tidak boleh menyela reconnect yang terjadwal (komentar `:2105-2110`) | state dari nilai balik `scheduleReconnect()`, bukan dari `autoReconnect` saja; `disconnected` hanya bila tidak ada timer |
| `scheduleReconnect(): boolean`, timer di-`null`-kan, watchdog lewati `reconnecting` bertimer | `handleDisconnect` jalur close (`:768`ff), `catch` connect, watchdog | perilaku timer/backoff/batas pra-login (`PRELOGIN_MAX_RECONNECT_ATTEMPTS`) tidak berubah | hanya tambah `return`; test `reconnect-backoff.test.ts` tetap hijau |
| `MessageStoreUnavailableError` | `catch` connect | tetap `disconnected` tanpa reconnect | cabang tidak disentuh |
| Antrean `pendingUpdates` di `SqliteMessageStore` | `get` (`:342`), `findMessages` (`:350`), `page` (`:400`), `edge` oldest/newest, `prune`, `close`, `destroy` (logout), `update` | baca setelah update gagal mengembalikan versi baru meski cache sudah evict; antrean tidak pernah INSERT baris (tidak menghidupkan pesan yang sudah dipangkas/dihapus); `counts`/`stats`/urutan tidak berubah (antrean hanya untuk update tanpa perubahan ts/placeholder, R5) | overlay `pendingUpdates` di 4 jalur baca; statement `replace` (UPDATE) saja; prune membuang entri < cutoff; `close` mencoba flush; `destroy` mengosongkan |
| Rollback transaksi berisi tulisan `upgraded` | `rollback`/`writeFailed` (`:780-800`) | update yang ikut transaksi gagal tidak hilang | `transactionWrites` mencatat jenis tulisan; diantre ulang berurutan, update ke key di `pending` menimpa insert (R4) |
| Batas `maxPendingWrites` | `writeFailed` | memori terbatas saat disk mati lama | hitung `pending.size + pendingUpdates.size`; buang yang tertua dari `pendingUpdates` dulu (versi lama tetap ada di DB, kehilangan lebih kecil daripada pesan baru) |
| Meta `migration_failed` | `runMigration` (`:548`), `migrateMessagesFile` | file korup tidak dibaca ulang dengan signature sama; I/O gagal tetap diulang; sukses menghapus tanda | `CorruptStoreFileError` hanya dari reader/cek bentuk (R9); tanda per file, batch terkumpul di-commit dulu (R8, R10) |
| Mode `memory` | `MemoryMessageStore`, suite kontrak | tidak berubah | perubahan hanya di kelas sqlite + `MiawClient.connect` |

## Cross-check (pi-review, openai-codex, 2026-12-07)

Semua temuan dicek ke kode. Rekomendasi pi: revisi sebelum implementasi → sudah direvisi di atas.

| # | Temuan pi | Dicek | Disposisi |
|---|---|---|---|
| R1 | Watchdog 30 s mereset `reconnecting` saat backoff 48/60 s masih menunggu | benar (`timeouts.ts:8,14`, `:2241-2248`) | diterima, watchdog lewati `reconnecting` bila timer menunggu |
| R2 | `handleDisconnect` set `reconnecting` tanpa cek batas; timer tidak di-`null`-kan | benar (`:2087-2092`, `:2199-2204`) | diterima |
| R3 | `maxReconnectAttempts: 0` jadi `Infinity` (`||`, `:322`) | benar | **ditolak dari scope**: bug lama terpisah, ubah semantik opsi publik; dicatat untuk issue lain |
| R4 | Antrean terpisah merusak urutan insert→update saat rollback | benar (`:376-380`, `:782-809`) | diterima, antre ulang berurutan + aturan merge `:376-377` |
| R5 | Update bisa mengubah `ts`/placeholder → counts/page/edge | benar (trigger `:169-172`, test `:259-270`) | diterima dengan **membatasi** antrean ke update yang tidak mengubah ts/placeholder |
| R6 | `writeSucceeded()` reset bila insert queue saja kosong | benar (`:842-845`) | diterima |
| R7 | `list()` cache-only tidak disebut | benar | diterima, jaminan dipersempit ke 4 jalur baca |
| R8 | Satu tanda gabungan menahan `.untrimmed` yang valid | benar (`:580-605`) | diterima, tanda per file + lanjut file berikutnya |
| R9 | `instanceof SyntaxError` terlalu luas | benar (`:568-577`, `:586-593`) | diterima, `CorruptStoreFileError` |
| R10 | Tail ≤ 999 pesan hilang saat ditandai gagal | benar (`:592-605`, `message-store.ts:578-581`) | diterima, commit batch sebelum menandai |

## Verifikasi

Per item: test baru merah dulu, lalu hijau. Akhir: core `npm run build && NODE_OPTIONS='--experimental-vm-modules'
npx jest --runInBand tests/unit && npm run lint`. miaw-api tidak berubah, tapi jalankan
`npx vitest run test/unit/routes` sekali karena bergantung pada `file:../miaw-core`. Serial, RAM < 90%.
QA dev-mis opsional untuk item 2 (simulasi: rusak `creds.json` di salinan sesi lokal, bukan di dev-mis).

## Decisions log

| Tanggal | Keputusan | Alasan |
|---|---|---|
| 2026-12-07 | Tiga celah digabung dalam satu issue (#19) | User |
| 2026-12-07 | Plan revisi R1–R10 disetujui; R3 (`maxReconnectAttempts: 0`) di luar scope | User |
| 2026-12-07 | A1: satu branch `fix/19-store-connect-gaps` dari `feat/16-sqlite-message-store`, PR bertumpuk di atas #18 | User |
| 2026-12-07 | Tetap satu PR (#20) di atas #18; item 2 tidak dipisah ke `main` | User: #18 merge dalam beberapa hari |
| 2026-12-07 | Remediasi review pi (P1, P2×2) di `a43bc87`; tidak ada review ulang | WORKFLOW: tidak ada perubahan desain besar |
| 2026-12-07 | QA item 2 dev-mis lewat script langsung mode memory | Dengan sqlite, folder sesi rusak tertangkap store dulu (desain) |
| 2026-12-07 | QA item 1 dev-mis lewat store langsung (DB terkunci + disk penuh simulasi) | Lewat API butuh poll/mention di nomor ter-pairing |
| 2026-12-07 | Logging MiawClient jadi issue terpisah #22 (core + api), R3 jadi #21 | Di luar scope #19 |
| 2026-12-08 | #27 ditutup sebagai duplikat #19; pesan `(no QR issued)` diperbaiki di sini (`589a4c0`), tanpa backport ke `fix/21` | User: #27 rilis bersama #16 |
| 2026-12-07 | MC-642 blast radius high | User |
