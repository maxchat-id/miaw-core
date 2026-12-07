# HANDOFF — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md) (#16 belum tutup, sisa non-coding)
Branch: `fix/19-store-connect-gaps` (dari `feat/16-sqlite-message-store` @ `6325d65`; PR nanti bertumpuk di atas core #18)

## 1. Yang baru dikerjakan (sesi 2026-12-07, ke-1)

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

## 3. Keputusan

- Tiga celah satu issue (#19), user. CI merah miaw-api tidak termasuk (repo lain).
- A1: satu branch, bertumpuk di atas #18 (user). T0 selesai.
- Plan revisi R1–R10 disetujui; R3 (`maxReconnectAttempts: 0` → `Infinity`) di luar scope, kandidat issue terpisah.

## 4. Setengah jalan / masalah diketahui

- Nomor baris di plan.md diambil dari `feat/16-sqlite-message-store` @ `6325d65`.

## 5. Next task: T2 (item 1 — antrean `pendingUpdates`)

Desain final di plan.md "Item 1" (R4–R7). Baca `src/utils/sqlite-message-store.ts`: `update` (`:369`), `get`/`findMessages`
(`:342-367`), `page` (`:400`), `edge`, `prune` (`:464`), `close`/`destroy` (`:658-680`), `write`/`writePending`/
`rollback`/`writeFailed`/`writeSucceeded` (`:738-850`). Test: `tests/unit/sqlite-message-store.test.ts` (cara memaksa
tulisan gagal sudah ada di suite itu), suite kontrak `tests/unit/message-store-contract.test.ts`.

Acceptance T2: test plan "Item 1" merah sebelum fix, hijau setelahnya; suite unit core tetap hijau; build + lint bersih.

## 6. Perintah test

```bash
npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
```

Serial, RAM < 90%.
