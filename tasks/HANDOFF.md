# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-05, ke-11) — T10 selesai; T9 `5056f94`, T10 core `0ecb47d`, miaw-api `1a008f2`

Core:
- `performDispose` (`src/client/MiawClient.ts:2014`) → langkah cleanup terakhir `messageStore.close()` (kedua mode).
  `disconnect()` tidak menyentuh store (O2, sudah begitu). `clearSession` menghapus seluruh isi folder sesi
  (`AuthHandler.clearSession`) → `messages.db{,-wal,-shm}` dan `messages.json{,.untrimmed}` ikut hilang.
- `handlePollVote`: **tidak** ditambah cek epoch (kode mati, lihat Decisions log 2026-12-05); test membuktikan vote
  setelah clearSession tidak tertulis/ter-emit.
- Test baru `describe("sqlite store lifecycle")` di `tests/unit/message-store-client.test.ts` (3 test).

miaw-api (`../miaw-api`, **branch baru `feat/16-sqlite-message-store`** dari `origin/fix/bound-message-store` @ `d05621e`,
upstream di-unset — checkout sebelumnya `fix/core-8-message-store-shutdown` bersih):
- `src/config/index.ts`: env `MESSAGE_STORE` (`memory|sqlite`, lain → throw) + `MESSAGE_RETENTION_DAYS` (bulat ≥0);
  `src/server.ts` → `InstanceManagerOptions.messageStore`.
- `InstanceManager.setMessageRetentionDays(id, days)`: client + `config.clientOptions` + state + `persist()`.
  `InstanceState.messageRetentionDays` (efektif, dari `client.getRuntimeOptions()` saat create).
- `InstanceClientOptions` + schema `createInstance.clientOptions` + `updateInstance` dapat `messageRetentionDays`.
- PATCH `/instances/:id`: retensi lewat manager, webhook hanya bila ada field webhook. 4 schema respons di
  `routes/instances.ts` dapat `messageRetentionDays`. PATCH v2 `/instances/:id/runtime`: retensi lewat manager, sisa
  ke `setRuntimeOptions`.
- `findMessageById` (`routes/messaging.ts`), `requireMessage` (`v2/messaging-mutations.ts`), `resolveQuoted`
  (`v2/messaging-send.ts`) → `client.getStoredMessage(id, chatJid)`.
- Shutdown: tidak diubah (`InstanceManager.dispose` sudah dispose semua client → DB tertutup).
- Bukti: core `tests/unit` 31 suite / 605 hijau, `tsc --noEmit`, lint, build bersih; miaw-api `pnpm build`, `pnpm lint`,
  `pnpm test` 37 file / 439 hijau. `pnpm-lock.yaml` sempat berubah oleh `pnpm install` (libsignal transitif) → di-revert.

## 2. File berubah (sudah di-commit)

Core (T9 + T10): `src/utils/message-store.ts`, `src/utils/sqlite-message-store.ts`, `src/client/MiawClient.ts`,
`tests/unit/sqlite-message-store.test.ts`, `tests/unit/message-store-client.test.ts`, `tasks/{HANDOFF,plan,todo}.md`.
T9 = `5056f94`; T10 core = `0ecb47d` (hanya `performDispose` + describe lifecycle).

miaw-api (`1a008f2`, belum di-push): `src/{config/index.ts,server.ts,types/index.ts,schemas/index.ts,services/InstanceManager.ts}`,
`src/routes/{instances.ts,messaging.ts,v2/messaging-mutations.ts,v2/messaging-send.ts,v2/session.ts}`, test baru
`test/unit/routes/instances-retention.test.ts`, test diubah: config/message-store-limits, InstanceManager.message-store,
v2-session, 6 route test (mock `getStoredMessage`), 5 mock `MiawClient` service (+`getRuntimeOptions`).

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris 2026-12-05 (T10).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal.
- **miaw-api paging belum ada**: query `limit`/`before` + `nextCursor` di `basic-gets.ts:275-296` dan
  `v2/chats.ts:116-136` (Remediasi 1/D10). Tidak tercantum di T10; tanpa ini `getChatMessages(jid)` via API hanya
  memberi isi cache. **Diputuskan user 2026-12-05: dikerjakan sebelum CP1, di sesi berikutnya.**
- Prune saat disk penuh: DELETE bisa gagal → hanya dilaporkan sekali per episode (`failing`), dicoba lagi jam berikutnya.
- Setelah `clearSession()` mode sqlite, store baru belum terbuka (`invalidateSessionData`): `put` = no-op
  (`"duplicate"`) sampai `connect`. Socket lama yang masih hidup tidak bisa menulis ke store baru (memory mode:
  perilaku lama, upsert socket lama bisa masuk store baru — di luar scope).
- miaw-api `InstanceState.messageRetentionDays` diisi sekali saat create; `replaceProxy` membangun client baru dari
  config yang sama → nilai tetap benar.
- Migrasi: batch dikomit sinkron di callback parser → satu chunk 1 MB bisa memuat >1 batch tanpa yield di
  antaranya; lag diukur di T11 (AC p99 < 100 ms, file ±150 MB).
- Migrasi file korup permanen dicoba ulang (dan gagal) di setiap `connect` — hanya warn.
- `connect()` yang gagal di langkah auth (error generik, `autoReconnect:false`) meninggalkan state
  `connecting` — perilaku lama (catch di `src/client/MiawClient.ts:~516`); test me-reset state manual
  (`tests/unit/message-store-client.test.ts:251`).
- `update()` yang gagal ditulis hanya ter-report, tidak diantre (`src/utils/sqlite-message-store.ts:314`); hilang saat restart.
- Warm cache (`src/utils/sqlite-message-store.ts:455`) tidak menyertakan poll lama di luar batas per chat
  (memory load menyimpannya); `get` tetap jatuh ke DB.
- Docs (`docs/USAGE.md`, `docs/CLI.md`) belum menyebut `messageStore`, paging, `getStoredMessage` → T13.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #15 belum dibuka; PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: paging miaw-api, lalu CP1 — full suite hijau core + api

1. Paging miaw-api (§4, disetujui user): query `limit` 1..500 default 50 (400 di luar), `before` cursor,
   respons `nextCursor`, di `basic-gets.ts` + `v2/chats.ts`; tanpa `limit`/`before` = perilaku lama.
2. Commit paging (miaw-api, + core bila perlu).
3. CP1: core `npm run build` + `tests/unit` + lint; miaw-api `pnpm build && pnpm lint && pnpm test`. Semua sudah hijau
   per akhir sesi ini — ulangi setelah paging.

Acceptance CP1: kedua suite hijau, build + lint bersih, todo CP1 dicentang. Lalu T11.

## 6. Perintah test

Modul tersentuh T7–T10 (cepat):

```bash
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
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

Jangan jalankan suite integrasi di dev-mis.
