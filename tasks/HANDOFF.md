# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-06, ke-15) — T13 AC + docs + Delivery Desk

- Issue #16 body ditulis ulang sesuai kode final (desain, scope, AC 8 non-teknis + 11 teknis). Backup body lama:
  `/tmp/claude-1000/s/096894763866/scratchpad/issue16-old.md` (scratchpad, bisa hilang; versi lama juga di riwayat edit GitHub).
- Delivery Desk: task **MC-640** dibuat (belum ada sebelumnya), Req + Spec dicatat (step 2, `spec_link` = issue #16),
  link `https://delivery.maxchat.dev/features/MC-640` ditambahkan di akhir body issue. Warning soft `MODULE_HELD`
  (Athiq pegang Omnichannel/Miaw Core lewat MC-565). Card: Start/End Dev 2026-12-06, project status "Pull Request".
- Docs ditulis; miaw-api `pnpm build` + `pnpm lint` bersih, vitest paging 2 file / 21 hijau. Core hanya docs (tanpa build ulang).

## 2. File berubah — **BELUM di-commit** (dua repo)

miaw-core:
- `docs/USAGE.md`: baris opsi `messageStore`/`messageRetentionDays`/`maxMessagesPerChat`/`maxStoredMessages`, section
  baru "Message Store" (retensi, migrasi, warm, lifecycle, kode error), contoh paging `getChatMessages` + `getStoredMessage`.
- `docs/CLI.md`: `get messages --limit` = N terbaru seluruh store.
- `CHANGELOG.md` [Unreleased]: Added (sqlite, retensi, paging, getStoredMessage, error) + Changed (migrasi, getLastMessages).
- `tasks/{HANDOFF,plan,todo}.md`: T13 dicentang, status plan, 2 baris Decisions log.
miaw-api (`feat/16-sqlite-message-store`):
- `.env.example` (`MESSAGE_STORE`, `MESSAGE_RETENTION_DAYS`), `README.md` (tabel config + PATCH), `docs/API.md` (paging
  chat messages, runtime `messageRetentionDays`), `CHANGELOG.md` [Unreleased] Added/Changed.
- Teks swagger saja: `src/utils/message-paging.ts`, `src/routes/basic-gets.ts`, `src/routes/v2/chats.ts` — "newest first"
  diganti "halaman dari terbaru ke lebih lama, isi tiap halaman oldest first" (kode `page()` memang mengembalikan begitu).

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: 2 baris
2026-12-06 "T13:" (page cache SQLite tidak dibuat env; MC-640 dibuat dan dicatat sampai Spec).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal.
- Prune saat disk penuh: DELETE bisa gagal → hanya dilaporkan sekali per episode (`failing`), dicoba lagi jam berikutnya.
- Setelah `clearSession()` mode sqlite, store baru belum terbuka (`invalidateSessionData`): `put` = no-op
  (`"duplicate"`) sampai `connect`. Socket lama yang masih hidup tidak bisa menulis ke store baru (memory mode:
  perilaku lama, upsert socket lama bisa masuk store baru — di luar scope).
- miaw-api `InstanceState.messageRetentionDays` diisi sekali saat create; `replaceProxy` membangun client baru dari
  config yang sama → nilai tetap benar.
- Migrasi: batch dikomit sinkron di callback parser (tanpa yield antar-batch dalam satu chunk 1 MB); dengan
  batch 1000 lag p99 38 ms — cukup, tidak diubah lebih jauh.
- Warm cache tetap sinkron: ±150–470 ms per `open()` (dev-mis), tidak lagi tumbuh dengan isi DB (T12 F2). Restore
  miaw-api dengan N instance = N jeda terpisah (restore yield antar client).
- Migrasi file korup permanen (termasuk JSON salah bentuk, F4) dicoba ulang (dan gagal) di setiap `connect` — hanya warn.
- `connect()` yang gagal di langkah auth (error generik, `autoReconnect:false`) meninggalkan state
  `connecting` — perilaku lama (catch di `src/client/MiawClient.ts:~516`); test me-reset state manual
  (`tests/unit/message-store-client.test.ts:251`).
- `update()` yang gagal ditulis hanya ter-report, tidak diantre (`src/utils/sqlite-message-store.ts:314`); hilang saat restart.
- Warm cache tidak menyertakan poll lama di luar batas per chat
  (memory load menyimpannya); `get` tetap jatuh ke DB.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Perubahan T13 belum di-commit (lihat §2) — commit dulu sebelum T14.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #15 belum dibuka; PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: T14 — PR core + api (link #16, #15, #8)

1. Commit perubahan T13 di kedua repo (docs core + tasks; docs + swagger miaw-api), push.
2. PR miaw-core `feat/16-sqlite-message-store` → base `fix/bound-message-store` (PR #15 belum dibuka; #16 dibangun di
   atasnya — putuskan dengan user: buka #15 dulu atau PR #16 bertumpuk). PR miaw-api branch sama.
3. Body PR: ringkasan, link issue #16/#15/#8, link `Delivery Desk: https://delivery.maxchat.dev/features/MC-640`,
   bukti test (core 31/607, api 38/455) + hasil T11/T12.
4. Delivery Desk: catat step 3 Build dengan `branch` + `pr_url` (diminta `missing_next_step_data`).

Acceptance T14: dua PR terbuka dan saling link, CI hijau (bila ada), MC-640 di step 3 dengan `pr_url`, todo T14 dicentang.
Lalu T15 (dev-mis `MESSAGE_STORE=sqlite` + QA AC).

## 6. Perintah test

Pengukuran T11 (di luar suite):

```bash
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts crash 20
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts migrate 150
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts soak 60   # 1 jam
```

Modul tersentuh T7–T10 (cepat):

```bash
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts

# miaw-api paging (T10b), dari ../miaw-api
npx vitest run test/unit/routes/chat-messages-paging.test.ts test/unit/routes/v2-chats.test.ts
```

Lengkap:

```bash
# miaw-core
npm run build
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit   # semua unit (npm test ikut integrasi)
npm run lint

# miaw-api (../miaw-api, branch feat/16-sqlite-message-store); core harus di-build dulu (file:../miaw-core → dist)
pnpm install && pnpm build && pnpm lint && pnpm test   # revert pnpm-lock.yaml bila install mengubahnya
```

Aturan user: test dijalankan **serial**, RAM jangan tembus 90% (`/tmp` lokal = tmpfs). miaw-api pakai
`pnpm exec vitest run --no-file-parallelism`. Benchmark berat boleh di dev-mis (folder sementara, `nice -n 19 ionice -c3`,
hapus setelahnya; dari background pakai `/usr/bin/ssh -T`, alias `ssh` = kitten butuh TTY).
Jangan jalankan suite integrasi di dev-mis.
