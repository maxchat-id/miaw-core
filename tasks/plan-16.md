# Plan — Issue #16: store pesan SQLite per instance

## Status (2026-12-04)

Phase 0 (Gate) **selesai**. T3 (desain final) **selesai**. T4 **selesai**: pi-review 2 pass + eng review
(D1–D12 approved, ledger [plan-review.md](plan-review.md) + [plan-review-1.md](plan-review-1.md)). "Remediasi T4"
menimpa T3 bila bertentangan. T5 **selesai** (`e9a81b4` refactor murni, `34d2cda` D4). T6 **selesai** (`fc99e89`). T7 **selesai** (`c18a1d1`). T8 **selesai** (`2469f8b`). T9 **selesai** (`5056f94`). T10 **selesai** (`0ecb47d`; miaw-api `1a008f2` di branch `feat/16-sqlite-message-store`); T10b paging miaw-api **selesai** (`a97767c`); CP1 hijau. T11 **selesai** (`6270f71`; hasil di "Hasil T11"; `MIGRATION_BATCH` 5000→1000). T12 **selesai** (`05aca57`, miaw-api `07ad0de`; disposisi di "Hasil T12"). T13 **selesai** (2026-12-06: AC issue #16, docs, Delivery Desk MC-640). T14 **selesai** (2026-12-06: PR core #18 + api #9 bertumpuk di atas PR #15 core #17 + api #8; MC-640 step 3). T15 **selesai** (2026-12-07: dev-mis mode sqlite, semua AC tercatat di "Hasil T15"; N8 lulus dengan AC 8 direvisi; N1 24 jam lulus). `~/miaw/qa16*` dihapus; dev-mis tetap di branch #16. Sisa penutupan: komentar issue/PR, Delivery Desk Smoke (belum diputuskan user).

## Goal

Ganti penyimpanan `messages.json` dengan SQLite per instance, sehingga pesan lama tetap tersedia
untuk quote, edit, hapus, reaction, poll, dan pengambilan history, sementara RAM tetap stabil
dan tidak ada lagi penulisan ulang seluruh file. Batas berpindah dari jumlah pesan ke umur pesan.

## Gate sebelum desain final

1. ~~Konsumen history > 500/chat~~ → **ada** (dikonfirmasi user, fitur tidak disebut).
2. ~~Versi Node~~ → dev-mis `v22.21.0` (exe proses miaw-api dicek), PROD diasumsikan Node 22
   (verifikasi ulang di T16). Driver **`node:sqlite`**, dimuat lazy; `>=22.13` hanya untuk mode sqlite (lihat T3).
3. ~~Retensi default~~ → 90 hari, opsi `messageRetentionDays` + env `MESSAGE_RETENTION_DAYS`, `0` = tanpa batas.

## Desain

- **Abstraksi:** interface `MessageStore` (put, putMany, get(chat,id), listByChat(chat, before, limit),
  delete, update, prune(olderThan), close, destroy). Implementasi `MemoryMessageStore` = logika #15
  (`src/utils/message-store.ts`), `SqliteMessageStore` = baru. `MiawClient` hanya bicara ke interface.
- **Hot cache:** saat `sqlite`, batas memori #15 tetap aktif sebagai cache; miss → baca SQLite.
- **Skema:** `messages(seq INTEGER PRIMARY KEY, chat_jid, id, from_me, ts, placeholder, payload TEXT)`;
  payload = JSON compact #15 (tanpa thumbnail). `UNIQUE(chat_jid,id) WHERE id <> ''` (parsial: id kosong
  tetap di-append seperti sekarang). Index `(chat_jid, ts, seq)`, `(id)`, `(ts)` (prune global; eng S4#3). Tabel `meta` (penanda
  migrasi). `user_version` untuk migrasi skema.
- **Tulis:** prepared statement; history sync → satu transaksi per batch; live → INSERT langsung.
- **Retensi:** opsi `messageRetentionDays` (default 90, `0` = off; miaw-api: env `MESSAGE_RETENTION_DAYS`); **per instance**: miaw-api `clientOptions.messageRetentionDays` saat create, persist di
  `instances.json`, fallback env lalu 90 — pola sama dengan `syncFullHistory` di `InstanceManager.createClient`.
  Bisa diubah saat jalan: `PATCH /instances/:id` (schema `updateInstance`) → setter di `MiawClient`,
  berlaku di siklus prune berikutnya tanpa reconnect, ikut di-persist. Timer per instance (atau satu global), `DELETE WHERE ts < ?` bertahap per chunk,
  `auto_vacuum=INCREMENTAL` + `incremental_vacuum`.
- **Memori:** `cache_size` negatif (KB) dari env; `mmap_size=0`.
- **Durabilitas (eng D6):** `journal_mode=WAL`, `synchronous=NORMAL` — tahan crash proses; mati listrik
  bisa kehilangan commit sejak checkpoint terakhir. Pemulihan: pesan itu sudah ter-emit ke webhook
  (Mongo backend) dan bisa diambil ulang dari HP via Load Older (dedup).
- **Lifecycle:** buka di `connect()` (idempoten), **tetap terbuka saat `disconnect()`** (O2), tutup di `dispose()`, hapus file (+`-wal`,`-shm`) di
  logout/`clearSession`. miaw-api shutdown → close semua DB. `deleteInstance` tetap seperti sekarang
  (hanya `dispose`, sesi + DB tetap di disk).
- **Migrasi:** lihat Remediasi T4 butir 7 (union `messages.json` + `.untrimmed`, file asli **tidak**
  di-rename).

## Desain final (T3, baseline `1760e07`)

### Temuan yang mengubah desain

1. **`node:sqlite` sinkron** (`DatabaseSync`). Tidak ada titik yang harus berubah sync → async.
   Query per pesan (µs, indexed) di event loop aman; query besar selalu pakai `LIMIT`.
2. **Baileys `getMessage` tidak dipasang** di `makeWASocket` (`MiawClient.ts:438`). Tidak ada hook
   Baileys yang membaca store. Edit/delete/react/quote **tidak** membaca store di core.
