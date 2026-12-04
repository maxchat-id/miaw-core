# TODO — Issue #16 SQLite message store

## Phase 0 — Gate
- [x] T0 Pastikan konsumen history > 500/chat (tanya backend/tenant API). Tidak ada → tutup #16
- [x] T1 Cek versi Node di PROD + dev-mis → pilih `node:sqlite` atau `better-sqlite3`
- [x] T2 Putuskan retensi default; update issue #16 dengan jawaban T0–T2

## Phase 1 — Plan
- [ ] T3 Root cause/desain final + Impact Analysis di plan.md (nama fungsi + baris konkret)
- [ ] T4 Plan cross-check: `pi-review --plan tasks/plan.md` + eng review → tunggu approval user

## Phase 2 — Implement (tdd, branch dari `fix/bound-message-store`)
- [ ] T5 Interface `MessageStore` + `MemoryMessageStore` (refactor #15, suite #15 tetap hijau)
- [ ] T6 `SqliteMessageStore` + suite kontrak bersama
- [ ] T7 Wire `MiawClient` lewat interface + flag `MESSAGE_STORE`
- [ ] T8 Retensi + incremental vacuum
- [ ] T9 Migrasi streaming JSON → DB, rename `.migrated`
- [ ] T10 Lifecycle: close di dispose, hapus di logout/clearSession; miaw-api env + shutdown close
- [ ] CP1 — full suite hijau core + api

## Phase 3 — Verifikasi + review
- [ ] T11 Crash-safety (kill saat tulis) + soak 1 jam RSS stabil + migrasi file ±150 MB
- [ ] T12 Unified review (pi-review) → remediasi → full suite
- [ ] T13 Update AC (dan TC bila perlu) agar sesuai PR final; sync ke issue + Delivery Desk Spec

## Phase 4 — Ship
- [ ] T14 PR core + api (link #16, #15, #8)
- [ ] T15 dev-mis `MESSAGE_STORE=sqlite` + QA AC
- [ ] T16 PROD via `maxchat-prod-deploy`, flag off → on dengan persetujuan lead
