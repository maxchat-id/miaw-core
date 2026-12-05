# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-05, ke-12) — T10b paging miaw-api + CP1 hijau

miaw-api `a97767c` (branch `feat/16-sqlite-message-store`, belum di-push), di atas `1a008f2`:
- `src/utils/message-paging.ts` (baru): `messagePagingQuery` (schema query: `limit` integer 1..500 **tanpa default**,
  `before` string minLength 1) + `toMessagePaging(query)` → `undefined` bila keduanya kosong.
- GET `/instances/:instanceId/chats/:jid/messages` (v1, `basic-gets.ts`): querystring + paging; respons = `result`
  core apa adanya (`nextCursor` ada hanya bila masih ada halaman lebih tua).
- GET v2 `/instances/:instanceId/chats/:chatJid/messages` (`v2/chats.ts`): idem; `data.nextCursor` selalu ada
  (`null` di halaman akhir / tanpa paging), pola sama dengan catalog/newsletters.
- Tanpa `limit`/`before` → `getChatMessages(jid)` (cache, perilaku lama). `before` saja → core default 50.
  `limit` di luar 1..500 / bukan angka → 400 dari schema. Cursor asing → core `success:false` → 400.
- Test baru `test/unit/routes/chat-messages-paging.test.ts` (15 test, v1 + v2).

CP1 (bukti): core `npm run build`, `tests/unit` 31 suite / 605 hijau, lint bersih; miaw-api `pnpm build`, `pnpm lint`,
`pnpm test` 38 file / 454 hijau (log level 50 di output = test kasus gagal yang disengaja). `pnpm-lock.yaml` di-revert lagi.

## 2. File berubah (sudah di-commit)

miaw-api `a97767c`: `src/utils/message-paging.ts`, `src/routes/basic-gets.ts`, `src/routes/v2/chats.ts`,
`test/unit/routes/chat-messages-paging.test.ts`. Core: hanya `tasks/{HANDOFF,plan,todo}.md` (belum di-commit).
Sebelumnya: core T9 `5056f94`, T10 `0ecb47d`; miaw-api T10 `1a008f2`.

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris 2026-12-05 (T10, T10b).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal.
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
- Docs (`docs/USAGE.md`, `docs/CLI.md`, docs miaw-api) belum menyebut `messageStore`, paging (core + query API), `getStoredMessage` → T13.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #15 belum dibuka; PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: T11 — crash-safety + soak + migrasi ±150 MB

Spesifikasi: `plan.md:199-200` (AC migrasi: event-loop lag p99 < 100 ms, startup instance lain tidak terblokir),
`plan.md:243-244`, `plan-review.md:55-90` (ukur heap + waktu migrasi 1 file ±150 MB → putuskan batas 2 migrasi
bersamaan tetap/ubah), `plan-review.md:323-328,371`.
1. Crash: child process menulis ke `SqliteMessageStore`, kill -9 di tengah → buka lagi tanpa error, data ter-commit utuh.
2. Migrasi: generate `messages.json` ±150 MB → ukur waktu, heap puncak, event-loop lag p99 (`perf_hooks.monitorEventLoopDelay`).
   Lihat §4 "batch dikomit sinkron di callback parser".
3. Soak lokal 1 jam: banjir pesan grup (tanpa WA nyata — `put` langsung / client dengan socket palsu), RSS stabil.
   Script di luar suite (scratchpad atau `scripts/`), hasil angka dicatat di plan.md.

Acceptance T11: ketiga pengukuran tercatat, AC p99 < 100 ms terpenuhi (atau remediasi diputuskan bersama user),
todo T11 dicentang. Lalu T12 (pi-review).

## 6. Perintah test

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

Jangan jalankan suite integrasi di dev-mis.
