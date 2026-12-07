# TODO — Issue #16 SQLite message store

## Phase 0 — Gate
- [x] T0 Pastikan konsumen history > 500/chat (tanya backend/tenant API). Tidak ada → tutup #16
- [x] T1 Cek versi Node di PROD + dev-mis → pilih `node:sqlite` atau `better-sqlite3`
- [x] T2 Putuskan retensi default; update issue #16 dengan jawaban T0–T2

## Phase 1 — Plan
- [x] T3 Root cause/desain final + Impact Analysis di plan-16.md (nama fungsi + baris konkret)
- [x] T4 Plan cross-check: `pi-review --plan tasks/plan-16.md` + eng review → approved ([plan-review.md](plan-review.md), tasks T1–T9 di sana)

## Phase 2 — Implement (tdd, branch dari `fix/bound-message-store`)
- [x] T5 Interface `MessageStore` + `MemoryMessageStore` — commit refactor murni (D5): 7 suite #15 + 9 file test field privat, `expect` tidak berubah; lalu commit terpisah `newest/oldest` (ts,seq) kedua mode (D4)
- [x] T6 `SqliteMessageStore` + suite kontrak bersama (WAL+NORMAL D6, `chat_counts` trigger D7, index `(ts)`); tulis gagal → cache + antrean ter-pin + kode error (D3/D9/D11) — `fc99e89`
- [x] T7 Wire `MiawClient` lewat interface + flag `MESSAGE_STORE`; paging `limit` 1..500/`before`/`nextCursor` + CLI `--limit` (D10); warm cache (O5); `getStoredMessage` salinan (O6) — `c18a1d1`
- [x] T8 Retensi + incremental vacuum — `2469f8b`
- [x] T9 Migrasi union `messages.json`→`.untrimmed` per batch 5000 + progress, reader async resumable, maks 2 bersamaan (D2/D8/O1/O3a); file asli **tidak** di-rename — `5056f94`
- [x] T10 Lifecycle: DB tetap buka saat disconnect (O2), close di dispose, hapus di logout/clearSession; miaw-api env + shutdown close + retensi create/PATCH/v2 + 4 schema respons (O7) + `getStoredMessage` di 3 route — `0ecb47d` + miaw-api `1a008f2`
- [x] T10b Paging miaw-api `limit`/`before`/`nextCursor` (Remediasi 1, D10) — miaw-api `a97767c`
- [x] CP1 — full suite hijau core + api (core 31/605, api 38/454, build+lint bersih, 2026-12-05)

## Phase 3 — Verifikasi + review
- [x] T11 Crash-safety (kill saat tulis) + soak 1 jam RSS stabil + migrasi file ±150 MB — batch migrasi 5000→1000 (lag p99 178→38 ms); hasil di plan-16.md "Hasil T11"
- [x] T12 Unified review (pi-review) → remediasi → full suite — F1/F2/F4/F5 diperbaiki, F3 ditolak; core 31/607, api 38/455 — `05aca57`, miaw-api `07ad0de`
- [x] T13 Update AC (dan TC bila perlu) agar sesuai PR final; sync ke issue + Delivery Desk Spec — issue #16 body baru, Delivery Desk MC-640 step 2, docs core + miaw-api (belum di-commit)

## Phase 4 — Ship
- [x] T14 PR core + api (link #16, #15, #8) — bertumpuk: core #17 (#15) ← #18 (#16), api #8 ← #9; MC-640 step 3
- [x] T15 dev-mis `MESSAGE_STORE=sqlite` + QA AC — semua AC tercatat (plan-16.md "Hasil T15"); N8 lulus (AC 8 direvisi); N1 24 jam lulus 2026-12-07 (restart 6, RSS 244 MB, 0 error)
- [ ] T16 PROD via `maxchat-prod-deploy`, flag off → on dengan persetujuan lead
