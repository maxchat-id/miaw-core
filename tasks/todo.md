# TODO — Issue #19 store sqlite + connect gaps

## Phase 0 — Setup
- [x] T0 A1 dikonfirmasi: satu branch `fix/19-store-connect-gaps` dari `feat/16-sqlite-message-store` (2026-12-07)

## Phase 1 — Implement (tdd, satu commit per item)
- [ ] T1 Item 2: failing test `connect()` gagal auth (autoReconnect true/false, maxReconnectAttempts) → fix state di `catch`; cek watchdog vs backoff
- [ ] T2 Item 1: failing test update gagal lalu pulih (poll, mention, rollback, batas) → antrean `pendingUpdates`
- [ ] T3 Item 3: failing test file migrasi korup (tanda gagal per signature, tidak diulang, file diganti tetap migrasi, I/O tetap diulang) → meta `migration_failed`
- [ ] CP1 Full suite core hijau + build + lint; miaw-api `vitest test/unit/routes` hijau

## Phase 2 — Review + ship
- [ ] T4 Review (pi-review / code-review) → remediasi
- [ ] T5 PR (link #19, #16, base sesuai A1) + Delivery Desk (task baru dari card #19, tanya user dulu)
