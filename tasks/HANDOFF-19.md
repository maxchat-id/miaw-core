# HANDOFF — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

> **Diarsipkan 2026-12-07** (trio aktif pindah ke #21: [HANDOFF.md](HANDOFF.md)). #19 belum tutup: T6–T7 menunggu #18 merge.

Issue: https://github.com/maxchat-id/miaw-core/issues/19 · PR: https://github.com/maxchat-id/miaw-core/pull/20
Plan: [plan-19.md](plan-19.md) · Todo: [todo-19.md](todo-19.md) · Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md)
Branch: `fix/19-store-connect-gaps` (dari `feat/16-sqlite-message-store` @ `6325d65`), sudah di-push.
Delivery Desk: https://delivery.maxchat.dev/features/MC-642

## 1. Status

Semua kerja kode #19 **selesai** dan lulus QA dev-mis (2026-12-07). plan.md: T0–T5 + CP1 + QA dev-mis selesai;
menunggu #18 merge (user: dalam beberapa hari).

| Item | Commit | Hasil |
|---|---|---|
| 2 connect gagal pra-socket | `bd5d4d5` + `a43bc87` (review) | unit + QA lokal + QA dev-mis lulus |
| 1 update sqlite gagal diantre | `cac0b62` | unit + QA dev-mis (store langsung: DB terkunci + disk penuh simulasi) lulus |
| 3 migrasi `messages.json` korup | `662fcf4` + `a43bc87` (callback setelah commit) | unit + QA dev-mis lewat miaw-api lulus |

Verifikasi akhir: core build + lint bersih, `tests/unit` 32 suite / 632 test hijau; miaw-api `vitest run test/unit/routes`
20/212 hijau. Review lintas model `pi-review` (openai-codex): 3 temuan valid, semua diperbaiki di `a43bc87`.

