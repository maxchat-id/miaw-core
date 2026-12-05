# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Review: [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-05, ke-13) — T11 crash + migrasi 150 MB + soak 1 jam

Angka lengkap: plan.md "Hasil T11". Ringkas:
- Crash kill -9: 20 ronde `put` → 0 hilang, integrity ok; 5 ronde migrasi di-kill → resume, total tepat.
- Migrasi 154,8 MB / 115k pesan: batch 5000 → lag p99 178 ms (AC gagal) → **`MIGRATION_BATCH` = 1000**
  (keputusan user) → p99 38 ms, 4,6 s, heap +67 MB. D8 (maks 2 bersamaan) tetap.
- Instance lain saat migrasi: open 128 ms vs baseline 145 ms → tidak terblokir.
- Soak 60 menit: 797k put, RSS datar 224–225 MB dari menit 16 s/d 60, heap 23 MB, lag p99 18 ms.

Verifikasi: `npm run build`, `tests/unit` 31 suite / 605 hijau, `npm run lint` bersih (setelah ubah batch).
miaw-api tidak disentuh sesi ini.

## 2. File berubah (commit `6270f71`)

- `src/utils/sqlite-message-store.ts:62` `MIGRATION_BATCH` 5000 → 1000.
- `tests/unit/sqlite-message-store.test.ts:410-433` test resume: sisa 2000 → 500 (harus < 1 batch).
- `tests/performance/sqlite-message-store.t11.ts` (baru): script `crash` / `migrate [MB]` / `soak [menit]`.
- `tasks/{HANDOFF,plan,todo}.md`: hasil T11, 2 baris Decisions log, centang T11 (commit docs terpisah).
Sebelumnya: core T9 `5056f94`, T10 `0ecb47d`; miaw-api T10 `1a008f2`, T10b `a97767c` (belum di-push).

## 3. Keputusan

Ledger R1–R11 di plan-review*.md, Decisions log di plan.md. Jangan ulangi D1–D12. Baru sesi ini: lihat
Decisions log baris 2026-12-05 "T11:" (batch migrasi 1000 pilihan user karena p99 178 ms; D8 tetap).

## 4. Setengah jalan / masalah diketahui

- Tidak ada test gagal.
- Prune saat disk penuh: DELETE bisa gagal → hanya dilaporkan sekali per episode (`failing`), dicoba lagi jam berikutnya.
- Setelah `clearSession()` mode sqlite, store baru belum terbuka (`invalidateSessionData`): `put` = no-op
  (`"duplicate"`) sampai `connect`. Socket lama yang masih hidup tidak bisa menulis ke store baru (memory mode:
  perilaku lama, upsert socket lama bisa masuk store baru — di luar scope).
- miaw-api `InstanceState.messageRetentionDays` diisi sekali saat create; `replaceProxy` membangun client baru dari
  config yang sama → nilai tetap benar.
- Migrasi: batch dikomit sinkron di callback parser (tanpa yield antar-batch dalam satu chunk 1 MB); dengan
  batch 1000 lag p99 38 ms — cukup, tidak diubah lebih jauh.
- Warm cache saat `open()` (≤10k pesan) blok sinkron ±145 ms per instance; restore miaw-api dengan banyak
  instance = N × 145 ms jeda beruntun. Bukan regresi AC; angkat di T12.
- Migrasi file korup permanen dicoba ulang (dan gagal) di setiap `connect` — hanya warn.
- `connect()` yang gagal di langkah auth (error generik, `autoReconnect:false`) meninggalkan state
  `connecting` — perilaku lama (catch di `src/client/MiawClient.ts:~516`); test me-reset state manual
  (`tests/unit/message-store-client.test.ts:251`).
- `update()` yang gagal ditulis hanya ter-report, tidak diantre (`src/utils/sqlite-message-store.ts:314`); hilang saat restart.
- Warm cache (`src/utils/sqlite-message-store.ts:455`) tidak menyertakan poll lama di luar batas per chat
  (memory load menyimpannya); `get` tetap jatuh ke DB.
- Docs (`docs/USAGE.md`, `docs/CLI.md`, docs miaw-api) belum menyebut `messageStore`, paging (core + query API), `getStoredMessage` → T13.
- `npm test` ikut menjalankan `tests/integration` (butuh koneksi WA nyata). Untuk unit pakai
  `npx jest --runInBand tests/unit`.
- Body/AC issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id` → T13.
- Masalah lama tetap: Node PROD belum diverifikasi (sebelum T16); PR #15 belum dibuka; PR #14 masih open.
  Branch miaw-api lokal `fix/core-8-message-store-shutdown` (2 commit tidak ada di `fix/bound-message-store`) tidak disentuh.

## 5. Next task: T12 — unified review (pi-review) → remediasi → full suite

1. Siapkan bahan review: ringkas desain dari plan.md (D1–D12, Remediasi, Hasil T11) ke file scratchpad.
2. Review diff branch core (`main...feat/16-sqlite-message-store`) + miaw-api (`feat/16-sqlite-message-store`)
   lewat pi sebagai outside voice (aturan `~/.claude/CLAUDE.md` + `~/.claude/WORKFLOW.md`; Claude subagent
   hanya fallback bila `pi-review` exit non-zero). Klaim file:line diverifikasi sebelum ditindaklanjuti.
   Bawa juga temuan T11: warm cache sinkron ±145 ms per open (§4).
3. Disposisi tiap temuan bersama user; remediasi yang disetujui user → full suite core + api (§6).

Acceptance T12: temuan review didisposisi (diperbaiki / ditolak dengan alasan) dan dicatat di plan.md, full suite
hijau, todo T12 dicentang. Lalu T13 (AC + docs).

## 6. Perintah test

Pengukuran T11 (di luar suite):

```bash
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts crash 20
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts migrate 150
node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts soak 60   # 1 jam
```

Modul tersentuh T7–T10 (cepat):

```bash
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit/message-store-contract.test.ts \
  tests/unit/sqlite-message-store.test.ts tests/unit/message-store-client.test.ts

# miaw-api paging (T10b), dari ../miaw-api
npx vitest run test/unit/routes/chat-messages-paging.test.ts test/unit/routes/v2-chats.test.ts
```

Lengkap:

```bash
# miaw-core
npm run build
NODE_OPTIONS='--experimental-vm-modules' npx jest --runInBand tests/unit   # semua unit (npm test ikut integrasi)
npm run lint

# miaw-api (../miaw-api, branch feat/16-sqlite-message-store); core harus di-build dulu (file:../miaw-core → dist)
pnpm install && pnpm build && pnpm lint && pnpm test   # revert pnpm-lock.yaml bila install mengubahnya
```

Jangan jalankan suite integrasi di dev-mis.
