# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)
PR: core #18 (← #17 untuk #15), api #9 (← #8). Delivery Desk MC-640 step 3.

## 1. Yang baru dikerjakan (sesi 2026-12-06, ke-17) — T15 **berjalan, belum selesai**

- dev-mis (`/home/max/miaw`) sekarang menjalankan core `5c4df37` + api `8ee0b7a`, branch `feat/16-sqlite-message-store`,
  pm2 `miaw-api` :3001, `.env` berisi `MESSAGE_STORE=sqlite` (blok `# #16 T15 QA (2026-12-06)` di akhir file).
- Status plan.md: T15 berjalan. Hasil per AC ada di tabel **plan.md "Hasil T15"**: 17 dari 19 AC sudah tercatat, semuanya lulus
  (ada yang lulus dengan catatan).
- Sisa: **N8** (logout sudah dijalankan, menunggu rescan) dan **N1** (observasi 24 jam).

## 2. File berubah

- `tasks/plan.md`: baris status, bagian baru "Hasil T15", dan 3 baris Decisions log.
- `tasks/todo.md`: T15 ditandai berjalan (belum dicentang).
- `tasks/HANDOFF.md`: file ini.
- Tidak ada perubahan kode.

Perubahan di dev-mis (di luar repo lokal):
- `miaw-core` dan `miaw-api`: WIP 2026-10-10 di-stash (`git stash list` → `devmis-wip-20261010 before #16 T15 (...)`).
  Branch sebelumnya: core `fix/business-message-normalization-devmis` `f3e1704`, api `main` `17472ef`.
- `miaw-api/.env.bak.20261206-t15`: `.env` sebelum T15.
- `~/miaw/qa16.sh`: helper curl (`qa16.sh METHOD PATH [JSON]`, key dibaca dari `.env`).
- `~/miaw/qa16-paging.mjs`: script verifikasi paging v1/v2 terhadap DB.
- `~/miaw/qa16-messages-backup.db`: backup DB sebelum uji retensi. Sudah tidak perlu (data kembali lewat impor ulang),
  hapus saat menutup T15 bersama 2 file `qa16*` di atas.

## 3. Keputusan (sudah masuk Decisions log plan.md)

- WIP dev-mis di-stash, tidak dibuang; :3001 diganti branch #16 (pilihan user).
- AC "> 500 pesan" tidak diuji dengan banjir pesan sungguhan, karena nomor berisiko kena flag atau blokir (user setuju).
  Untuk bagian ini bukti diambil dari unit test dan T12.
- Pesan yang dikirim langsung lewat miaw-api tidak muncul di Inbox. Ini perilaku lama (`selfSentIds`,
  `src/client/MiawClient.ts:1066-1085`), sehingga diabaikan (user). Uji quote end-to-end lewat UI Inbox boleh dilakukan, tapi tidak wajib.
- Jangan ulangi D1–D12 dan ledger R1–R11.

## 4. Setengah jalan / masalah diketahui

- **Instance tenant `d0EpQi3K2IplkFAOwHXOzsbVYelyzg0u` sedang logout** (`disconnected`, folder sesi kosong). Nomor
  `6289521850468` perlu di-scan ulang lewat dashboard MaxChat. HP customer QA: `6285649186459`.
- `hi-probe-nofull` dibuat ulang lewat POST dan berstatus `disconnected`. Itu perilaku lama: POST tidak auto-connect.
- CLI `get messages --limit` tidak diuji di dev-mis, karena akan membuka koneksi WA kedua ke sesi yang sama.
- pm2 restart count `miaw-api` = 6, semuanya restart yang disengaja. Kenaikan di atas 6 berarti crash.
- Belum ada `pm2 save`; daftar proses tidak berubah, jadi itu tidak masalah.
- Masalah lama dari HANDOFF sebelumnya tetap berlaku:
  - `update()` yang gagal tidak diantre (`src/utils/sqlite-message-store.ts:314`).
  - `connect()` yang gagal di langkah auth meninggalkan state `connecting` (`src/client/MiawClient.ts:~516`).
  - Migrasi file korup dicoba ulang di setiap `connect`.
  - CI miaw-api merah (dep `file:../miaw-core`).
  - Node PROD belum diverifikasi.
  - PR #14 masih open; setelah #17/#8 merge, ganti base #18 → `feat/miaw-maxchat-integration` dan #9 → `main`
    (`gh pr edit N --base ...`, miaw-api pakai `-R maxchat-id/miaw-api`).

