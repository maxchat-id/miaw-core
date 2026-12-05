# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-06, ke-16) — T14 PR

- Commit T13: core `3ec905b` (docs) + `a9c5f08` (tasks), miaw-api `8ee0b7a` (docs + swagger). Kedua branch di-push.
- PR bertumpuk (pilihan user), semua saling link + link MC-640 di PR #16:
  - core **#17** `fix/bound-message-store` → `feat/miaw-maxchat-integration` (Closes #15, Refs #8). Branch milik
    iqbal; ikut membawa merge #14 (`e577cd2`) → sebaiknya #14 merge dulu.
  - api **#8** `fix/bound-message-store` → `main`.
  - core **#18** `feat/16-sqlite-message-store` → `fix/bound-message-store` (22 commit, Closes #16).
  - api **#9** `feat/16-sqlite-message-store` → `fix/bound-message-store`.
- Delivery Desk MC-640: step 2 → 3 (pass), `branch` + `pr_url` (#18) + related PR. Tidak ada warning;
  `missing_next_step_data` = `booking_ref` (untuk step 4 Merge staging).
- CI: core tidak punya CI. miaw-api `quality` **merah** di #8 dan #9 — masalah lama, bukan dari PR ini: `pnpm install`
  gagal `ENOENT ... /home/runner/work/miaw-api/miaw-core` karena dep `file:../miaw-core`; `main` merah sejak Okt.

## 2. File berubah — belum di-commit

- `tasks/{HANDOFF,plan,todo}.md`: T14 dicentang, status plan, 1 baris Decisions log.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: 1 baris
2026-12-06 "T14:" (PR bertumpuk di atas #15; ganti base setelah #15 merge).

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
- Setelah #17/#8 merge: ganti base #18 → `feat/miaw-maxchat-integration`, #9 → `main` (`gh pr edit N --base ...`;
  miaw-api wajib `-R maxchat-id/miaw-api`, repo punya remote `upstream` biji-dev dan `gh` belum punya default).
- CI miaw-api rusak (dep `file:../miaw-core`) — di luar scope, belum ada issue.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: T15 — dev-mis `MESSAGE_STORE=sqlite` + QA AC

1. Baca memori dev-mis (port :3001, `pnpm install` sebelum restart, jangan jalankan suite integrasi di sana).
2. Deploy core `feat/16-sqlite-message-store` + api branch sama ke dev-mis, set `MESSAGE_STORE=sqlite`, restart.
3. Verifikasi migrasi `messages.json` → SQLite per instance (log progress, jumlah pesan), RSS stabil, paging
   `GET .../chats/:chatJid/messages?limit&before`, quote/edit/delete pesan lama, retensi PATCH.
4. QA AC issue #16 (8 non-teknis + 11 teknis) — catat hasil per AC; Delivery Desk bila sudah sampai Smoke
   (step 4 Merge butuh `booking_ref` — dev-mis bukan staging-clean, tanyakan user apakah dicatat).

Acceptance T15: dev-mis jalan mode sqlite tanpa crash, semua AC #16 tercatat lulus/gagal dengan bukti, todo T15 dicentang.
Lalu T16 (PROD, persetujuan lead).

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
