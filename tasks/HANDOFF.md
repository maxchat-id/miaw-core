# HANDOFF — Issue #19: update gagal tidak diantre, state `connecting` tertinggal, migrasi file korup diulang

Issue: https://github.com/maxchat-id/miaw-core/issues/19 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-16.md](HANDOFF-16.md) (#16 belum tutup, sisa non-coding)
Branch: `fix/19-store-connect-gaps` (dari `feat/16-sqlite-message-store` @ `6325d65`; PR nanti bertumpuk di atas core #18)

## 1. Yang baru dikerjakan (sesi 2026-12-07, ke-1)

- Issue #19 dibuat dari HANDOFF-16 §4 (tiga celah digabung, permintaan user). Saat menulisnya ditemukan item 2
  lebih parah: satu kegagalan auth sementara menghentikan auto-reconnect total (reconnect terjadwal ditolak guard
  `connecting` < 30 s, watchdog lalu set `disconnected` tanpa reconnect).
- Trio #16 diarsipkan ke `-16` (link di `tasks/*.md` diperbaiki); trio #19 dibuat. Belum ada kode.

## 2. File berubah

- `tasks/{HANDOFF,plan,todo}-16.md` (rename), `tasks/plan-review*.md` + `tasks/HANDOFF-15.md` (link).
- `tasks/{HANDOFF,plan,todo}.md` baru untuk #19.

## 3. Keputusan

- Tiga celah satu issue (#19), user. CI merah miaw-api tidak termasuk (repo lain).
- A1: satu branch, bertumpuk di atas #18 (user). T0 selesai.

## 4. Setengah jalan / masalah diketahui

- Nomor baris di plan.md diambil dari `feat/16-sqlite-message-store` @ `6325d65`.

## 5. Next task: T1 (item 2)

1. T1: baca `src/client/MiawClient.ts` `connect()` (`:473-606`), `scheduleReconnect()` (`:2150-2205`),
   `updateConnectionState`/`startConnectionWatchdog` (`:2209-2250`), dan test reconnect yang sudah ada
   (`tests/unit/reconnect-backoff.test.ts`, `tests/unit/disconnect-state.test.ts`). Tulis failing test dulu.

Acceptance T1: test baru merah sebelum fix, hijau setelahnya; suite unit core tetap hijau.

## 6. Perintah test

```bash
npm run build && NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit && npm run lint
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts
```

Serial, RAM < 90%.
