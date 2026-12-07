# HANDOFF — Issue #21: `maxReconnectAttempts: 0` menjadi `Infinity`

Issue: https://github.com/maxchat-id/miaw-core/issues/21 · PR: https://github.com/maxchat-id/miaw-core/pull/23 + https://github.com/maxchat-id/miaw-api/pull/10
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/HANDOFF-19.md) (branch `fix/19-store-connect-gaps`)
Branch: `fix/21-reconnect-attempts-zero` dari `origin/fix/bound-message-store`: core (`e577cd2`) + API (`d05621e`), keduanya tanpa upstream.

## 1. Status

Trio dibuat 2026-12-07. A1–A4 dikonfirmasi. T0 bersih. Branch core + API dibuat. T1–T4 selesai. T5: pi-review gagal (limit Codex, tanpa outside coverage); in-host reviewer 3 temuan → diperbaiki. PR core #23 + API #10 dibuka (stack di atas core#17 / api#8). QA dev-mis PASS (komentar #21 7481137762) + QA lanjutan dengan pairing nyata PASS (7481484003).

## 2. Temuan

- PROD (`prod-jump` → `ssh miaw`, user `max`, `/home/max/miaw/`): core `fix/bound-message-store` `e577cd2`,
  API `fix/bound-message-store` `d05621e`. Keduanya PR terbuka: core#17 (→ `feat/miaw-maxchat-integration`),
  api#8 (→ `main`). Host miaw belum tercatat di infra#4 §3.
- Bug di base PROD `MiawClient.ts:331`; `setRuntimeOptions()` `:8611` sudah menerima `0` → tidak konsisten.
- API create menerima `maxReconnectAttempts: 0` dan `reconnectDelay: 0`; `clientOptions` dipersist → instance
  tersimpan dengan `0` berubah perilaku setelah fix (T0).

## 3. Keputusan

- Base = branch PROD, bukan `main` / `feat/miaw-maxchat-integration`.
- Validasi `reconnectDelay` miaw-api (min 100) masuk #21.
- `maxReconnectAttempts`: bulat ≥ 0 dipakai (`0` = tidak reconnect), lainnya `Infinity`. Opsi waktu: > 0 dipakai,
  lainnya default.
- T0: registry PROD (40) + dev-mis (2) tidak menyimpan opsi reconnect → tidak ada instance yang berubah perilaku.

## 4. Berikutnya

1. Ulang `pi-review` bila limit Codex pulih (opsional).
2. Retarget #23 / api#10 setelah #17 / api#8 merge.

`0` juga melewatkan restart pasca-pairing (515), sama seperti `autoReconnect: false`; dicatat di CHANGELOG/MIGRATION.

## 5. Catatan

- #19 masih terbuka (T6–T7 di [todo-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/todo-19.md) menunggu #18 merge). Jangan campur kerja #21 ke
  `fix/19-store-connect-gaps`.
- QA dev-mis memakai salinan worktree di port :3011 karena dev-mis :3001 menjalankan stack sqlite #16/#19;
  checkout base PROD di sana akan menurunkan store.
- Temuan QA di luar #21: pairing code diminta ~35 ms setelah socket dibuat, sebelum WebSocket terbuka → gagal,
  `creds.me` terlanjur diisi → login 401 `loggedOut`. Repro 3/3 tanpa proxy → issue #24.
- Akses PROD read-only: `ssh prod-jump` lalu `ssh miaw` (git di prod-jump lama, tanpa `git -C`).
