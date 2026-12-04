# HANDOFF — Issue #16: store pesan miaw pakai SQLite per instance

Issue: https://github.com/maxchat-id/miaw-core/issues/16 (label enhancement, assignee mishbah)
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-15.md](HANDOFF-15.md)
Branch: `feat/16-sqlite-message-store` (dari `origin/fix/bound-message-store` @ `ac17241`)

## 1. Yang baru selesai (sesi 2026-12-04)

- Baca #15 (crash memori PROD miaw-api). User konfirmasi #15 sudah dikerjakan (iqbal,
  `fix/bound-message-store`: core `ac17241`, api `d05621e`).
- Diskusi: user ingin SQLite agar history tidak dibatasi jumlah tanpa memakan RAM. Disetujui
  dengan koreksi: tetap ada retensi umur, dan dikerjakan di issue terpisah.
- Issue **#16** dibuat di GitHub (body ada di issue; format ikut #15, berisi AC non-teknis + teknis).
- Trio #15 diarsipkan ke `*-15.md`; trio baru #16 dibuat.
- Status plan.md: **Phase 0 (Gate) belum mulai. Belum ada kode.**

## 2. File berubah

- `tasks/HANDOFF-15.md` — trio #15 diarsipkan; banner "diarsipkan" + link ke #16.
- `tasks/plan-15.md` — rename dari `plan.md` (#15), isi tidak berubah.
- `tasks/todo-15.md` — rename dari `todo.md` (#15), link `plan-15.md` disesuaikan.
- `tasks/HANDOFF.md` — handoff #16 (file ini).
- `tasks/plan.md` — desain #16, gate, Impact Analysis, test strategy, decisions log.
- `tasks/todo.md` — T0–T16 untuk #16.
- `package.json` — **bukan dari sesi ini**, belum di-commit (`jest --runInBand` di test scripts).
  Sengaja tidak ikut commit; terbawa sebagai perubahan working tree saat pindah branch.

## 3. Keputusan

Lihat tabel **Decisions log** di [plan.md](plan.md). Ringkas: issue terpisah; retensi umur
(usulan 90 hari) bukan tanpa batas; `messages.db` per instance WAL; store #15 jadi hot cache;
flag `MESSAGE_STORE=memory|sqlite` default `memory`; payload blob proto; gate T0 bisa menutup #16.

## 4. Setengah jalan / masalah diketahui

- Belum ada kode, belum ada test gagal.
- Pertanyaan terbuka di #16 belum dijawab: konsumen history > 500/chat, versi Node PROD/dev-mis,
  retensi default.
- `engines.node` di `package.json:75` = `>=18.0.0`; `node:sqlite` butuh ≥22.5.
- Template spec delivery-desk (`references/spec-templates.md`) tidak ditemukan di mesin ini.
- PR untuk #15 (core + api) belum dibuka oleh iqbal; #16 bergantung pada branch itu. Kalau #15
  di-rebase/diubah sebelum merge, rebase `feat/16-sqlite-message-store` juga.
- PR #14 (`fix/13-post-pairing-reconnect`) masih open; merge teks bersih dengan #15, cek lagi
  saat wiring lifecycle DB di reconnect path.

## 5. Next task: T0–T2 (Gate)

1. Tanya user/tim backend: adakah fitur atau tenant API yang membaca pesan miaw > 500/chat
   (Load Older, quote pesan lama)? Kalau tidak ada → usulkan tutup #16, berhenti.
2. Cek Node di server: `ssh <dev-mis> node -v` dan host PROD (lihat memori `dev-mis-server`,
   skill `maxchat-prod-deploy` untuk akses read-only). ≥22.5 → `node:sqlite`, selain itu
   `better-sqlite3`.
3. Tulis jawaban + retensi default sebagai komentar di #16 dan centang checklist pertanyaan,
   lalu lanjut T3 (desain final dengan baris konkret di `src/client/MiawClient.ts`, ±28 titik
   `messagesStore`; baseline: `git grep -n messagesStore src/client/MiawClient.ts`).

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
