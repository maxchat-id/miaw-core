# TODO — Issue #19 store sqlite + connect gaps

## Phase 0 — Setup
- [x] T0 A1 dikonfirmasi: satu branch `fix/19-store-connect-gaps` dari `feat/16-sqlite-message-store` (2026-12-07)

## Phase 1 — Implement (tdd, satu commit per item)
- [x] T1 Item 2: failing test (a)–(e) plan.md → `scheduleReconnect(): boolean`, state di `catch` + `handleDisconnect` cap, timer null, watchdog lewati `reconnecting` bertimer — `tests/unit/connect-failure-state.test.ts` (5 merah → hijau), suite 32/614
- [x] T2 Item 1: failing test update gagal lalu pulih (poll, mention, rollback, batas) → antrean `pendingUpdates` — 9 test baru di `sqlite-message-store.test.ts` (7 merah → hijau, 2 guard), suite 32/623, commit `cac0b62`
- [x] T3 Item 3: failing test file migrasi korup (tanda gagal per signature, tidak diulang, file diganti tetap migrasi, I/O tetap diulang) → meta `migration_failed` — 7 test store + 1 test client, suite 32/629
- [x] CP1 Full suite core hijau + build + lint (32/629); miaw-api `vitest test/unit/routes` hijau (20 file / 212, dist core baru terpakai)

## Phase 2 — Review + ship
- [x] T4 Review (pi-review, unified) → 3 temuan (P1, P2×2) semua valid → diperbaiki di `a43bc87`, suite 32/632
- [x] T5 PR #20 dibuka 2026-12-07 (base `feat/16-sqlite-message-store`, stack #17 ← #18 ← #20; tidak ada CI) · QA lokal item 2 lulus (komentar PR #20) · issue R3 → #21 · Delivery Desk MC-642 (step 3 Build in_progress, link di issue #19 + PR #20)

- [x] QA dev-mis 2026-12-07: item 1, 2, 3 lulus — komentar issue #19 (7475534017 + 7475956873) · issue logging #22
- [x] 2026-12-08 #27 ditutup sebagai duplikat #19; pesan `(no QR issued)` → `589a4c0` (unit 32/632, build + lint hijau)

## Phase 3 — Setelah #18 merge
- [ ] T6 Retarget #20 bila perlu; merge; Delivery Desk step 4 (Merge) + step 5 bila ada smoke staging
- [ ] T7 Tutup #19 manual setelah sampai `main` (`Closes` tidak jalan di base non-default)
