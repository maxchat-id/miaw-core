# Plan — Issue #16: store pesan SQLite per instance

## Status (2026-12-04)

Phase 0 (Gate) **selesai**: ada konsumen, driver `node:sqlite`, retensi 90 hari bisa diatur.
Jawaban di komentar #16 (issuecomment-7403369678). Berikutnya T3. Belum ada kode.

## Goal

Ganti penyimpanan `messages.json` dengan SQLite per instance, sehingga pesan lama tetap tersedia
untuk quote, edit, hapus, reaction, poll, dan pengambilan history, sementara RAM tetap stabil
dan tidak ada lagi penulisan ulang seluruh file. Batas berpindah dari jumlah pesan ke umur pesan.

## Gate sebelum desain final

1. ~~Konsumen history > 500/chat~~ → **ada** (dikonfirmasi user, fitur tidak disebut).
2. ~~Versi Node~~ → dev-mis `v22.21.0` (exe proses miaw-api dicek), PROD diasumsikan Node 22
   (verifikasi ulang di T16). Driver **`node:sqlite`**, `engines.node` → `>=22.13`.
3. ~~Retensi default~~ → 90 hari, opsi `messageRetentionDays` + env `MESSAGE_RETENTION_DAYS`, `0` = tanpa batas.

## Desain

- **Abstraksi:** interface `MessageStore` (put, putMany, get(chat,id), listByChat(chat, before, limit),
  delete, update, prune(olderThan), close, destroy). Implementasi `MemoryMessageStore` = logika #15
  (`src/utils/message-store.ts`), `SqliteMessageStore` = baru. `MiawClient` hanya bicara ke interface.
- **Hot cache:** saat `sqlite`, batas memori #15 tetap aktif sebagai cache; miss → baca SQLite.
- **Skema:** `messages(id, chat_jid, sender, ts, type, from_me, payload BLOB, PRIMARY KEY(chat_jid,id))`,
  index `(chat_jid, ts)` dan `(id)`. `user_version` untuk migrasi skema.
- **Tulis:** prepared statement; history sync → satu transaksi per batch; live → INSERT langsung.
- **Retensi:** opsi `messageRetentionDays` (default 90, `0` = off; miaw-api: env `MESSAGE_RETENTION_DAYS`); **per instance**: miaw-api `clientOptions.messageRetentionDays` saat create, persist di
  `instances.json`, fallback env lalu 90 — pola sama dengan `syncFullHistory` di `InstanceManager.createClient`.
  Bisa diubah saat jalan: `PATCH /instances/:id` (schema `updateInstance`) → setter di `MiawClient`,
  berlaku di siklus prune berikutnya tanpa reconnect, ikut di-persist. Timer per instance (atau satu global), `DELETE WHERE ts < ?` bertahap per chunk,
  `auto_vacuum=INCREMENTAL` + `incremental_vacuum`.
- **Memori:** `cache_size` negatif (KB) dari env; `mmap_size=0`.
- **Lifecycle:** buka di `connect()`, tutup di dispose/disconnect, hapus file (+`-wal`,`-shm`) di
  logout/`clearSession`. miaw-api shutdown → close semua DB.
- **Migrasi:** file JSON/`.untrimmed` ada + DB kosong → impor streaming (pakai parser streaming #15)
  dalam batch, lalu rename `.migrated`. Gagal di tengah → transaksi rollback, file tidak di-rename,
  coba lagi di start berikutnya.

## Impact Analysis

- Semua pemanggil `messagesStore` (±28) — getChatMessages, Load Older (#6), edit/delete/react,
  quote lookup, poll vote decrypt, Baileys `getMessage` (retry receipt), LID resolution.
- Persistence #8/#11 dan throttle #15: dimatikan saat `sqlite`, tetap jalan saat `memory`.
- miaw-api quote fallback #15: tetap ada untuk pesan di luar retensi.
- Reconnect PR #14: DB tidak dibuka dua kali saat reconnect cepat.
- Multi-instance di satu proses: jumlah file handle + cache total = N × cache_size.

## Test strategy

- Unit `SqliteMessageStore` dengan DB di tmp dir: CRUD, urutan, paging, prune, destroy.
- Kontrak bersama: satu suite dijalankan ke kedua implementasi store.
- Migrasi: fixture JSON kecil + sintetis besar (heap puncak diukur).
- Crash safety: kill child process saat menulis → buka lagi tanpa error.
- Soak lokal: banjir pesan grup 1 jam, RSS stabil.
- Regresi: suite #15 tetap hijau dengan `MESSAGE_STORE=memory`.

## Deploy

dev-mis dengan `MESSAGE_STORE=sqlite` → QA AC #16 → PROD dengan flag off dulu, lalu on per
persetujuan lead. Rollback = flag `memory` (file `.migrated` masih ada untuk rollback data).

## Decisions log

| Tanggal | Keputusan | Alasan |
|---|---|---|
| 2026-12-04 | SQLite dikerjakan di issue baru (#16), bukan di #15 | #15 menghentikan crash PROD dan sudah selesai; "pindah ke DB" ada di Out scope #15 |
| 2026-12-04 | Batas berpindah ke retensi umur, bukan tanpa batas | Nomor ramai ±75–100 MB/hari → ±30 GB/tahun/nomor; disk penuh juga mematikan semua nomor |
| 2026-12-04 | Satu `messages.db` per instance, WAL | Isolasi tenant, hapus instance = hapus folder, korupsi terlokalisasi |
| 2026-12-04 | Store #15 jadi hot cache, SQLite sumber kebenaran | Mempertahankan kerja #15; API publik tidak berubah |
| 2026-12-04 | Flag `MESSAGE_STORE=memory\|sqlite`, default `memory` | Rollback cukup ganti env |
| 2026-12-04 | Payload blob proto, thumbnail tidak disimpan | Lebih kecil dari JSON; mengikuti #15 |
| 2026-12-04 | Gate T0: tutup #16 kalau tidak ada konsumen history > 500/chat | Backend MaxChat sudah simpan pesan di Mongo; bisa jadi duplikasi tanpa manfaat |
| 2026-12-04 | Branch kerja `feat/16-sqlite-message-store` dari `origin/fix/bound-message-store` | #16 dibangun di atas #15; trio di-commit di sana |
| 2026-12-04 | Gate lolos: ada konsumen history > 500/chat | Dikonfirmasi user; #16 lanjut |
| 2026-12-04 | Driver `node:sqlite`, `engines.node >=22.13` | dev-mis v22.21.0; PROD diasumsikan Node 22 (cek ulang saat deploy); tanpa native build, tanpa flag sejak 22.13 |
| 2026-12-04 | Retensi default 90 hari, bisa diatur (`messageRetentionDays` / `MESSAGE_RETENTION_DAYS`, `0` = off) | Permintaan user: retensi bisa di-set |
| 2026-12-04 | Retensi per instance + bisa diubah lewat `PATCH /instances/:id` tanpa reconnect | Permintaan user; tiap tenant bisa beda kebutuhan |