3. **Lookup quote/edit/delete/react ada di miaw-api**, lewat `getChatMessages(chat).find(id)`, dan
   tanpa `chatJid` memindai semua chat (`getMessageCounts().keys()` → `getChatMessages` tiap chat):
   `src/routes/messaging.ts:33` (`findMessageById`), `src/routes/v2/messaging-mutations.ts:72`
   (`requireMessage`). Dengan SQLite 90 hari ini memuat seluruh chat ke RAM per request →
   **wajib** metode baru `MiawClient.getStoredMessage(id, chatJid?)` dan miaw-api pindah ke situ.
4. **Dedup harus ke DB, bukan cache.** Pesan yang sudah keluar dari cache lalu dikirim ulang
   (reconnect backlog) akan dianggap baru dan memicu `message` dua kali. `put` di SQLite =
   `INSERT … ON CONFLICT(chat_jid,id) DO UPDATE … WHERE placeholder=1`, hasil dari `changes()`.
5. **`getChatMessages` tanpa batas.** Dipanggil dari `basic-gets.ts:296`, `v2/chats.ts:130`.
   Dengan SQLite chat ramai 90 hari = ratusan ribu baris. → tambah opsi `{ limit, before }`.
6. `@types/node` masih `^20` (20.19.43): tidak punya tipe `node:sqlite` → naik ke `^22`.
   Runtime `node:sqlite` di Jest (`--experimental-vm-modules`) sudah dicek jalan (probe, dihapus).

### Interface `MessageStore` (sinkron)

