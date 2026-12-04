# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04, ke-2)

- **Gate T0–T2 lolos.** Jawaban dikomentari di #16
  (https://github.com/maxchat-id/miaw-core/issues/16#issuecomment-7403369678), tiga checklist
  "Pertanyaan" di body #16 dicentang.
  - T0: user konfirmasi **ada** konsumen history > 500/chat (fitur tidak disebut).
  - T1: dev-mis `v22.21.0` (`/usr/bin/node`, sama dengan exe proses miaw-api pid 824). PROD
    **diasumsikan** Node 22 atas keputusan user; host PROD miaw tidak terpetakan di memori/skill.
    Driver: `node:sqlite`, `engines.node` → `>=22.13`.
  - T2: retensi bisa diatur: opsi `messageRetentionDays` di `MiawClient`, env
    `MESSAGE_RETENTION_DAYS` di miaw-api, default 90, `0` = tanpa batas umur.
  - Tambahan: retensi **per instance** (create body `clientOptions.messageRetentionDays`, fallback env)
    dan bisa diubah via `PATCH /instances/:id` tanpa reconnect. Masuk scope #16, dikomentari di issue
    (https://github.com/maxchat-id/miaw-core/issues/16#issuecomment-7404094519) dengan AC teknis 9–10
    baru. AC 9–10 hanya ada di komentar, belum di body issue — gabungkan di T13.

## 2. File berubah

- `tasks/plan.md` — status, bagian Gate, baris Retensi (per instance + PATCH) di Desain, 4 baris Decisions log.
- `tasks/todo.md` — T0–T2 dicentang.
- `tasks/HANDOFF.md` — file ini.
- `package.json` — **bukan dari sesi ini**, belum di-commit (`jest --runInBand` di test scripts).
  Biarkan; jangan ikut commit trio.

## 3. Keputusan

Lihat **Decisions log** di [plan.md](plan.md). Baru sesi ini: gate lolos, `node:sqlite` +
`engines >=22.13`, retensi 90 hari configurable, retensi per instance + PATCH.

## 4. Setengah jalan / masalah diketahui

- Belum ada kode, belum ada test gagal.
- Titik sentuh miaw-api untuk retensi (belum diubah, repo `../miaw-api`):
  `src/services/InstanceManager.ts:455` (`createClient`, pola fallback `syncFullHistory`),
  `:42` (`persistableClientOptions`, ikut persist), `src/routes/instances.ts:222` (PATCH, kini hanya
  webhook), schema `updateInstance` di `src/schemas/index.ts`; cek juga `src/routes/v2/instances.ts`.
  Checkout miaw-api saat ini `fix/core-8-message-store-shutdown`, bukan `fix/bound-message-store`.
- Node PROD belum diverifikasi: wajib cek exe proses miaw-api PROD sebelum T16 (kalau <22.13,
  `node:sqlite` butuh flag atau ganti `better-sqlite3`).
- `node:sqlite` di Node 22 masih mengeluarkan `ExperimentalWarning` saat import; putuskan di T3
  apakah ditekan atau dibiarkan.
- Node lokal `v24.22.1` (cukup). Jest pakai `--experimental-vm-modules`; pastikan `node:sqlite`
  bisa di-import di bawah Jest sebelum T6.
- PR #15 (core + api) belum dibuka iqbal; kalau `fix/bound-message-store` di-rebase, rebase
  `feat/16-sqlite-message-store` juga.
- PR #14 (`fix/13-post-pairing-reconnect`) masih open; cek saat wiring lifecycle DB di reconnect.
- Template spec delivery-desk (`references/spec-templates.md`) tidak ditemukan di mesin ini.

## 5. Next task: T3 (desain final)

1. Baseline: `git grep -n messagesStore src/client/MiawClient.ts` (±28 titik) dan baca
   `src/utils/message-store.ts` (#15).
2. Petakan tiap titik ke metode interface `MessageStore` (put, putMany, get, listByChat, delete,
   update, prune, close, destroy); tandai mana yang sync dan harus jadi async (Baileys
   `getMessage`, quote lookup, poll decrypt).
3. Tulis ke plan.md: tabel titik → metode, Impact Analysis dengan baris konkret, keputusan
   ExperimentalWarning, dan alur retensi per instance (setter `MiawClient` + PATCH miaw-api). Lalu T4: `pi-review --plan tasks/plan.md` + eng review, tunggu approval.

## 6. Perintah test

```bash
# miaw-core
npm run build
npm test                                        # semua unit
npx jest tests/unit/message-store-limits.test.ts tests/unit/message-store-persistence.test.ts  # (pakai NODE_OPTIONS='--experimental-vm-modules')
npm run lint

# miaw-api (../miaw-api, branch fix/bound-message-store)
pnpm install && pnpm build && pnpm test
```

Jangan jalankan suite integrasi di dev-mis.
