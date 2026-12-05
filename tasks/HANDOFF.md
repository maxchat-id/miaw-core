# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-05, ke-14) — T12 unified review + remediasi

pi-review (GPT, outside voice) atas plan.md + diff core `ac17241..HEAD` + diff miaw-api `d05621e..a97767c`:
5 temuan, semua diverifikasi. Disposisi user: F1/F2/F4/F5 diperbaiki, F3 ditolak. Detail + angka: plan.md "Hasil T12".
- F2 (warm cache): terbukti — `open()` lama naik linear (1M baris: 1,9 s). Algoritma top-k per chat → 0,4 s.
  Diukur di dev-mis (lokal tidak layak: `/tmp` tmpfs = RAM, `/home` 99%).

Verifikasi (serial, RAM guard): core build + lint bersih, `tests/unit` 31/607; miaw-api build + lint bersih,
vitest 38/455.

## 2. File berubah (core `05aca57`, miaw-api `07ad0de`, docs commit terpisah; semua sudah di-push)

miaw-core (`05aca57`):
- `src/utils/sqlite-message-store.ts`: statement `warm` → `warmChats` + `warmChat` + `payloadOf`; `warm()` baru
  (top-k per chat dengan batas berjalan); `runMigration` lempar `SyntaxError` bila reader mengembalikan `false` (F4).
- `tests/unit/sqlite-message-store.test.ts`: test ekuivalensi warm vs oracle (PRNG minstd, 3 nilai ts); test F4.
miaw-api (`07ad0de`, branch `feat/16-sqlite-message-store`):
- `src/services/InstanceManager.ts`: `replaceProxy` → `dispose()` (F1); log `Instance error` + `code` (F5).
- `test/unit/services/InstanceManager.test.ts`: assert `dispose` di test replaceProxy; test `code` (menunggu
  `persistQueue` agar tulis registry tidak bocor ke test berikutnya).
- `tasks/{HANDOFF,plan,todo}.md` (core): Hasil T12, 3 baris Decisions log, centang T12.
Sebelumnya: core T11 `6270f71`; miaw-api T10 `1a008f2`, T10b `a97767c`.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: baris
2026-12-05 "T12:" (F3 ditolak; F2 tetap sinkron, +45 ms di DB kecil diterima) dan aturan test serial + RAM guard.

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
- Docs (`docs/USAGE.md`, `docs/CLI.md`, docs miaw-api) belum menyebut `messageStore`, paging (core + query API), `getStoredMessage` → T13.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #15 belum dibuka; PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: T13 — AC (dan TC bila perlu) sesuai PR final + docs

1. Sesuaikan body/AC issue #16 dengan implementasi final: payload JSON compact (bukan blob proto), file asli
   **tidak** di-rename `.migrated`, `DELETE /instances/:id` **tidak** menghapus DB, paging `limit`/`before`/`nextCursor`,
   batch migrasi 1000, warm cache top-k. Dua versi AC (QA non-teknis + teknis) per `~/.claude/WORKFLOW.md`.
2. Docs: `docs/USAGE.md`, `docs/CLI.md`, docs miaw-api — `messageStore`, `messageRetentionDays`, paging, `getStoredMessage`,
   env `MESSAGE_STORE`/`MESSAGE_RETENTION_DAYS`.
3. Sync AC ke issue + Delivery Desk Spec (skill `delivery-desk`).

Acceptance T13: AC/TC di issue #16 cocok dengan kode final, docs menyebut semua opsi/route baru, todo T13 dicentang.
Lalu T14 (PR core + api).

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