| Metode | Arti |
|---|---|
| `put(msg) → "inserted"\|"upgraded"\|"duplicate"` | dedup by `(chat,id)`, placeholder boleh di-upgrade |
| `transaction(fn)` | batch history sync; memory = langsung jalankan `fn` |
| `get(chat, id)` / `findMessages({id, fromMe?})` | satu pesan / semua baris ber-id itu (index `(id)`) |
| `update(chat, id, fn)` | ganti pesan (mention phone, poll vote); bukan mutasi |
| `list(chat, {limit?, before?}) → {messages, nextCursor?}` | non-placeholder, urut `(ts,seq)` naik; tanpa opsi = isi cache |
| `hold(chat)` | tahan chat dari trim cache (Load Older, invarian #15) |
| `oldest(chat)` / `newest(chat)` | anchor Load Older / `getLastMessages` |
| `counts()` | `Map<chat, n>` non-placeholder |
| `stats()` | debug `chats`/`messages` |
| `prune(olderThanSec)` | DB + cache; memory: no-op (batas jumlah #15 sudah) |
| `close()` / `destroy()` | lifecycle; sesudahnya semua metode no-op |

`MemoryMessageStore` = `messagesStore` + `messageIdIndex` + `storedMessageCount` + trim/hold #15
dipindah apa adanya; checkpoint JSON #8/#11/#15 tetap di `MiawClient` dan hanya aktif saat `memory`.
`SqliteMessageStore` = DB + **hot cache** (`MemoryMessageStore` dengan batas #15, tanpa persist):
tulis ke DB dulu lalu cache; baca cache dulu, miss → DB. Cache boleh membuang apa pun.

### Titik → metode (`src/client/MiawClient.ts`)

| Baris | Fungsi | Kini | Jadi |
|---|---|---|---|
| 267 | field | `messagesStore: Map` | `messageStore: MessageStore` |
| 415 | `connect` | `loadMessagesFromFile()` | memory: sama; sqlite: `open()` + migrasi |
| 669, 672 | `connection.update` debug | `.size` | `stats()` |
| 783–810 | `messaging-history.set` | loop `addMessageToStore` + `saveMessagesToFile` | dibungkus `transaction()` |
| 961 | `messages.upsert` | `storeMessage(normalized)` | `put()` (dedup DB, temuan 4) |
| 1817 | `addMessageToStore` | `storeMessage(n, false)` | `put()` |
| 1839–1876 | `resolveStoredMentionPhones` | index bucket + ganti elemen | `get` + `update` |
| 1879 | `storedMessageIndex` | index bucket | dipindah ke Memory store |
| 2681–2700 | `handlePollVote` | `bucket.findIndex` | `get(chat,id)` + `update` + cek `persistenceEpoch` (Remediasi 9) |
| 4103–4250 | `storeMessage`, trim, `replaceMessageBucket` | logika #15 | isi `MemoryMessageStore.put` |
| 4371 | `invalidateSessionData` | `.clear()` | `destroy()` (sqlite: close + unlink `messages.db{,-wal,-shm}`) **sebelum** `authHandler.clearSession()` |
| 4390–4560 | checkpoint/serialize | tulis JSON | sqlite: `saveMessagesToFile` no-op |
| 4676–4790 | `loadMessagesFromFile` | stream JSON | memory: sama; sqlite: jadi sumber migrasi |
| 4802 | `getMessageCounts` | loop Map | `counts()`; sqlite: tabel `chat_counts` dijaga trigger, tanpa scan saat restart (eng D7) |
| 4819 | `getChatMessages` | semua isi bucket | `list(chat, opts)`; opsi baru `{limit, before}` |
| 4865–4890 | `loadMoreMessages` | `find` + scan bucket @lid | `findMessages({id,fromMe})` lalu filter `mayBelongToChat` (Remediasi 5); `oldest(chat)`; `hold(chat)` |
| 5380 | `getLastMessages` | elemen terakhir array (salah setelah Load Older) | `newest(chat)` = (ts, seq) terbesar, **kedua mode** (eng D4) |
| baru | `getStoredMessage(id, chatJid?)` | — | publik; `get` atau `findMessages({id})` (temuan 3) |
| baru | `setMessageRetentionDays(n)` | — | publik; ubah opsi, prune berikutnya pakai nilai baru |

Catatan perilaku: lihat Remediasi T4 butir 1 (disetujui user: tanpa opsi = isi cache di kedua mode).

### ExperimentalWarning

Node 24 (lokal) tidak mengeluarkan warning; Node 22.x mengeluarkan satu baris saat import.
Keputusan: **dibiarkan**, tapi `node:sqlite` di-load **lazy** (`createRequire`/dynamic import di
`SqliteMessageStore`) hanya saat `messageStore: "sqlite"`, sehingga pengguna `memory` tidak melihat
apa pun dan tidak butuh Node 22. `engines.node` tetap `>=18` di core; syarat `>=22.13` hanya
berlaku untuk mode sqlite, dicek saat `open()` → error jelas. (Mengganti `engines` di rencana awal.)

### Alur retensi per instance

- Core: opsi `messageRetentionDays` (default 90, `0` = off). `SqliteMessageStore` punya timer
  `unref` per instance (tiap 1 jam + sekali setelah open): `DELETE … WHERE rowid IN (SELECT rowid
  … WHERE ts < ? LIMIT 5000)` berulang dengan `setImmediate` di antara chunk, lalu
  `PRAGMA incremental_vacuum`. `setMessageRetentionDays(n)` hanya mengganti angka; siklus berikutnya
  memakainya. Tidak ada reconnect.
- miaw-api (`../miaw-api`):
  - `src/services/InstanceManager.ts:455` `createClient`: `messageRetentionDays =
    config.clientOptions?.messageRetentionDays ?? this.options.defaultMessageRetentionDays`
    (env `MESSAGE_RETENTION_DAYS`), pola sama `syncFullHistory`. Juga `messageStore` dari env
    `MESSAGE_STORE`.
  - `:42` `persistableClientOptions`: sudah ikut persist (hanya `proxy` dibuang) — cukup tipe.
  - `:333` `updateWebhook` → diperluas (atau `updateInstance`) menerima `messageRetentionDays`,
    panggil `client.setMessageRetentionDays`, simpan ke `config.clientOptions`, `persist()`.
  - `src/routes/instances.ts:222` PATCH + schema `updateInstance` (`src/schemas/index.ts:143`):
    tambah `messageRetentionDays: integer ≥ 0`; response ikut menampilkannya.
  - v2: lewat runtime options (Remediasi T4 butir 10).
  - Lookup satu pesan → `client.getStoredMessage(id, chatJid)`: lihat Remediasi T4 butir 3.

## Remediasi T4 (pi-review 2026-12-04, semua klaim file:line diverifikasi)

1. **Paging, semantik sama di dua mode** (keputusan user). `getChatMessages(jid)` tanpa opsi = isi
   hot cache (≤`maxMessagesPerChat` terbaru + chat yang sedang ditahan Load Older), persis perilaku
   memory sekarang. History lebih dalam: `getChatMessages(jid, { limit, before })`, `before` = cursor
   opaque dari `(ts, seq)` (ts hanya detik, `MessageHandler.ts:131`), hasil ditambah `nextCursor`.
   Memory store memberi `seq` monoton saat `put`/load. **Batas (eng D10):** core clamp `limit` 1..500,
   `before` tanpa `limit` → 50; API query `limit` 1..500 default 50 (400 bila di luar); CLI `--limit`
   diteruskan ke `getChatMessages`. miaw-api: query `limit`/`before` + `nextCursor`
   di `basic-gets.ts:275-296` dan `v2/chats.ts:116-136`.
2. **Load Older tetap terbaca.** Invarian hold #15 (`MiawClient.ts:772-780`) masuk `MessageStore`
   (`hold(chat)`): baris yang dimuat Load Older masuk cache dan ditahan, sehingga alur "load lalu
   baca ulang" (`cli/commands/get.ts:417`, `v2/chats.ts:116`) tetap jalan tanpa cursor.
3. **Semua lookup satu pesan pindah ke `getStoredMessage(id, chatJid?)`:** miaw-api
   `messaging.ts:33` `findMessageById`, `v2/messaging-mutations.ts:72` `requireMessage`,
   `v2/messaging-send.ts:62-88` `resolveQuoted`; core CLI `cli/commands/media.ts:33`.
   (`get.ts:417` hanya menghitung — tetap `getChatMessages`.)
4. **Id kosong** tidak di-dedup (sekarang di-append, `MiawClient.ts:4118`, test
   `message-store.test.ts:199`): PK surrogate `seq` + unique parsial (lihat Skema).
5. **Anchor Load Older:** `findMessages({ id, fromMe })` mengembalikan semua baris ber-id itu;
   klien memfilter `fromMe` + `mayBelongToChat`, prioritas chat persis, baru alias @lid
   (sama dengan `MiawClient.ts:4872-4879`).
6. **Gagal buka tidak boleh reconnect selamanya.** `open()` membuat folder instance sendiri
   (`mkdirSync recursive`; `AuthHandler.initialize` baru membuatnya setelah load, `:22`). Node
   <22.13 / `node:sqlite` tak ada → dicek di **constructor** `MiawClient` (throw, miaw-api create
   gagal jelas). Error buka DB (korup, izin) → `MessageStoreUnavailableError`: di catch `connect`
   (`MiawClient.ts:488`) tidak `scheduleReconnect`, state `disconnected`, emit `error`.
7. **Migrasi:** DB baru + ada `messages.json` dan/atau `.untrimmed` → impor **union** keduanya
   (`messages.json` dulu, lalu baris yang belum ada dari `.untrimmed`; outside voice O1) lewat `put`
   (dedup + upgrade placeholder), reader async resumable (posisi byte + state parser; O3a),
   **transaksi per 5000 pesan** + `meta.migration_progress` (posisi per file), resume dari progress;
   reader yield antar batch. Status `migrating` menahan prune; `destroy`/`close` menunggu batch
   berjalan lalu berhenti; `connect` await migrasi sebelum `makeWASocket` (invarian + test). (eng D2) File asli **tidak** di-rename/dihapus;
   `meta.migrated_json` = size+mtime keduanya, sehingga file yang berubah (kembali dari rollback)
   diimpor ulang dengan aman (dedup). Gagal → batch berjalan di-rollback, batch sebelumnya tetap; start berikutnya lanjut dari progress.
   **Rollback:** `MESSAGE_STORE=memory` → memuat `messages.json` apa adanya (isi saat migrasi);
   pesan yang masuk setelah migrasi hanya ada di DB (dan Mongo backend) — diterima, dicatat di runbook.
8. **Retensi juga ke cache:** `prune` membuang entri cache dengan ts < cutoff; baca dari cache
   menolak ts < cutoff aktif. Test: setelah prune/ubah retensi, `get`/`list`/`counts` langsung konsisten.
9. **clearSession vs socket aktif:** store yang sudah `destroy()`/`close()` jadi no-op (put →
   `"duplicate"`, get → undefined), dan `handlePollVote` (`MiawClient.ts:1019-1024`) cek
   `persistenceEpoch` seperti upsert. Test: clearSession saat `messages.update` masuk.
10. **miaw-api create + response + v2** (keputusan user: v1 PATCH + v2 runtime): tambah
    `messageRetentionDays` ke schema `clientOptions` (`schemas/index.ts:111-130`, `additionalProperties:
    false`), `InstanceClientOptions` (`types/index.ts:22-32`), `InstanceState` (`:43-52`) untuk respons
    PATCH (`routes/instances.ts:289`). Core `RuntimeOptions` (`src/types/index.ts:445`) + `setRuntimeOptions`
    dapat `messageRetentionDays`; route v2 `v2/session.ts:185-248` memanggil lewat `InstanceManager`
    agar ikut persist.
11. **Hapus instance** = sesi dipertahankan (perilaku `deleteInstance` sekarang, `InstanceManager.ts:305`);
    `dispose()` menutup DB. Klaim "hapus instance = hapus folder" dikoreksi jadi "logout/clearSession".
12. **Payload JSON compact** (keputusan user), bukan protobuf; round-trip sudah dites di
    `message-store-persistence.test.ts:399-426`.
13. **Test yang menyentuh field privat** (9 file, O9): message-store, -limits, -persistence, mentions,
    chat-management, rich-messages, load-older, disconnect-state, `tests/performance/message-store.bench.ts`
    → lewat `MemoryMessageStore`/accessor, di commit refactor murni (D5).
14. **Ketersediaan saat migrasi:** AC event-loop lag p99 < 100 ms dan latensi startup instance lain
    tidak terblokir selama migrasi file ±150 MB.
15. **Tulis DB gagal** (disk penuh, I/O; eng D3): `put` menangkap error → simpan ke cache saja (dedup
    pakai cache), `message` tetap di-emit, log rate-limited, `error` sekali per episode, `put`
    berikutnya coba DB lagi. Pesan gagal juga masuk **antrean retry ter-pin** (eng D9; tidak di-evict, maks
    10.000/instance, lewat batas buang tertua + log), dedup memeriksa antrean, flush saat DB pulih.
    Test: DB gagal → `message` ter-emit tepat sekali; evict + re-delivery → tidak emit ulang; pulih → ada setelah restart.
15a. **Kode error tetap** (eng D11): `MESSAGE_STORE_WRITE_FAILED` (tulis gagal), `MESSAGE_STORE_UNAVAILABLE`
    (gagal buka); miaw-api log `code` terstruktur. Alert sisa disk host: maxchat-id/infra#12.
16a. **Migrasi bersamaan maks 2 se-proses** (eng D8): semaphore di miaw-core; instance lain menunggu di
    `connect`. Test: 3 instance → paling banyak 2 aktif.
16. **Hangatkan cache dari SQLite sebelum `makeWASocket`** (O5): ≤`maxMessagesPerChat` terbaru per chat,
    total ≤`maxStoredMessages`; test restart tanpa history sync.
17. **`getStoredMessage` mengembalikan salinan** (O6); test mutasi di kedua mode.
18. **miaw-api**: `messageRetentionDays` efektif di keempat schema respons instance (O7).

## Impact Analysis

- `MiawClient.ts`: 21 titik di tabel atas. Tidak ada perubahan sync→async.
- API publik core: **tambah** `getStoredMessage`, `setMessageRetentionDays`, `RuntimeOptions.messageRetentionDays`,
  opsi `getChatMessages(jid, {limit, before})` + `nextCursor`, opsi `messageStore`/`messageRetentionDays`,
  `MessageStoreUnavailableError`. Tidak ada yang dihapus. Export tipe di `src/types/index.ts`.
- Core CLI: `cli/commands/media.ts:33` → `getStoredMessage`.
- Test existing: lihat Remediasi butir 13.
- Persistence #8/#11 dan throttle #15: dimatikan saat `sqlite`, tetap jalan saat `memory`.
- miaw-api: `InstanceManager` (create, update, env, runtime), `types/index.ts`, `routes/instances.ts` PATCH,
  `schemas/index.ts` (create + update), `routes/messaging.ts:33`, `routes/v2/messaging-mutations.ts:72`,
  `routes/v2/messaging-send.ts:62`, `routes/v2/session.ts:185-248`; paging di `basic-gets.ts:296` dan
  `v2/chats.ts:130`.
- miaw-api quote fallback #15: tetap ada untuk pesan di luar retensi.
- Reconnect PR #14: `open()` idempoten per instance (handle sudah terbuka → dipakai ulang); close
  hanya di `dispose`/`disconnect` final/`invalidateSessionData`.
- Multi-instance di satu proses: N file handle + N × `cache_size` + N × hot cache #15.
- `@types/node` `^20` → `^22` (devDependency).

## Test strategy

- Unit `SqliteMessageStore` dengan DB di tmp dir: CRUD, urutan, paging, prune, destroy.
- Kontrak bersama: satu suite dijalankan ke kedua implementasi store.
- Migrasi: fixture JSON kecil + `.untrimmed` + sintetis besar (heap puncak + event-loop lag diukur);
  union dua file, impor ulang setelah file berubah, gagal di tengah → DB kosong.
- Paging: cursor stabil untuk banyak pesan di detik yang sama; id kosong tidak hilang.
- Lifecycle: buka di folder belum ada; Node lama → constructor throw; DB korup → tidak reconnect;
  clearSession saat update masuk; retensi langsung terlihat di cache.
- Crash safety: kill child process saat menulis → buka lagi tanpa error.
- Soak lokal: banjir pesan grup 1 jam, RSS stabil.
- Regresi (eng D5): baseline 7 suite #15 (message-store, -limits, -persistence, load-older, history-sync,
  clear-session, chat-management) hijau dicatat; T5 = commit refactor murni, `expect` tidak berubah,
  hanya jalur akses; D4 di commit sendiri; suite hijau sebelum T6.
- Detail test per file + value card: [plan-review.md](plan-review.md) Section 3.

## Deploy

dev-mis dengan `MESSAGE_STORE=sqlite` → QA AC #16 → PROD dengan flag off dulu, lalu on per
persetujuan lead. Rollback = flag `memory` (memuat `messages.json` saat migrasi; pesan setelahnya
hanya di DB — lihat Remediasi butir 7).

## Hasil T11 (2026-12-05, Node 24.22.1 lokal)

Script: `tests/performance/sqlite-message-store.t11.ts` (`crash` / `migrate` / `soak`, jalankan dengan
`node --expose-gc --import tsx`). Pesan sintetis grup ±1,4 KB termasuk `raw`.

- **Crash (kill -9):** 20 ronde SIGKILL child saat `put` → 0 pesan ter-commit hilang, `integrity_check` ok,
  open ulang tanpa error. 5 ronde migrasi 60k pesan di-kill berulang di tengah → resume, total akhir tepat 60.000.
- **Migrasi `messages.json` 154,8 MB (115.060 pesan, 2000 chat), batch 1000:** 4,6 s (±25k pesan/s), DB 240 MB,
  heap puncak +67 MB, RSS puncak +66 MB, lag p50 26 ms / **p99 38 ms** / max 38 ms (AC < 100 ms ✅).
  Batch 5000 (sebelum): 5,3 s, p99 178 ms ❌.
- **Instance lain saat migrasi:** open+warm store 20k pesan 128 ms vs baseline 145 ms tanpa migrasi → tidak
  terblokir migrasi. Catatan: warm cache (≤10k pesan) sendiri blok sinkron ±145 ms per open → bahan T12.
- **Soak 60 menit:** 797k `put` (±220/s, 70% ke 5 grup), prune tiap 30 s (706k terhapus), store plateau 90k pesan,
  DB 191 MB. RSS naik sampai menit 16 (224 MB) lalu datar 224–225 MB s/d menit 60; heap 23 MB tetap; lag p99 18 ms.
  ✅ Stabil.

## Hasil T12 (2026-12-05) — unified review pi-review

Reviewer: `pi-review` (openai-codex/gpt-5.6-sol) atas bundle plan-16.md + diff core `ac17241..HEAD` + diff miaw-api
`d05621e..a97767c`. 5 temuan, semua klaim file:line diverifikasi ke kode. Disposisi oleh user:

| # | Temuan | Disposisi |
|---|---|---|
| F1 P1 | miaw-api `replaceProxy` hanya `disconnect()` client lama → DB, timer retensi, cache tetap hidup per penggantian proxy | **Diperbaiki**: `dispose()` (`src/services/InstanceManager.ts:436`), test assert `dispose` |
| F2 P2 | Warm cache saat `open()` me-ranking seluruh tabel (`row_number()`), blok sinkron naik linear dengan isi DB | **Diperbaiki** (user: "cek dulu, kalau benar perbaiki"), lihat ukuran di bawah |
| F3 P2 | PATCH retensi kembali sebelum prune DB selesai | **Ditolak**: sesuai desain (cache + pending dipangkas sinkron, DB menyusul per chunk; berlaku eventual) |
| F4 P2 | `messages.json` JSON valid tapi bukan objek chat → ditandai migrated tanpa warning | **Diperbaiki**: `SyntaxError` → tidak ditandai, warn, dicoba lagi di connect berikut (sama dengan file korup) |
| F5 P3 | Handler `error` miaw-api membuang `error.code` (D11 minta `code` terstruktur) | **Diperbaiki**: field `code` di log `Instance error` |

**F2 — ukuran (dev-mis, Node 22.21, satu proses, median 5 `open()`, payload ±250 B, limit 500/chat + 10k):**

| Baris / chat | Lama | Baru |
|---|---|---|
| 10k / 300 | 105 ms | 150 ms |
| 100k / 300 | 322 ms | 280 ms |
| 300k / 300 | 563 ms | 261 ms |
| 300k / 5000 | 606 ms | 466 ms |
| 1M / 300 | 1865 ms | 420 ms |
| 1M / 2000 (80% di 5% chat) | 1666 ms | 391 ms |

Algoritma baru (`warm()`): chat diurutkan dari baris terbarunya (`warmChats`); tiap chat dibaca terbaru dulu dari
covering index `(chat_jid, ts, seq)` hanya untuk baris > batas; setelah 10k terkumpul, batas = baris ke-10k →
chat/baris lebih tua dilewati; payload diambil per `seq` untuk yang tersimpan saja. Biaya mengikuti jumlah chat +
10k payload, bukan isi DB. Isi cache identik dengan versi lama di semua kasus. Test ekuivalensi acak (20 chat,
3 nilai ts → banyak ts kembar di batas) vs oracle ranking penuh; 3 mutasi logika batas tertangkap.

Verifikasi: core `npm run build` + `npm run lint` bersih, `tests/unit` 31 suite / 607 hijau; miaw-api `pnpm build` +
`pnpm lint` bersih, `vitest --no-file-parallelism` 38 file / 455 hijau. Semua dijalankan serial, RAM puncak 85%.

## Hasil T15 (2026-12-06/07, dev-mis, Node 22.21.0)

Deploy: core `5c4df37` + api `8ee0b7a` (branch `feat/16-sqlite-message-store`), `MESSAGE_STORE=sqlite` di `.env`.
Instance tenant `d0EpQi3K2IplkFAOwHXOzsbVYelyzg0u` (nomor `6289521850468`), HP customer `6285649186459`.

| AC | Hasil | Bukti |
|---|---|---|
| T2 tidak tulis `messages.json` | lulus | mtime tetap 03:18:53 selama mode sqlite |
| T3 paging v1/v2 | lulus | grup 188 baris: 6 halaman `limit=37`, 0 dup, 0 terlewat, urut; 2 grup detik sama; akhir v1 tanpa key, v2 `null`; `limit` 0/501 → 400; tanpa param = cache (188). CLI `--limit` **tidak** diuji di dev-mis (buka koneksi WA kedua ke sesi sama) — unit test |
| T4 migrasi | lulus (skala kecil) | 1747 pesan/452 chat (2,4 MB) → 1400 baris + 347 dipangkas retensi 90 hari (tepat yang lebih tua dari cutoff), 0 hilang; file asli tetap; impor ulang setelah file berubah: 1401/1401, 0 dup. Skala 150 MB = T11 |
| T5 retensi | lulus | PATCH v1 `3` → tanpa reconnect, tampil di respons + `instances.json`; quote pesan 3,6 hari → warn `Quoted message is not stored`, terkirim tanpa quote; restart → tetap 3, DB 1405→165, 0 > 3 hari; v2 `PATCH .../runtime` `90` → tersimpan |
| T6 logout / DELETE | lulus | logout → folder sesi 0 file (db, -wal, -shm hilang); `DELETE /instances/hi-probe-nofull` → `messages.db` tetap, dibuat ulang ID sama |
| T8 integritas | lulus | `integrity_check` ok setelah 6 restart |
| T10 restart | lulus | reconnect 7–8 s tanpa QR; quote/edit/hapus pesan pra-restart sukses (API) |
| T11 rollback | lulus | `memory` start 7 s, memuat `messages.json` lama (chat customer 73, termasuk pesan pra-sqlite) |
| T1 RSS | lulus singkat | ±160 MB stabil setelah pemanasan (puncak 315 MB saat restart); 1 jam banjir = T11 |
| T7/T9 | dari suite (CP1/T12) | tidak diuji ulang di dev-mis (T9 butuh disk penuh) |
| N2/N3 > 500 pesan | lulus dengan catatan | tidak dibanjiri (risiko flag spam, disetujui user); jalur DB dibuktikan unit/T12 |
| N3/N4/N5/N7 | lulus (dikonfirmasi user di HP) | reply-quote pesan pra-sqlite, 👍, edit+hapus setelah restart, quote gambar setelah restart, quote di luar retensi tanpa quote |
| N6 Inbox | lulus (user) | pesan masuk muncul sekali walau 6× reconnect. Pesan keluar via API langsung tidak masuk Inbox = perilaku lama (`selfSentIds`, `src/client/MiawClient.ts:1066-1085`), diabaikan |
| N8 logout | lulus (AC 8 direvisi; quote tampil di HP, dikonfirmasi user) | Logout API 21:2xZ → folder sesi 0 file. Rescan `6289521850468:20` 21:27:58Z → history sync isi ulang DB 1755 baris (79 di chat customer), termasuk "Pesan text 1" `AC7501A97E50175E268431093BABA6FA` (chat customer, `from_me=0`). Quote ke pesan itu → terkirim `3EB0114CF9456B74C2FD05` tanpa warn `not stored` (quote menempel). Bunyi lama "history dari nol" salah → AC 8 issue #16 direvisi. Catatan: scan pertama 21:12Z salah nomor (HP customer `6285649186459`) → data itu dihapus lewat logout |
| N1 24 jam | lulus (log + dikonfirmasi user di HP: tidak ada putus berulang) | mulai 2026-12-05 21:28Z (rescan nomor benar): restart count 6, RSS 272 MB setelah history sync. Cek sementara 21:56Z: DB 1416 baris, 0 > 90 hari. **Cek akhir 2026-12-07 05:47Z** (±32 jam): pm2 restart count **6** (tetap), online sejak 20:32Z, RSS **244 MB**, 0 match `Reached heap|MESSAGE_STORE_` di log out+error. Putus dalam 24 jam: **0**. Sesudahnya 2× `connectionClosed` (2026-12-06 21:40Z, 23:34Z), masing-masing attempt 1, `connected` lagi dalam 5 s, tanpa QR. DB 1460 baris, `integrity_check` ok; 1 baris lewat cutoff 90 hari 123 s (prune per jam, `MESSAGE_RETENTION_INTERVAL`), 0 baris lewat cutoff + 1 jam |

## Decisions log

| Tanggal | Keputusan | Alasan |
|---|---|---|
| 2026-12-04 | SQLite dikerjakan di issue baru (#16), bukan di #15 | #15 menghentikan crash PROD dan sudah selesai; "pindah ke DB" ada di Out scope #15 |
| 2026-12-04 | Batas berpindah ke retensi umur, bukan tanpa batas | Nomor ramai ±75–100 MB/hari → ±30 GB/tahun/nomor; disk penuh juga mematikan semua nomor |
| 2026-12-04 | Satu `messages.db` per instance, WAL | Isolasi tenant, logout/clearSession = hapus folder, korupsi terlokalisasi |
| 2026-12-04 | Store #15 jadi hot cache, SQLite sumber kebenaran | Mempertahankan kerja #15; API publik tidak berubah |
| 2026-12-04 | Flag `MESSAGE_STORE=memory\|sqlite`, default `memory` | Rollback cukup ganti env |
| 2026-12-04 | Payload blob proto, thumbnail tidak disimpan | Lebih kecil dari JSON; mengikuti #15 |
| 2026-12-04 | Gate T0: tutup #16 kalau tidak ada konsumen history > 500/chat | Backend MaxChat sudah simpan pesan di Mongo; bisa jadi duplikasi tanpa manfaat |
| 2026-12-04 | Branch kerja `feat/16-sqlite-message-store` dari `origin/fix/bound-message-store` | #16 dibangun di atas #15; trio di-commit di sana |
| 2026-12-04 | Gate lolos: ada konsumen history > 500/chat | Dikonfirmasi user; #16 lanjut |
| 2026-12-04 | Driver `node:sqlite`, `engines.node >=22.13` | dev-mis v22.21.0; PROD diasumsikan Node 22 (cek ulang saat deploy); tanpa native build, tanpa flag sejak 22.13 |
| 2026-12-04 | Retensi default 90 hari, bisa diatur (`messageRetentionDays` / `MESSAGE_RETENTION_DAYS`, `0` = off) | Permintaan user: retensi bisa di-set |
| 2026-12-04 | Retensi per instance + bisa diubah lewat `PATCH /instances/:id` tanpa reconnect | Permintaan user; tiap tenant bisa beda kebutuhan |
| 2026-12-04 | `MessageStore` sinkron, tanpa konversi async | `node:sqlite` sinkron; Baileys `getMessage` tidak dipakai |
| 2026-12-04 | Tambah `getStoredMessage(id, chatJid?)`, miaw-api pindah ke situ | Lookup quote/edit/delete/react di miaw-api memuat seluruh chat per request |
| 2026-12-04 | Dedup `put` ke DB (`ON CONFLICT`), bukan ke cache | Cegah `message` ganda untuk pesan yang sudah keluar cache |
| 2026-12-04 | `node:sqlite` lazy, `engines` core tetap `>=18`, `@types/node ^22` | Mode memory tak butuh Node 22; warning hanya muncul di mode sqlite Node 22 |
| 2026-12-04 | ~~Usulan: `getChatMessages` di sqlite default 500 terbaru~~ → tanpa opsi = isi cache di dua mode, paging cursor `(ts,seq)` | pi-review: flag tidak boleh ubah semantik; ts hanya detik. Dipilih user |
| 2026-12-04 | ~~Payload blob proto~~ → JSON compact per baris | Dipilih user; round-trip sudah dites di #15, protobuf jadi optimasi terpisah |
| 2026-12-04 | Retensi juga lewat v2 runtime options, persist via `InstanceManager` | Dipilih user; konsisten dengan opsi runtime lain |
| 2026-12-04 | PK surrogate `seq` + unique parsial `(chat_jid,id)` | Id kosong tetap di-append seperti sekarang |
| 2026-12-04 | Migrasi = union `messages.json`+`.untrimmed`, file asli tidak di-rename | Dua file bisa berisi pesan berbeda; loader memory hanya baca `messages.json` |
| 2026-12-04 | Cek Node di constructor; error buka DB tidak di-reconnect | Hindari reconnect tanpa akhir untuk error konfigurasi |
| 2026-12-04 | `deleteInstance` tetap mempertahankan sesi + DB | Perilaku sekarang; hapus file hanya di logout/clearSession |
| 2026-12-04 | Isi celah history otomatis setelah mati listrik: tidak dicatat/dibangun (D12) | Kasus langka, data ada di Mongo, Load Older massal berisiko rate limit |
| 2026-12-04 | `plan-review.md` dipecah: Section 1–4 + R1–R7 ke `plan-review-1.md` | Batas 500 baris markdown; report gstack tetap section terakhir `plan-review.md` |
| 2026-12-04 | Interface T5 hanya berisi metode yang dipakai sekarang (+`clear()`); `transaction`/`prune`/`close`/`destroy` dan opsi `list` ditambah di T6/T7 | Tanpa implementasi sqlite, semantik no-op-setelah-destroy belum bisa dites; memory store dipakai ulang setelah clearSession |
| 2026-12-04 | Jest wajib serial (`--runInBand` di script test, commit `4d26620`) | Permintaan user: test harus dijalankan serial |
| 2026-12-04 | T6: `prune` ditunda ke T8, opsi `list` paging ke T7; `update` yang gagal ditulis tidak diantre; `onError` maks 2× per episode (gagal + mulai buang) | Antrean D9 hanya untuk `put`; antre update akan kalah dedup dari baris non-placeholder |
| 2026-12-04 | T7: paging lewat metode `page(chat,{limit,before})` terpisah, bukan overload `list`; cursor base64url `ts:seq`; `seq` memory via WeakMap, ikut saat upgrade/update | Tipe hasil `list` tetap array; urutan sama dengan baris DB (seq tetap saat UPDATE) |
| 2026-12-04 | T7: `close()` di `dispose` dan cek `persistenceEpoch` di `handlePollVote` ditunda ke T10; `getStoredMessage` sinkron | Lifecycle penuh ada di T10; store sinkron (D: MessageStore sinkron) |
| 2026-12-04 | T7: CLI `get messages --limit N` = N terbaru dari seluruh store | D10: `--limit` diteruskan ke `getChatMessages` |
| 2026-12-04 | T8: `prune(before)` async; memory store **memangkas sungguhan** (bukan no-op) tapi client hanya menjalankan retensi di mode sqlite | Satu kontrak untuk kedua impl; cache sqlite = MemoryMessageStore butuh prune; perilaku mode memory tidak berubah |
| 2026-12-04 | T8: `put` **tidak** menolak ts < cutoff; Remediasi 8 dipenuhi dengan membuang cache + pending di awal prune (sinkron, sebelum chunk pertama) | Menolak di `put` membuat pesan live ber-ts aneh (0/clock skew) tidak ter-emit (`isNew`); `chat_counts` tak bisa difilter ts |
| 2026-12-04 | T8: `setMessageRetentionDays(n)` langsung menjalankan prune (bukan menunggu siklus jam berikutnya), prune berantai satu per satu; nilai tak valid di constructor → 90, di setter → `RangeError` | Acceptance "setelah ubah retensi langsung konsisten"; setter publik harus menolak input buruk |
| 2026-12-04 | T9: progress resume = posisi byte **setelah elemen** + chat (`MessageStoreFilePosition`); reader = parser push bersama untuk versi sync dan async (`readMessageStoreFileAsync`) | Titik batas elemen tidak punya state parser lain; satu parser, sync reader lama tetap lulus test |
| 2026-12-04 | T9: migrasi impor lewat `dedup`+`write` langsung (bukan `put`), cache di-warm ulang setelah selesai; pesan disimpan di chat **kunci file** (`from` ditimpa bila beda); thumbnail dibuang via `compactForStore` | Hemat cache selama impor; memory mode menyajikan pesan di kunci file; sama dengan `loadMessagesFromFile` |
| 2026-12-04 | T9: pesan tanpa id di-dedup saat migrasi bila (chat, ts, payload) sama persis | Union dua file + impor ulang akan menduplikasi pesan id kosong (Remediasi 4 hanya untuk put live) |
| 2026-12-04 | T9: migrasi gagal (file korup, tulis gagal) → log warn, `connect` lanjut; connect berikutnya resume dari progress | Store tetap bisa dipakai; gagal buka DB saja yang fatal (Remediasi 6) |
| 2026-12-05 | T10: `handlePollVote` **tanpa** cek `persistenceEpoch` (menyimpang dari Remediasi 9); test clearSession saat vote masuk tetap ada | Tidak ada `await` antara `get` dan `update`, dan store baru setelah clearSession kosong/tertutup → cek epoch = kode mati; test hijau tanpa perubahan |
| 2026-12-05 | T10: `close()` di `performDispose` untuk **kedua** mode, langkah cleanup terakhir setelah persistence settle | Setelah tulis terakhir; migrasi berhenti setelah batch berjalan; memory close aman (suite hijau) |
| 2026-12-05 | T10: `clearSession` menghapus isi folder sesi → `messages.json`/`.untrimmed` ikut terhapus, tidak ada impor ulang file lama | `AuthHandler.clearSession` (`src/handlers/AuthHandler.ts:43`) `rmSync` tiap entri |
| 2026-12-05 | T10 miaw-api: env `MESSAGE_STORE` (`memory`\|`sqlite`) + `MESSAGE_RETENTION_DAYS` lewat `InstanceManagerOptions.messageStore`; retensi per instance di `clientOptions` (create), `InstanceManager.setMessageRetentionDays` (PATCH v1 + PATCH v2 runtime) → client + state + `instances.json`; `InstanceState.messageRetentionDays` = nilai efektif dari `client.getRuntimeOptions()` | Satu jalur persist untuk v1/v2; env tanpa prefix `MIAW_` sesuai keputusan 2026-12-04 |
| 2026-12-05 | T10 miaw-api: shutdown tidak diubah — `InstanceManager.dispose` sudah `client.dispose()` semua client → DB tertutup lewat core | Hindari jalur close kedua |
| 2026-12-05 | T10 miaw-api: paging route (`limit`/`before`/`nextCursor` di `basic-gets.ts`, `v2/chats.ts`, Remediasi 1) **belum** dikerjakan — tidak ada di daftar T10 | User 2026-12-05: dikerjakan sebelum CP1, sesi berikutnya |
| 2026-12-05 | T10b: query `limit` tanpa default di schema (default 50 dari core saat `before` saja); tanpa keduanya = cache; v2 `data.nextCursor` selalu ada (`null` di halaman akhir, pola catalog/newsletters); v1 meneruskan `result` apa adanya; cursor asing → core `success:false` → 400 | Default di schema akan membuat `limit` selalu ada → semantik lama rusak |
| 2026-12-05 | T11: `MIGRATION_BATCH` 5000 → **1000** (revisi D2; test resume: sisa 2000 → 500 agar tetap < 1 batch) | Batch 5000 = commit sinkron ~170 ms → lag p99 178 ms (AC < 100 ms gagal). 1000 → p99 38 ms, waktu sama/lebih cepat; 500 → 41 ms, 250 → 30 ms. Pilihan user |
| 2026-12-05 | T11: D8 (maks 2 migrasi bersamaan) **tetap** | Heap puncak 1 migrasi 150 MB = +67 MB → 2 bersamaan ±135 MB; waktu 4,6 s/150 MB → antrean pendek |
| 2026-12-05 | T12: F1, F4, F5 diperbaiki; F3 ditolak (retensi eventual sesuai desain) | Disposisi user atas pi-review |
| 2026-12-05 | T12 F2: warm cache pakai seleksi top-k per chat dengan batas berjalan, tetap sinkron (bukan async/yield) | Ukur dulu atas permintaan user: lama 1,9 s di 1M baris → 0,4 s; `open()` sinkron dipertahankan agar kontrak `connect` tidak berubah; +45 ms di DB 10k diterima |
| 2026-12-05 | Benchmark/test dijalankan serial dengan RAM guard (kill ≥ 90%); benchmark berat di dev-mis (folder sementara, `nice`/`ionice`, dihapus setelahnya) | Permintaan user; `/tmp` lokal = tmpfs (RAM) dan `/home` lokal 99% |
| 2026-12-06 | T13: page cache SQLite tetap default (±2 MB), tidak dibuat env; issue #16 dikoreksi | Desain awal issue menyebut env `cache_size`, kode tidak pernah memasangnya; tidak ada kebutuhan terukur |
| 2026-12-06 | T13: task Delivery Desk MC-640 dibuat (belum ada sebelumnya), dicatat sampai Spec | Persetujuan user; card sudah punya Start/End Dev 2026-12-06 |
| 2026-12-06 | T14: PR bertumpuk — PR #15 dibuka (core #17 → `feat/miaw-maxchat-integration`, api #8 → `main`), PR #16 base `fix/bound-message-store` (core #18, api #9); ganti base setelah #15 merge | Pilihan user; diff #16 bersih per issue. Core #17 ikut membawa merge #14 (`e577cd2`) → merge #14 dulu |
| 2026-12-06 | T15: dev-mis WIP 2026-10-10 di-stash (bukan dibuang) lalu :3001 diganti branch #16 | Pilihan user; jalur gateway/Inbox ikut teruji. Stash `devmis-wip-20261010 before #16 T15` di kedua repo |
| 2026-12-06 | T15: AC "> 500 pesan" tidak diuji dengan banjir pesan sungguhan | Risiko nomor kena flag/blokir (user setuju); jalur DB sudah dibuktikan unit/T12 |
| 2026-12-06 | T15: pesan keluar via miaw-api langsung tidak muncul di Inbox = perilaku lama, diabaikan | User; `selfSentIds` menekan webhook kiriman API sejak sebelum #15 |
| 2026-12-07 | T15 ditutup: dev-mis tetap di branch #16 (`MESSAGE_STORE=sqlite`), WIP 2026-10-10 tetap di stash | User; `~/miaw/qa16*` (termasuk backup cleanup Mongo) dihapus |
| 2026-12-06 | AC 8 issue #16 direvisi: logout menghapus history; setelah rescan hanya pesan yang di-sync ulang HP yang tersedia | QA T15: history sync WA mengisi ulang DB setelah rescan, "history dari nol" tidak benar. DB tetap dihapus saat logout (perilaku lama + cegah bocor ke nomor lain di ID yang sama); DB per nomor di luar scope (user setuju) |
| 2026-12-06 | Data scan salah nomor (HP customer 21:12–21:27Z) dibersihkan dari Mongo dev-mis per `_id` dengan backup; counter usage −1; selisih lama `userInit` bulanan dibiarkan | Hanya 1 pesan live yang masuk backend (history sync tidak disimpan); koreksi terbatas pada jejak event itu (user setuju) |
