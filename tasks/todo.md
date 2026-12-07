# TODO — Issue #24 pairing code diminta sebelum WebSocket terbuka

## Phase 0 — Setup
- [x] Plan disetujui user (A1–A4 di [plan.md](plan.md)), 2026-12-07
- [x] Branch `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`, tanpa upstream), 2026-12-07

## Phase 1 — Implement (tdd)
- [x] T1 Failing test (a)–(g) + sesuaikan 4 test lama `pairing-code.test.ts`
- [x] T2 Fix: minta kode di `qr` pertama per percobaan, state `qr_required`, log `err`; suite + build + lint hijau
- [x] T3 CHANGELOG Fixed (+ USAGE bila perlu)

## Phase 2 — Review + QA + ship
- [x] T4 Review: pi-review gagal (limit Codex), self-review tanpa outside coverage, 2026-12-07
- [x] T5 QA dev-mis :3011 PASS (kode → 515 → connected, A4 terbukti); perangkat QA logout, 2026-12-07
- [x] T6 PR #25 ke `fix/bound-message-store`, komentar QA di #24, catatan umur kode di USAGE, 2026-12-07
