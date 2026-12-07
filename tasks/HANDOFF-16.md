# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan-16.md](plan-16.md) · Todo: [todo-16.md](todo-16.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)
PR: core #18 (← #17 untuk #15), api #9 (← #8). Delivery Desk MC-640 step 5 passed (step 4 skipped).

> **Diarsipkan 2026-12-07** (trio aktif pindah ke #19: [HANDOFF-19.md](HANDOFF-19.md)). #16 **belum** tutup: sisa §5
> (ack `STEPS_SKIPPED` + `blast_radius` MC-640, merge PR, T16 PROD) — non-coding, tetap dilacak di sini.

## 1. Yang baru dikerjakan (sesi 2026-12-07, ke-20) — cek akhir N1, T15 ditutup

- Cek akhir N1 2026-12-07 05:47Z (±32 jam setelah mulai): pm2 restart count **6** (tetap), online, RSS **244 MB**,
  0 match `Reached heap|MESSAGE_STORE_`. Dalam jendela 24 jam **0** putus. Setelahnya 2× `connectionClosed`
  (2026-12-06 21:40Z dan 23:34Z), attempt 1, `connected` lagi dalam 5 s. DB 1460 baris, `integrity_check` ok,
  0 baris lewat cutoff 90 hari + 1 jam (1 baris lewat 123 s = wajar, prune per jam). Log pm2 pakai jam WIB (+7).
- plan-16.md: N1 lulus, judul "Hasil T15" tanpa "sementara", status T15 selesai. todo-16.md: T15 dicentang.
- User konfirmasi: aman di HP (tidak ada putus berulang). Baris N1 plan-16.md diperbarui.
- `~/miaw/qa16*` di dev-mis dihapus (5 file, termasuk backup cleanup Mongo). dev-mis **tetap** di branch #16
  (`MESSAGE_STORE=sqlite`); stash WIP `devmis-wip-20261010` dibiarkan di kedua repo.
- Ringkasan AC dikomentari di issue #16 (`issuecomment-7473232520`) dan PR #18.
- Delivery Desk MC-640: step 3 → 5 pass (dev-mis). Warning loud `STEPS_SKIPPED` (step 4 Merge, PR belum merge ke staging)
  belum di-ack; soft `NO_STAGING_BOOKING`. `qa_status` = `awaiting_stamp`, owed `blast_radius`.

### Sesi ke-19 — cek sementara N1

- 2026-12-05 21:56Z (28 menit setelah N1 mulai): restart count 6, status online, RSS 272 MB, 0 match
  `Reached heap|MESSAGE_STORE_` di kedua log pm2. DB `d0EpQi3K…`: 1416 baris (dari 1755 setelah sync, artinya 339 sudah
  dipangkas retensi), **0 baris > 90 hari**, `integrity_check` ok, `messageRetentionDays` 90. Kekhawatiran "history sync
  bawa pesan > 90 hari" sudah terjawab: tidak ada. Hasil dicatat di baris N1 plan-16.md.
- Catatan: kolom `ts` dalam **detik**. Cutoff query harus `Math.floor(Date.now()/1000) - 90*86400`.

### Sesi ke-18 — T15 berjalan, tinggal N1

- Scan pertama (21:12Z) **salah nomor**: HP customer `6285649186459` ter-pairing ke `d0EpQi3K…` → chat pribadi HP itu
  ikut masuk Inbox WA Basic tenant via webhook (termasuk link issue #16 di channel wabasic). Sudah di-logout via API
  (folder sesi 0 file). Yang masuk Mongo hanya 1 pesan live (notif bot grup "Maxchat GitHub" `120363155360912279`
  dari edit issue #16; history sync tidak disimpan backend). Sudah dibersihkan (user setuju): chat/contact/message/
  2 inittempreports/maus tenant + `client.messageids`/`inbound_dedup`, koreksi counter `usagereports`, `monthlyusagereports`,
  `reports` (−1 tiap counter, bot di-`$pull`). Backup: `~/miaw/qa16-cleanup-backup.json` (EJSON), script `~/miaw/qa16-cleanup.js` (keduanya dihapus sesi ke-20).
- Rescan nomor benar `6289521850468:20` 21:27:58Z. History sync isi ulang DB (1755 baris), termasuk `AC7501…` di chat customer.
  Quote ke pesan itu terkirim `3EB0114CF9456B74C2FD05` tanpa warn `not stored`.
- N8 → **lulus, AC 8 direvisi** (user setuju): logout tetap menghapus DB; setelah rescan hanya pesan yang di-sync ulang HP
  yang tersedia. Body issue #16 sudah di-update (AC non-teknis 8). Quote tampil di HP customer (dikonfirmasi user).
- N1 mulai 2026-12-05 21:28Z: pm2 restart count 6, RSS 272 MB (setelah history sync).

### Sesi sebelumnya (ke-17)

- dev-mis (`/home/max/miaw`) sekarang menjalankan core `5c4df37` + api `8ee0b7a`, branch `feat/16-sqlite-message-store`,
  pm2 `miaw-api` :3001, `.env` berisi `MESSAGE_STORE=sqlite` (blok `# #16 T15 QA (2026-12-06)` di akhir file).
- Status plan-16.md: T15 berjalan. Hasil per AC ada di tabel **plan-16.md "Hasil T15"**: 17 dari 19 AC sudah tercatat, semuanya lulus
  (ada yang lulus dengan catatan).
- Sisa saat itu: N8 (sudah selesai sesi ke-18) dan N1 (observasi 24 jam).

## 2. File berubah

- (ke-20) `tasks/plan-16.md`: N1 lulus, status T15 selesai. `tasks/todo-16.md`: T15 [x]. `tasks/HANDOFF-16.md`.
- (ke-19) `tasks/plan-16.md`: baris N1 di "Hasil T15" (+cek sementara). `tasks/HANDOFF-16.md`.
- (ke-18) `tasks/plan-16.md`: baris status, "Hasil T15" (N8 lulus dengan bukti nomor benar, N1 berjalan), Decisions log (+2 baris sesi ke-18).
- Issue #16 body: AC non-teknis 8 direvisi (sesi ke-18).
- Mongo dev-mis (DB `tenant_d0EpQi3K…` + `client`): 8 dokumen dihapus, 3 counter dikoreksi (lihat §1).
- `tasks/HANDOFF-16.md`: file ini.
- Tidak ada perubahan kode.

Perubahan di dev-mis (di luar repo lokal):
- `miaw-core` dan `miaw-api`: WIP 2026-10-10 di-stash (`git stash list` → `devmis-wip-20261010 before #16 T15 (...)`).
  Branch sebelumnya: core `fix/business-message-normalization-devmis` `f3e1704`, api `main` `17472ef`.
- `miaw-api/.env.bak.20261206-t15`: `.env` sebelum T15.
- `~/miaw/qa16*` (helper curl, script paging, backup DB, backup + script cleanup Mongo): **dihapus** sesi ke-20.

## 3. Keputusan (sudah masuk Decisions log plan-16.md)

- WIP dev-mis di-stash, tidak dibuang; :3001 diganti branch #16 (pilihan user).
- AC "> 500 pesan" tidak diuji dengan banjir pesan sungguhan, karena nomor berisiko kena flag atau blokir (user setuju).
  Untuk bagian ini bukti diambil dari unit test dan T12.
- Pesan yang dikirim langsung lewat miaw-api tidak muncul di Inbox. Ini perilaku lama (`selfSentIds`,
  `src/client/MiawClient.ts:1066-1085`), sehingga diabaikan (user). Uji quote end-to-end lewat UI Inbox boleh dilakukan, tapi tidak wajib.
- (ke-18) AC 8 direvisi, bukan kode diubah: history sync WA mengisi ulang DB setelah rescan; DB tetap dihapus saat logout
  (perilaku lama + cegah data nomor lama bocor ke nomor baru di instance ID sama). DB per nomor = di luar scope.
- (ke-18) Bersihkan Mongo dev-mis dari scan salah nomor: hapus per `_id` + backup, counter −1; selisih lama
  `monthlyusagereports.userInit` (6 vs 5 nomor, race `user_init` ganda) dibiarkan.
- (ke-18) Selalu cek `phoneNumber`/`creds.me` setelah user scan, sebelum uji apa pun.
- Jangan ulangi D1–D12 dan ledger R1–R11.

## 4. Setengah jalan / masalah diketahui

- Instance tenant `d0EpQi3K2IplkFAOwHXOzsbVYelyzg0u` sudah `connected` lagi (nomor `6289521850468`, HP customer QA `6285649186459`).
- (selesai ke-20) Pesan > 90 hari: 0 baris lewat cutoff + 1 jam pada cek akhir.
- `hi-probe-nofull` dibuat ulang lewat POST dan berstatus `disconnected`. Itu perilaku lama: POST tidak auto-connect.
- CLI `get messages --limit` tidak diuji di dev-mis, karena akan membuka koneksi WA kedua ke sesi yang sama.
- pm2 restart count `miaw-api` = 6, semuanya restart yang disengaja. Kenaikan di atas 6 berarti crash.
- Belum ada `pm2 save`; daftar proses tidak berubah, jadi itu tidak masalah.
- Masalah lama dari HANDOFF sebelumnya tetap berlaku:
  - Tiga celah dipindah ke issue #19 (2026-12-07): `update()` gagal tidak diantre, `connect()` gagal sebelum socket
    meninggalkan `connecting` (auto-reconnect berhenti total), migrasi file korup diulang tiap connect.
  - CI miaw-api merah (dep `file:../miaw-core`).
  - Node PROD belum diverifikasi.
  - PR #14 masih open; setelah #17/#8 merge, ganti base #18 → `feat/miaw-maxchat-integration` dan #9 → `main`
    (`gh pr edit N --base ...`, miaw-api pakai `-R maxchat-id/miaw-api`).

## 5. Next task: penutupan T15 (perlu persetujuan user), lalu T16

1. MC-640: tanya user alasan untuk ack `STEPS_SKIPPED` (kirim `acknowledged_warnings` dengan kata-kata user), lalu
   usulkan `blast_radius` (risiko: storage pesan miaw, semua tenant WA Basic → kandidat high) untuk stamp QA.
2. Merge PR: setelah #17/#8 merge, ganti base #18 → `feat/miaw-maxchat-integration` dan #9 → `main`.

Lalu T16 (PROD via `maxchat-prod-deploy`, flag off → on, dengan persetujuan lead; verifikasi Node PROD ≥ 22.13).

Rollback dev-mis bila perlu: di kedua repo `git checkout <branch lama>` lalu `git stash pop` (stash `devmis-wip-20261010 ...`),
`pnpm install --frozen-lockfile && pnpm build` (core dulu), `cp .env.bak.20261206-t15 .env`, `pm2 restart miaw-api --update-env`.
Atau cukup ubah `MESSAGE_STORE=memory` lalu restart.

## 6. Perintah test

dev-mis (QA, jangan jalankan suite integrasi di sana; pakai `/usr/bin/ssh -T dev-mis` dari shell background):

```bash
cd ~/miaw && curl -s -H "x-api-key: $(grep ^API_KEY= miaw-api/.env | cut -d= -f2)" localhost:3001/instances  # status + retensi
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
