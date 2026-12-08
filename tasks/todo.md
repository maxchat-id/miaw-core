# TODO — Issue #21 `maxReconnectAttempts: 0` menjadi `Infinity`

## Phase 0 — Setup
- [x] A1 base = PROD (`fix/bound-message-store`: core `e577cd2`, API `d05621e`) · A4 API masuk scope (2026-12-07)
- [x] A2–A3 disetujui user (2026-12-07)
- [x] Branch `fix/21-reconnect-attempts-zero` dari `origin/fix/bound-message-store`: core `e577cd2` + API `d05621e`, tanpa upstream
- [x] T0 PROD (40 instance) + dev-mis (2): tidak ada yang menyimpan `maxReconnectAttempts`/`reconnectDelay`/`autoReconnect`

## Phase 1 — Implement (tdd)
- [x] T1 Core failing test: `0` → tidak reconnect + `disconnected`; nilai invalid → `Infinity`; opsi waktu invalid → default — `tests/unit/reconnect-options.test.ts` (9 merah dari 34)
- [x] T2 Core fix: `messageLimit()` untuk attempts, `positiveMs()` untuk opsi waktu, `willReconnectAfter()` tolak `0` dan jadi gerbang `scheduleReconnect` di close; unit 29/546, build + lint hijau
- [x] T3 API: 3 test merah → schema create `reconnectDelay` 100–600000; unit 36/425, build + lint hijau
- [x] T4 Docs: core CHANGELOG + MIGRATION + USAGE; API CHANGELOG (prettier docs sudah kotor di base)
- [x] Commit core `d8a8976` + API `238c5be`

## Phase 2 — Review + ship
- [x] T5 review: pi-review gagal (limit Codex) → tanpa outside coverage; in-host reviewer 3 temuan (P2×2, P3) valid → diperbaiki (`2aa1970`, `242a32c`) · PR core #23 + API maxchat-id/miaw-api#10 (base `fix/bound-message-store`, 2026-12-07)
- [x] QA dev-mis PASS 2026-12-07 (salinan terisolasi :3011, :3001 tidak disentuh) — komentar issue #21 7481137762
- [x] QA lanjutan PASS (515 + `0`, `connect()` gagal + `0`, sesi terdaftar tanpa batas) dengan pairing QR nyata — komentar 7481484003
- [x] Issue terpisah pairing code → #24 (repro 3/3 tanpa proxy, 2026-12-07)
- [x] Delivery Desk MC-643 (step 3 Build), link di issue #21 + PR #23 + api#10
- [ ] Retarget #23 / api#10 setelah #17 / api#8 merge
- [ ] (opsional) ulang pi-review bila limit Codex pulih
- [ ] Setelah merge: MC-643 step 4; tutup #21 manual setelah sampai `main`

## Phase 3 — Issue #27 (batas reconnect, masuk PR #23)
- [x] Issue #27 dibuat, lalu dikoreksi (watchdog 30 s, bukan macet selamanya), komentar 7505560901 (2026-12-08)
- [x] Plan addendum di plan.md + cek silang in-host (pi gagal), 2026-12-08
- [x] Putuskan (2026-12-08): #27 rilis bersama #16 → tutup sebagai duplikat #19, tanpa backport ke `fix/21`
- [x] Pesan `(no QR issued)` diperbaiki di `fix/19` (PR #20): `589a4c0`, test merah→hijau, unit 32/632, build + lint hijau, di-push
- [x] #27 ditutup, komentar 7506283444
