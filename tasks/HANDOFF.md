# HANDOFF — Issue #24: pairing code diminta sebelum WebSocket terbuka

Issue: https://github.com/maxchat-id/miaw-core/issues/24
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-21.md](https://github.com/maxchat-id/miaw-core/blob/fix/21-reconnect-attempts-zero/tasks/HANDOFF-21.md) (branch `fix/21-reconnect-attempts-zero`)
Branch: `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`), tanpa upstream, belum di-push.

## 1. Status

Trio dibuat 2026-12-07. Plan **draft**, menunggu persetujuan A1–A4. Belum ada kode.

## 2. Temuan awal

- Penyebab: `connect()` `MiawClient.ts:491` meminta kode tepat setelah socket dibuat. Baileys mengisi `creds.me`
  sebelum `sendNode` gagal, lalu handshake login (bukan registrasi) → 401 → session dihapus.
- Pemicu yang benar: `qr` di `connection.update` (`:655`), yang sekarang dibuang ketika `usePairingCode`.
- `:581` membuang objek error (pino).
- miaw-api sudah meneruskan `pairing_code`; tidak perlu diubah.
- Belum ada pemakai pairing code di MaxChat (gateway, backend, frontend memakai QR).

## 3. Keputusan

- (belum ada)

## 4. Berikutnya

1. User setujui/ubah A1–A4 di plan.md.
2. T1 test-first.

## 5. Catatan

- #21: coding selesai, PR #23 + api#10 menunggu core#17 / api#8 merge. Lihat HANDOFF-21.
- QA pairing butuh nomor test (6289521850468 dipakai di QA #21; juga ter-pair ke instance tenant di dev-mis
  :3001, aman ditambah perangkat). QA dev-mis di worktree :3011, jangan sentuh :3001 (stack sqlite #16/#19).
- Akses dev-mis: `command ssh dev-mis` (alias `ssh` = kitten kitty, butuh TTY). Core `origin` di dev-mis =
  `biji-dev`; fetch branch maxchat-id lewat URL langsung.
