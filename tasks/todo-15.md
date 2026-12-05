# TODO — Issue #15 bound message store

## Phase 0 — Setup
- [ ] T0 Konfirmasi asumsi di HANDOFF dengan user (peran = review+ship fix iqbal; base branch PR)
- [ ] T1 Checkout `fix/bound-message-store` di core + api; core build, `npm test`; api build + test → hijau

## Phase 1 — Verifikasi
- [ ] T2 Uji pangkas streaming: `messages.json` sintetis ±150 MB → ukur heap puncak, cek `.untrimmed`
- [ ] T3 Uji throttle: banjir pesan → hitung tulis disk; flush saat dispose/shutdown
- [ ] T4 Uji quote fallback api v1 + v2 dengan quotedId tak dikenal
- [ ] T5 Cek merge semantik dengan PR #14 (reconnect path)
- [ ] CP1 — semua titik verifikasi di plan-15.md lulus

## Phase 2 — Review
- [ ] T6 Unified review (pi-review, cross-model) atas diff core+api + Impact Analysis di plan-15.md
- [ ] T7 Remediasi temuan terverifikasi (koordinasi dengan iqbal, branch miliknya)
- [ ] CP2 — full suite hijau setelah remediasi

## Phase 3 — Ship
- [ ] T8 PR core → `feat/miaw-maxchat-integration`, PR api → `main` (link #15, #8)
- [ ] T9 Deploy dev-mis + QA TC #1–#10
- [ ] T10 Update AC (dan TC bila perlu) agar sesuai PR final; sync ke issue + Delivery Desk Spec
- [ ] T11 PROD deploy via `maxchat-prod-deploy` (butuh persetujuan lead)

## Follow-ups (issue terpisah, dari scope Out)
- [ ] Instance tanpa webhook: jangan forward/retry; opsi skip simpan pesan grup
- [ ] instanceId di log dekripsi + status code WA di log disconnect
- [ ] Alert nomor offline lama
- [ ] PM2 `kill_timeout` + cleanup file history besar PROD (persetujuan lead)
