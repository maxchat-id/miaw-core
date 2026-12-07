# TODO — Issue #21 `maxReconnectAttempts: 0` menjadi `Infinity`

## Phase 0 — Setup
- [x] A1 base = PROD (`fix/bound-message-store`: core `e577cd2`, API `d05621e`) · A4 API masuk scope (2026-12-07)
- [x] A2–A3 disetujui user (2026-12-07)
- [x] Branch `fix/21-reconnect-attempts-zero` dari `origin/fix/bound-message-store`: core `e577cd2` + API `d05621e`, tanpa upstream
- [x] T0 PROD (40 instance) + dev-mis (2): tidak ada yang menyimpan `maxReconnectAttempts`/`reconnectDelay`/`autoReconnect`

## Phase 1 — Implement (tdd)
- [ ] T1 Core failing test: `0` → tidak reconnect + `disconnected`; nilai invalid → `Infinity`; opsi waktu invalid → default
- [ ] T2 Core fix konstruktor; full suite + build + lint hijau
- [ ] T3 API failing test + schema create `reconnectDelay` 100–600000; unit + build hijau
- [ ] T4 Docs: CHANGELOG (Changed, breaking) + MIGRATION + USAGE; API docs bila perlu

## Phase 2 — Review + ship
- [ ] T5 pi-review → PR core + PR API (base `fix/bound-message-store`) → QA dev-mis