## 5. Next task: selesaikan T15, lalu T16

1. Minta user scan QR ulang untuk `d0EpQi3K…`. Setelah status `connected`, jalankan
   `~/miaw/qa16.sh POST /instances/d0EpQi3K2IplkFAOwHXOzsbVYelyzg0u/send-text '{"to":"6285649186459","text":"[QA16] quote setelah logout","quoted":"AC7501A97E50175E268431093BABA6FA","chatJid":"6285649186459@s.whatsapp.net"}'`
   → harapannya ada warn `Quoted message is not stored` di `~/.pm2/logs/miaw-api-out.log` dan HP customer menerima pesan
   **tanpa** quote. Hasilnya diisi ke baris N8 di plan.md.
2. N1: 24 jam setelah tersambung, cek pm2 restart count (harus tetap 6 + 0), RSS (`pm2 jlist`), dan error log
   (`grep -E "Reached heap|MESSAGE_STORE_" ~/.pm2/logs/miaw-api-*.log`), lalu minta user konfirmasi tidak ada putus berulang.
   Isi baris N1.
3. Tutup T15: centang todo, hapus `~/miaw/qa16*` di dev-mis, ringkas hasil AC sebagai komentar di issue #16 dan PR #18
   (tanya user dulu), lalu Delivery Desk MC-640 (Smoke). Step 4 Merge butuh `booking_ref`, dan dev-mis bukan staging-clean,
   jadi tanya user apakah ini dicatat. Tanyakan juga apakah WIP dev-mis di-restore (`git stash pop`) setelah QA atau
   dev-mis dibiarkan di branch #16.

Acceptance T15: semua AC #16 tercatat lulus/gagal dengan bukti di plan.md "Hasil T15", todo T15 dicentang.
Lalu T16 (PROD via `maxchat-prod-deploy`, flag off → on, dengan persetujuan lead; verifikasi Node PROD ≥ 22.13).

Rollback dev-mis bila perlu: di kedua repo `git checkout <branch lama>` lalu `git stash pop` (stash `devmis-wip-20261010 ...`),
`pnpm install --frozen-lockfile && pnpm build` (core dulu), `cp .env.bak.20261206-t15 .env`, `pm2 restart miaw-api --update-env`.
Atau cukup ubah `MESSAGE_STORE=memory` lalu restart.

## 6. Perintah test

dev-mis (QA, jangan jalankan suite integrasi di sana; pakai `/usr/bin/ssh -T dev-mis` dari shell background):

```bash
cd ~/miaw && ./qa16.sh GET /instances                 # status + messageRetentionDays
node --no-warnings qa16-paging.mjs                    # paging v1/v2 vs DB
node --no-warnings -e "const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync('miaw-api/sessions/<id>/messages.db',{readOnly:true});console.log(db.prepare('select count(*) n from messages').get(),db.prepare('pragma integrity_check').get())"
```

Lokal, modul tersentuh:

```bash
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
# miaw-api (../miaw-api)
npx vitest run test/unit/routes/chat-messages-paging.test.ts test/unit/routes/v2-chats.test.ts
```

Lengkap: core `npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint`;
miaw-api `pnpm install && pnpm build && pnpm lint && pnpm exec vitest run --no-file-parallelism` (revert `pnpm-lock.yaml`
bila berubah). Test serial, RAM < 90%.
