# TODO — Issue #24 pairing code diminta sebelum WebSocket terbuka

## Phase 0 — Setup
- [ ] Plan disetujui user (A1–A4 di [plan.md](plan.md))
- [x] Branch `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`, tanpa upstream), 2026-12-07

## Phase 1 — Implement (tdd)
- [ ] T1 Failing test (a)–(f) + sesuaikan 4 test lama `pairing-code.test.ts`
- [ ] T2 Fix: minta kode di `qr` pertama per percobaan, state `qr_required`, log `err`; suite + build + lint hijau
- [ ] T3 CHANGELOG Fixed (+ USAGE bila perlu)

## Phase 2 — Review + QA + ship
- [ ] T4 Review (pi-review atau laporkan tanpa outside coverage)
- [ ] T5 QA dev-mis :3011 dengan pairing code sungguhan; logout perangkat QA
- [ ] T6 PR ke `fix/bound-message-store`
