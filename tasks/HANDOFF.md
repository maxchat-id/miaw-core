# HANDOFF — Issue #24: pairing code diminta sebelum WebSocket terbuka

Issue: https://github.com/maxchat-id/miaw-core/issues/24
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-21.md](https://github.com/maxchat-id/miaw-core/blob/fix/21-reconnect-attempts-zero/tasks/HANDOFF-21.md) (branch `fix/21-reconnect-attempts-zero`)
Branch: `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`), tanpa upstream, belum di-push.

## 1. Status

2026-12-07: plan disetujui (A1–A4). T1–T3 selesai, **belum di-commit** (working tree: `src/client/MiawClient.ts`,
`tests/unit/pairing-code.test.ts`, `CHANGELOG.md`, `docs/USAGE.md`, `tasks/*`).

- T1: 6 test baru (a)–(f) di `pairing-code.test.ts` mendorong `connect()` penuh (mock `default` makeWASocket,
  socket `ev` EventEmitter + `end`). Merah sebelum fix: (a), (d), (f). (b), (c), (e) sudah hijau sebagai guard.
- T2: `maybeRequestPairingCode()` dipanggil dari handler `qr`, sekali per percobaan (`pairingCodeRequested`,
  reset di `connect()`). `qr` selalu set `qr_required`, `qr` tetap tidak dipancarkan di mode pairing code.
  Log `{ err }`. Unit 519/519, build, lint hijau.
- Test (g): `qr` dari socket lama (mis. poll dashboard memanggil `connect()` saat menunggu kode) dulu memicu
  permintaan di socket baru sebelum WS-nya terbuka, artinya bug #24 terulang. Sekarang handler pairing hanya
  bereaksi bila socket pemancar = `this.socket`. Mode QR tidak berubah.
- T3: CHANGELOG [Unreleased] Fixed + paragraf waktu permintaan di `docs/USAGE.md` §Pairing Code.

## 2. Temuan awal

- Penyebab: `connect()` `MiawClient.ts:491` meminta kode tepat setelah socket dibuat. Baileys mengisi `creds.me`
  sebelum `sendNode` gagal, lalu handshake login (bukan registrasi) → 401 → session dihapus.
- Pemicu yang benar: `qr` di `connection.update` (`:655`), yang sekarang dibuang ketika `usePairingCode`.
- `:581` membuang objek error (pino).
- miaw-api sudah meneruskan `pairing_code`; tidak perlu diubah.
- Belum ada pemakai pairing code di MaxChat (gateway, backend, frontend memakai QR).

## 3. Keputusan

- A1–A4 disetujui tanpa perubahan. Detail implementasi di plan.md §Decisions log.

## 4. Berikutnya

1. Commit T1–T3 (tunggu perintah user).
2. T4 review diff (pi-review, atau laporkan tanpa outside coverage).
3. T5 QA dev-mis :3011: buktikan A4 (tidak ada `qr`/permintaan ulang sesudah 515).

## 5. Catatan

- Pre-existing (bukan scope): `connect()` saat `qr_required` membuat socket baru tanpa menutup socket lama
  (listener lama tetap hidup). Untuk pairing code sudah ditutup lewat test (g). Mode QR tidak diubah.
- `HANDOFF.md` di root repo adalah sisa issue #8, bukan trio aktif.

- #21: coding selesai, PR #23 + api#10 menunggu core#17 / api#8 merge. Lihat HANDOFF-21.
- QA pairing butuh nomor test (6289521850468 dipakai di QA #21; juga ter-pair ke instance tenant di dev-mis
  :3001, aman ditambah perangkat). QA dev-mis di worktree :3011, jangan sentuh :3001 (stack sqlite #16/#19).
- Akses dev-mis: `command ssh dev-mis` (alias `ssh` = kitten kitty, butuh TTY). Core `origin` di dev-mis =
  `biji-dev`; fetch branch maxchat-id lewat URL langsung.
