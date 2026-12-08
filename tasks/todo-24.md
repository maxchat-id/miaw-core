# TODO — Issue #24 pairing code diminta sebelum WebSocket terbuka

## Phase 0 — Setup
- [x] Plan disetujui user (A1–A4 di [plan-24.md](plan-24.md)), 2026-12-07
- [x] Branch `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`, tanpa upstream), 2026-12-07

## Phase 1 — Implement (tdd)
- [x] T1 Failing test (a)–(g) + sesuaikan 4 test lama `pairing-code.test.ts`
- [x] T2 Fix: minta kode di `qr` pertama per percobaan, state `qr_required`, log `err`; suite + build + lint hijau
- [x] T3 CHANGELOG Fixed (+ USAGE bila perlu)

## Phase 2 — Review + QA + ship
- [x] T4 Review: pi-review gagal (limit Codex), self-review tanpa outside coverage, 2026-12-07
- [x] T5 QA dev-mis :3011 PASS (kode → 515 → connected, A4 terbukti); perangkat QA logout, 2026-12-07
- [x] T6 PR #25 ke `fix/bound-message-store`, komentar QA di #24, catatan umur kode di USAGE, 2026-12-07

## Phase 3 — Kode kedaluwarsa (T7, opsi 2)
- [x] Core test (h)–(m) merah (h) → fix `10b4a3a`; unit 525/525, build, lint hijau
- [x] Docs USAGE + CHANGELOG (ganti klaim "2.5 minutes")
- [x] miaw-api `fix/24-pairing-code-expiry` `9d9cbd3`: kosongkan `lastPairingCode` saat `disconnected`; 422/422
- [x] QA dev-mis PASS: kode kedaluwarsa 21:06:08 → `disconnected` (timedOut), tanpa reconnect/`loggedOut`, GET 404, session kosong; kode kedua (dimasukkan ~40 s) → 515 → `connected`; perangkat logout
- [x] Push core, PR api#11, update PR #25, komentar #24 (7484607250)