Bukti QA: komentar #19 [7475534017](https://github.com/maxchat-id/miaw-core/issues/19#issuecomment-7475534017)
(item 2, 3) dan [7475956873](https://github.com/maxchat-id/miaw-core/issues/19#issuecomment-7475956873) (item 1);
QA lokal item 2 di komentar PR #20.

Delivery Desk MC-642: step 1–2 pass, step 3 → 5 pass (dev-mis), risk **high** diajukan → `qa_status: awaiting_stamp`.
Warning loud `STEPS_SKIPPED` (step 4 Merge) **belum di-ack** (butuh alasan dari user, kata-katanya sendiri).

Tambahan 2026-12-08 (dari sesi #21): issue #27 (batas reconnect, state tertinggal `reconnecting`/`connecting` 30 s)
ditutup sebagai duplikat #19 (komentar 7506283444): `bd5d4d5` + `a43bc87` sudah memperbaikinya, dan #27 rilis bersama
#16. Sisa #27, pesan pra-login `(no QR issued)` yang salah untuk QR kedaluwarsa, diperbaiki di branch ini `589a4c0`
(+ CHANGELOG Fixed; unit 32/632, build + lint hijau). Body PR #20 belum menyebut `589a4c0` / #27.

Issue turunan: #21 (`maxReconnectAttempts: 0` → `Infinity`), #22 (log MiawClient silent di miaw-api + pino
membuang argumen error; satu issue untuk core + api).

## 2. File berubah

- `src/client/MiawClient.ts` — item 2: `scheduleReconnect(): boolean`, timer null saat jalan, state di `catch` connect,
  `handleDisconnect` memilih state dengan cap (`isRegistered()`/`maxReconnectAttempts()`), watchdog lewati
  `reconnecting` bertimer; item 3: `onCorruptFile` → `logger.error`.
- `src/utils/sqlite-message-store.ts` — item 1: `pendingUpdates`, `PendingWrite`, overlay baca, flush UPDATE, batas;
  item 3: `CorruptStoreFileError`, `MigrationOptions.onCorruptFile`, meta `migration_failed`.
- `tests/unit/connect-failure-state.test.ts` (baru) — item 2 (9 test).
- `tests/unit/sqlite-message-store.test.ts` — item 1 (9) + item 3 (7, test "rejects … retries" diganti) → 49 test.
- `tests/unit/message-store-client.test.ts` — test file korup dilaporkan sekali.
- `tests/unit/reconnect-backoff.test.ts` — timer yang di-clear di-null-kan (meniru timer yang sudah jalan).
- `tasks/{HANDOFF,plan,todo}.md` — trio #19; trio #16 diarsipkan ke `-16`.

## 3. Keputusan (juga di plan.md Decisions log)

- Tetap satu PR bertumpuk di atas #18; item 2 tidak dipisah ke `main` (user: #18 merge dalam beberapa hari).
- Update non-antre (ubah ts/placeholder) di transaksi yang di-rollback: perilaku lama dipertahankan.
- Update gagal di dalam transaksi kini lewat `writeFailed` (rollback + antre), bukan hanya `reportFailure`.
- `CorruptStoreFileError` hanya dari reader/cek bentuk; error dari `onMessage` dan I/O tetap diulang.
- QA item 2 di dev-mis lewat script langsung mode memory: dengan `MESSAGE_STORE=sqlite` folder sesi rusak tertangkap
  store dulu (`MESSAGE_STORE_UNAVAILABLE`, desain). QA item 1 lewat store langsung (butuh poll/mention sungguhan).
- Logging MiawClient → issue terpisah #22, bukan scope #19. Risiko MC-642 diajukan high (user).

## 4. Setengah jalan / masalah diketahui

- **dev-mis menjalankan core `fix/19-store-connect-gaps` @ `0a9615a`** (branch lokal hasil fetch dari URL
  `git@github.com:maxchat-id/miaw-core.git`; `origin` dev-mis = `biji-dev/miaw-core`, tidak punya branch ini).
  api tetap `feat/16-sqlite-message-store` @ `8ee0b7a`, `MESSAGE_STORE=sqlite`. pm2 `miaw-api` restart count **7**
  (naik = crash). Tenant `d0EpQi3K…` `connected`, DB 1476 baris `integrity_check ok`. `hi-probe-nofull` `qr_required`
  (probe lama, di-restore saat restart).
- Rollback dev-mis core: `cd ~/miaw/miaw-core && git checkout feat/16-sqlite-message-store && pnpm install
  --frozen-lockfile && pnpm build`; lalu di `../miaw-api` `pnpm install --frozen-lockfile && pnpm build`;
  `pm2 restart miaw-api --update-env`.
- `Closes #19` di PR #20 tidak menutup otomatis (base bukan default branch).
- PR #20 bertumpuk: #17 (`fix/bound-message-store` → `feat/miaw-maxchat-integration`) ← #18 ← #20. Repo tanpa CI.
- MC-642: `STEPS_SKIPPED` belum di-ack; stamp QA belum ada.
- Log MiawClient di miaw-api silent tanpa `clientOptions.debug` (`src/utils/filtered-logger.ts:46-55`,
  `miaw-api/src/services/InstanceManager.ts:487-504`) → #22.
- Tidak ada test gagal.

## 5. Next task: setelah #18 merge (T6/T7)

1. Cek #18 sudah merge (`gh pr view 18 --json state,mergedAt`); bila base #20 tidak pindah otomatis,
   `gh pr edit 20 --base <base baru>`, lalu pastikan diff #20 hanya berisi 3 item #19 (`gh pr diff 20 --name-only`).
2. Merge #20 (atas izin user) → Delivery Desk MC-642 step 4 (Merge); minta alasan user untuk ack `STEPS_SKIPPED`
   bila masih relevan. Stamp QA dari Dino (high → staging regression).
3. Setelah sampai `main`: tutup #19 manual; kembalikan dev-mis ke branch yang di-merge bila perlu (cek README di box).

Sambil menunggu: #22 (logging) atau #21 bisa dimulai di trio baru (arsipkan trio ini ke `-19` dulu).

## 6. Perintah test

```bash
# core, modul tersentuh
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/connect-failure-state.test.ts \
  tests/unit/reconnect-backoff.test.ts tests/unit/sqlite-message-store.test.ts \
  tests/unit/message-store-contract.test.ts tests/unit/message-store-client.test.ts
# core lengkap
npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint
# miaw-api (bergantung file:../miaw-core; build core dulu)
cd ../miaw-api && npx vitest run test/unit/routes
```

Serial, RAM < 90%. dev-mis: `/usr/bin/ssh -T dev-mis`, jangan jalankan suite integrasi di sana.
