# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04, ke-5) — T4 selesai

- **D12** dijawab: Skip (isi celah history otomatis setelah mati listrik tidak dicatat/dibangun). Dicatat di R11 + Decisions log.
- **Eng review selesai**: Approval readiness PASS (R1–R11 = D1–D12 approved), reality rows 7/7
  (`PLAN_REALITY verdict=complete`, 1 unverified: Node PROD), Required outputs + `## GSTACK REVIEW REPORT`
  ditulis. Log: `gstack-review-log` plan-eng-review `issues_open` (31 temuan terpetakan, 0 unresolved,
  0 critical gap), decision log, telemetry `gstack-skill-end` success.
- **Implementation Tasks T1–T9** di plan-review.md (juga `gstack-tasks add --phase eng-review`, 9 task).
- Test plan artifact diperbarui (D8–D10, R3 tidak lagi pending):
  `~/.gstack/projects/maxchat-id-miaw-core/xan-feat-16-sqlite-message-store-eng-review-test-plan-20261204-151117.md`.
- Navigasi: user pilih **implementasi di sesi baru**. Model implementasi rekomendasi gstack: claude-opus-5-5.

## 2. File berubah

- `tasks/plan-review.md` — dipecah (batas 500 baris): header, scope, outside voice pass 2, R8–R11, readiness,
  reality rows, Required outputs, report (422 baris). `tasks/plan-review-1.md` — **baru**: Scope Challenge findings, Section 1–4, R1–R7.
- `tasks/plan.md` — Status (T4 selesai), Decisions log + D12.
- `tasks/todo.md` — T4 dicentang; T5/T6/T7/T9/T10 diperbarui sesuai keputusan (T9: file asli tidak di-rename).
- `package.json` — `jest --runInBand` (test wajib serial) di-commit `4d26620`.
- Trio + plan-review*.md di-commit di akhir sesi (`docs(tasks): finish #16 eng review`).

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12.

## 4. Setengah jalan / masalah diketahui

- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` —
  ditimpa keputusan; sinkronkan di T13 (review task T9).
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); checkout miaw-api `fix/core-8-message-store-shutdown`;
  PR #15 belum dibuka; PR #14 masih open.

## 5. Next task: T5 — commit refactor murni `MessageStore` + `MemoryMessageStore` (D5)

Langkah pertama:
1. Catat baseline hijau 7 suite #15: `npx jest tests/unit/{message-store,message-store-limits,message-store-persistence,load-older,history-sync,clear-session,chat-management}.test.ts`
   (dengan `NODE_OPTIONS='--experimental-vm-modules'`, `--runInBand`).
2. Buat interface `MessageStore` (tabel di plan.md "Interface `MessageStore`") + `MemoryMessageStore` di `src/utils/`,
   pindahkan logika #15 dari `src/client/MiawClient.ts:4103-4250` (storeMessage/trim/hold/`replaceMessageBucket`,
   `messageIdIndex`, `storedMessageCount`); `MiawClient` pakai field `messageStore`.
3. Ubah 9 file test yang menyentuh field privat (plan.md Remediasi 13) ke store/accessor tanpa mengubah `expect`.

Acceptance: 7 suite + full `npm test` hijau, `npm run build` + `npm run lint` bersih → commit. Lalu commit terpisah D4 `newest/oldest` (ts,seq).

## 6. Perintah test

```bash
# miaw-core
npm run build
npm test                                        # semua unit
npx jest tests/unit/message-store-limits.test.ts tests/unit/message-store-persistence.test.ts  # (pakai NODE_OPTIONS='--experimental-vm-modules')
npm run lint

# miaw-api (../miaw-api, branch fix/bound-message-store)
pnpm install && pnpm build && pnpm test
```

Jangan jalankan suite integrasi di dev-mis.
