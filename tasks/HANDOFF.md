# HANDOFF — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md) (#16 belum tutup, sisa non-coding)
Branch: `fix/19-store-connect-gaps` (dari `feat/16-sqlite-message-store` @ `6325d65`; PR nanti bertumpuk di atas core #18)

## 1. Yang baru dikerjakan

Sesi 2026-12-07 ke-6 — QA dev-mis (user minta), hasil di komentar issue #19
(https://github.com/maxchat-id/miaw-core/issues/19#issuecomment-7475534017):
- dev-mis core **sekarang** `fix/19-store-connect-gaps` @ `0a9615a` (branch lokal, di-fetch dari URL
  `maxchat-id/miaw-core`; `origin` di dev-mis = `biji-dev/miaw-core` dan tidak punya branch ini). api tetap
  `feat/16-sqlite-message-store` @ `8ee0b7a`. pm2 restart count **7** (1 restart disengaja; naik = crash).
- Item 2 lulus (script langsung di runtime dev-mis, mode memory). Lewat miaw-api sqlite tidak terjangkau: folder
  sesi rusak tertangkap store dulu (`MESSAGE_STORE_UNAVAILABLE` → `disconnected`, sesuai desain).
- Item 3 lulus lewat miaw-api (instance uji dengan `debug: true`; tanpa debug logger MiawClient `silent`).
- Item 1 lulus kemudian: script langsung ke `SqliteMessageStore` dist dev-mis, folder sementara, mode DB terkunci
  (`BEGIN EXCLUSIVE` koneksi kedua) + disk penuh simulasi (`max_page_count`); komentar #19 7475956873.
- Delivery Desk MC-642: step 3 → 5 pass (dev-mis); warning loud `STEPS_SKIPPED` (step 4) **belum di-ack** (tunggu
  alasan user), soft `NO_STAGING_BOOKING`. Blast radius diajukan **high** → `qa_status: awaiting_stamp`.
- Logging MiawClient (silent di miaw-api + pino buang argumen error) → issue gabungan core+api #22, tidak di #19.
- Tenant `connected`, DB 1476 baris `integrity_check ok`. `qa19*` dihapus.
- Temuan lama (tidak diubah): pino membuang argumen kedua `logger.error(msg, error)` → penyebab error tidak tercetak.

Sesi 2026-12-07 ke-5 — T5 selesai:
- PR https://github.com/maxchat-id/miaw-core/pull/20 (base `feat/16-sqlite-message-store`). User: #18 merge dalam
  beberapa hari → tetap satu PR, item 2 tidak dipisah.
- QA lokal item 2 lulus (dist + MiawClient asli, sessionPath scratchpad). Pemicu pra-socket: folder sesi berupa
  **file** (`useMultiFileAuthState` melempar). `creds.json` korup **tidak** memicu (Baileys → creds baru → QR).
  Cap 2 → `disconnected`; `autoReconnect:false` → `connect()` manual jalan; penyebab dihapus saat retry menunggu →
  socket + `qr_required`. Hasil di komentar PR #20.
- Issue R3: https://github.com/maxchat-id/miaw-core/issues/21.
- Delivery Desk MC-642 (module `Omnichannel/Miaw Core`, PIC Mishbah, mandays 1): step 1–2 passed, step 3 Build
  in_progress (pr_url, branch). Link MC-642 ditambahkan ke issue #19 dan PR #20. Warning soft `MODULE_HELD`
  (Athiq memegang modul via MC-565).

Sesi 2026-12-07 ke-4 — CP1 + T4 selesai:
- CP1: miaw-api `vitest run test/unit/routes` 20/212 hijau (dist core terbaru terpakai).
- T4 unified review `pi-review` (openai-codex, outside voice) atas diff `6325d65..HEAD`. 3 temuan, semua dicek benar:
  P1 `scheduleReconnect()` menolak di cap walau attempt terakhir masih menunggu → `connect()` manual yang gagal di
  backoff itu set `disconnected` padahal timer jalan; P2 jalur close emit `reconnecting` lalu `disconnected` di cap;
  P2 `onCorruptFile` dipanggil sebelum commit. Diperbaiki di `a43bc87` (test merah dulu, 3 test baru):
  `isRegistered()`/`maxReconnectAttempts()` diekstrak, `handleDisconnect` memilih state dengan cap,
  koreksi caller hanya bila masih `reconnecting`, callback korup setelah commit. `reconnect-backoff.test.ts` kini
  men-`null`-kan timer yang di-clear (meniru timer yang sudah jalan). Suite 32/632, build + lint bersih.

Sesi 2026-12-07 ke-3 — T3 (item 3) selesai:
- `src/utils/sqlite-message-store.ts`: `CorruptStoreFileError` (export, tidak publik di `index.ts`), opsi
  `MigrationOptions.onCorruptFile`. SyntaxError dari reader / cek bentuk → batch terkumpul di-commit, nama file
  masuk `progress.corrupt`, lanjut file berikutnya; akhir: `migrated_json` + meta `migration_failed`
  `{signature, files}` (dihapus bila run bersih). Error yang dilempar `onMessage` (prepare/onProgress/commit) dan
  I/O tetap dilempar → diulang. Tanda "jangan baca lagi" = `migrated_json` dengan signature gabungan; file diganti
  → signature beda → migrasi ulang (dedup).
- `MiawClient.migrateMessagesFile`: `onCorruptFile` → `logger.error` sekali.
- Test: `describe("migrate")` (test "rejects ... retries it later" diganti "marks ... imports it once it changes",
  +6 test: terpotong <1 batch / >1 batch, `.untrimmed` tetap diimpor, file diganti tanpa duplikat, SyntaxError
  prepare + meta progress rusak diulang, EACCES diulang); `message-store-client.test.ts` "connects when
  messages.json is corrupt, and reports it once" (merah runtime sebelum fix). Test store merah di tingkat kompilasi
  (API baru). Build + lint bersih, suite unit 32/629.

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
- T3: `src/utils/sqlite-message-store.ts`, `src/client/MiawClient.ts`, `tests/unit/sqlite-message-store.test.ts`,
  `tests/unit/message-store-client.test.ts`.

## 3. Keputusan

- Tiga celah satu issue (#19), user. CI merah miaw-api tidak termasuk (repo lain).
- A1: satu branch, bertumpuk di atas #18 (user). T0 selesai.
- Plan revisi R1–R10 disetujui; R3 (`maxReconnectAttempts: 0` → `Infinity`) di luar scope, kandidat issue terpisah.

## 4. Setengah jalan / masalah diketahui

- Nomor baris di plan.md diambil dari `feat/16-sqlite-message-store` @ `6325d65`; `sqlite-message-store.ts` sudah
  bergeser oleh T2 (+~50 baris) — cari dengan nama fungsi.
- Update **non-antre** (ubah ts/placeholder) yang ikut transaksi yang di-rollback tetap masuk `pending` sebagai
  insert (perilaku lama; placeholder→nyata jadi `upgraded` saat flush, sisanya `duplicate`). Tidak diubah.

## 5. Next task: tunggu #18 merge (T6/T7)

- Setelah #18 merge: retarget #20 ke base baru bila GitHub tidak memindahkan otomatis; cek diff tetap 3 item.
- Merge #20 → Delivery Desk MC-642 step 4 (Merge); step 5 hanya bila ada smoke di staging/dev-mis.
- Tutup #19 manual setelah perubahan sampai `main`.

Rollback dev-mis core: `cd ~/miaw/miaw-core && git checkout feat/16-sqlite-message-store` lalu
`pnpm install --frozen-lockfile && pnpm build`, di miaw-api `pnpm install --frozen-lockfile && pnpm build`,
`pm2 restart miaw-api --update-env`.

## 6. Perintah test

```bash
npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
```

Serial, RAM < 90%.
