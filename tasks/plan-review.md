# Eng review — Issue #16 plan

Target: [plan-16.md](plan-16.md) (sha256 prefix `05cad54ea205b58e` saat review dimulai, HEAD `1760e07`).
Pemisahan dari plan-16.md karena batas 500 baris markdown. Accepted changes masuk plan-16.md; ledger di sini.
Outside voice awal: pi-review (openai-codex), remediasi di plan-16.md "Remediasi T4".

## Scope record

feature answers: tidak ada usulan cut (semua fitur besar sudah diputuskan user sebelumnya: paging cursor,
JSON compact, retensi v1 PATCH + v2 runtime); structure: A (Original arrangement) — jawaban D1, 2026-12-04;
accepted scope: interface `MessageStore` + `MemoryMessageStore` (refactor #15) + `SqliteMessageStore`,
semua remediasi T4; pending remedies: none.

Scope Challenge result: scope accepted as-is.

Section 1–4 + Decision ledger R1–R7: [plan-review-1.md](plan-review-1.md). Ledger R8–R11 di bawah.

## Outside voice (pi / openai-codex), pass 2 — 2026-12-04

Semua klaim file:line diverifikasi (disconnect `MiawClient.ts:8247` tidak membersihkan store; reader
`message-store.ts:241-310` `openSync`/`readSync`; restore miaw-api `InstanceManager.ts:165-174` tidak
await `connect`; CLI `get.ts:325-346` slice setelah fetch; 9 file test menyentuh field privat; 4 schema
respons `routes/instances.ts:47,123,175,249`).

Disposisi tanpa pertanyaan (implementasi wajib dari kontrak yang sudah disetujui):
- O1 [P1] urutan migrasi → **`messages.json` dulu, lalu baris yang belum ada dari `.untrimmed`** (upgrade
  placeholder tetap boleh). Wajib untuk kontrak "union tanpa kehilangan" (Remediasi 7/D2): `.untrimmed`
  beku sebelum mention/poll vote diperbarui.
- O2 [P1] lifecycle: DB **tetap terbuka saat `disconnect()`** (sekarang store tetap terbaca setelah
  disconnect; route v1 membacanya), tutup hanya di `dispose()`, close+unlink di `clearSession()`. Wajib
  oleh kontrak regresi D5.
- O3a [P1] reader migrasi: `readMessageStoreFile` sinkron tidak bisa yield → reader **async resumable**
  (posisi byte + state parser per batch). Wajib untuk D2 (AC lag + resume). Batas konkurensi = R8.
- O5 [P2] hot cache **dihangatkan dari SQLite sebelum `makeWASocket`** (≤`maxMessagesPerChat` terbaru per
  chat, total ≤`maxStoredMessages`); test restart tanpa history sync. Wajib untuk "tanpa opsi = isi cache
  sama di dua mode" (mode memory memuat dari disk saat connect).
- O6 [P2] `getStoredMessage` mengembalikan **salinan** (seperti `getChatMessages`,
  `message-store.test.ts:293`); test mutasi untuk kedua implementasi.
- O7 [P2] `messageRetentionDays` (nilai efektif, termasuk fallback env) ditambahkan ke **keempat** schema
  respons instance (create/list/get/PATCH) karena `InstanceState` dipakai bersama. Ekstraksi schema bersama
  = refactor di luar scope, tidak dilakukan.
- O9 [P2] inventaris test yang menyentuh field privat = 9 file (message-store, -limits, -persistence,
  mentions, chat-management, rich-messages, load-older, disconnect-state, `tests/performance/message-store.bench.ts`);
  semua dimigrasi di commit refactor murni D5.

Butuh keputusan: R8 (batas konkurensi migrasi), R9 (D3 dibuka ulang: antrean retry), R10 (batas `limit` paging).

### R8: Batas migrasi bersamaan antar instance
Finding: outside voice O3b [P1], pi, miaw-api InstanceManager.ts:165-174 (`void Promise.resolve(client.connect())` tanpa await per client)
Plan baseline: D2 approved (per batch + progress); konkurensi tidak diatur
Runtime evidence: restore memulai connect semua instance berurutan dengan `setImmediate`, tanpa menunggu selesai (static read); heap per migrasi ≈ 1 batch 5000 pesan (ukuran per pesan unknown, estimasi ±1–2 KB → ±5–10 MB) [estimated]
Comparison grid:
| Choice | Current | A Apply | B Keep | C Investigate | D Defer |
|---|---|---|---|---|---|
| Konkurensi migrasi | tak terbatas (N instance sekaligus) | semaphore se-proses di miaw-core: maks 2 migrasi bersamaan; instance lain menunggu giliran di `connect` (belum online) | tak terbatas | ukur heap+waktu migrasi 1 file ±150 MB di T11 dulu, lalu putuskan | tak terbatas, catat TODO |
| Heap puncak saat N=50 migrasi | ≈ N × batch | ≈ 2 × batch | ≈ N × batch | unknown | ≈ N × batch |
| Waktu offline instance terakhir (sekali, saat pertama pindah ke sqlite) | — | antre: jumlah waktu migrasi / 2 | paralel | — | paralel |
Question D8:
D8 — Batasi berapa instance yang boleh migrasi JSON→SQLite bersamaan?
Project/branch/task: miaw-core feat/16-sqlite-message-store, migrasi (D2) saat miaw-api restart pertama kali dengan `MESSAGE_STORE=sqlite`.
ELI10: Saat flag sqlite dinyalakan pertama kali, setiap nomor mengimpor messages.json-nya. miaw-api menyalakan semua nomor hampir bersamaan, jadi 50 nomor bisa mengimpor sekaligus dan memori proses melonjak, persis jenis lonjakan yang membuat crash sebelum #15. Membatasi 2 impor bersamaan menahan memori, tapi nomor yang antre baru online setelah gilirannya (hanya sekali, saat pindah).
Stakes if we pick wrong: tanpa batas = risiko OOM saat menyalakan flag di PROD; dengan batas = nomor terakhir offline beberapa menit sekali saja.
Recommendation: A because lonjakan memori saat flip flag adalah risiko crash nyata, sedangkan antre hanya terjadi sekali per nomor.
Completeness: A=10/10, B=6/10, C=8/10, D=6/10
Pros / cons:
A) Apply: maks 2 bersamaan (recommended)
  ✅ Memori puncak migrasi tetap ±2 batch berapa pun jumlah nomor
  ✅ Satu semaphore kecil di core, berlaku untuk semua pemakai miaw-core
  ❌ Nomor yang antre offline sampai gilirannya (sekali, saat pertama pindah) (human ~2 jam / CC ~10 min)
B) Keep: tanpa batas
  ✅ Semua nomor mulai migrasi dan online secepat mungkin
  ✅ Tidak ada kode tambahan
  ❌ Memori puncak ≈ N × batch; risiko OOM saat flip flag di proses banyak nomor (human ~0 / CC ~0)
C) Investigate dulu
  ✅ Angka heap/waktu nyata dari file ±150 MB sebelum memutuskan
  ✅ Bisa ternyata batch kecil cukup tanpa semaphore
  ❌ Keputusan tertunda sampai T11; implementasi migrasi berjalan tanpa jawaban (human ~2 jam / CC ~20 min)
D) Defer (TODO)
  ✅ Scope #16 tidak bertambah
  ✅ Bisa ditambah kalau soak menunjukkan masalah
  ❌ Flip flag pertama di PROD berjalan tanpa pengaman memori (human ~0 / CC ~0)
Net: antre sekali per nomor demi memori yang terkendali, vs online lebih cepat dengan risiko OOM.
Header: Migrasi paralel
Options:
A) Apply: maks 2 bersamaan (recommended)
Semaphore se-proses di miaw-core, maks 2 migrasi bersamaan; instance lain menunggu di connect (offline sampai giliran, sekali saja). Test: 3 instance migrasi → paling banyak 2 aktif. (human ~2 jam / CC ~10 min)
B) Keep: tanpa batas
Semua instance migrasi bersamaan; heap puncak ≈ N × batch. (human ~0 / CC ~0)
C) Investigate dulu
Ukur heap + waktu migrasi file ±150 MB di T11, lalu putuskan batas; tanpa perubahan sekarang. (human ~2 jam / CC ~20 min)
D) Defer (TODO)
Tanpa batas di #16; catat TODO untuk menambah semaphore kalau soak menunjukkan masalah. (human ~0 / CC ~0)

State: approved
Actual answer: A) Apply: maks 2 bersamaan — jawaban D8, 2026-12-04
Accepted scope: semaphore se-proses di miaw-core, maks 2 migrasi bersamaan; instance lain menunggu di `connect` (offline sampai giliran, sekali saja); test: 3 instance migrasi → paling banyak 2 aktif.
History: —

### R9: D3 dibuka ulang — pesan yang gagal ditulis ke DB
Finding: outside voice O4 [P1], pi; MiawClient.ts:4206-4249 (cache dibatasi, trim), :856-865 (`append` backlog diterima), :961-974 (emit hanya dari hasil store)
Plan baseline: D3 approved — catch error `put`, simpan ke cache saja (dedup pakai cache), tetap emit, log rate-limited, `error` sekali per episode, `put` berikutnya coba DB lagi
Runtime evidence: cache #15 membuang pesan lama saat lewat batas (static read) → baris yang gagal ditulis bisa terbuang, lalu re-delivery backlog dianggap baru → emit ganda; setelah restart baris itu hilang
Alasan dibuka ulang: risiko konkret baru (emit ganda + hilang permanen) yang tidak ada di brief D3
Comparison grid:
| Choice | Current (D3) | A Apply | B Keep | C Investigate | D Defer |
|---|---|---|---|---|---|
| Pesan gagal tulis | di cache, bisa ter-evict | di cache **dan** antrean retry ter-pin (tidak di-evict), dedup memeriksa antrean; flush ke DB saat tulis berikutnya berhasil | seperti D3 | uji perilaku `SQLITE_FULL` nyata dulu | seperti D3, TODO |
| Batas antrean | — | maks 10.000 pesan per instance; lewat batas → buang yang tertua + log error (degraded) | — | — | — |
| Test | D3: emit sekali | + evict cache lalu re-delivery → tetap tidak emit ulang; DB pulih → antrean ter-flush, ada setelah restart | D3 | — | D3 |
Question D9:
D9 — Pesan yang gagal disimpan ke SQLite: tahan di antrean retry sampai DB pulih?
Project/branch/task: miaw-core feat/16-sqlite-message-store, D3 dibuka ulang atas temuan outside voice.
ELI10: Di D3 kita setuju: kalau DB gagal, pesan tetap diteruskan dan disimpan di cache memori. Reviewer kedua menemukan celah: cache punya batas dan membuang pesan lama. Kalau pesan yang gagal itu terbuang lalu WhatsApp mengirim ulang (saat reconnect), miaw mengira pesan baru dan meneruskannya dua kali; setelah restart pesan itu hilang dari history. Antrean retry yang tidak ikut terbuang menutup celah itu dan menulis ulang ke DB begitu disk pulih.
Stakes if we pick wrong: disk penuh sesaat = bot menerima pesan ganda dan history bolong permanen.
Recommendation: A because menutup emit ganda dan kehilangan permanen dengan satu struktur kecil berbatas.
Completeness: A=10/10, B=7/10, C=8/10, D=7/10
Pros / cons:
A) Apply: antrean retry ter-pin (recommended)
  ✅ Tidak ada emit ganda walau cache membuang pesan selama DB gagal
  ✅ Pesan tersimpan ke DB begitu disk pulih, jadi tetap ada setelah restart
  ❌ Struktur tambahan + batas 10.000 (lewat batas tetap hilang, dengan log) (human ~4 jam / CC ~20 min)
B) Keep D3
  ✅ Paling sederhana, sudah disetujui
  ✅ Kasus disk penuh jarang
  ❌ Emit ganda dan history bolong saat kasus itu terjadi (human ~0 / CC ~0)
C) Investigate dulu
  ✅ Lihat perilaku `node:sqlite` nyata saat disk penuh (throw? partial?) sebelum mendesain
  ✅ Bisa menemukan bahwa tulis gagal juga terjadi saat baca
  ❌ Keputusan tertunda; D3 berlaku sementara (human ~2 jam / CC ~15 min)
D) Defer (TODO)
  ✅ Scope #16 tetap
  ✅ Bisa digabung dengan pemantauan disk (R3)
  ❌ Celah tetap ada di rilis pertama (human ~0 / CC ~0)
Net: satu antrean kecil berbatas menutup emit ganda dan kehilangan, vs kesederhanaan untuk kasus jarang.
Header: Retry queue
Options:
A) Apply: antrean retry ter-pin (recommended)
Pesan gagal tulis disimpan di antrean retry ter-pin (tidak di-evict, maks 10.000/instance, lewat batas buang tertua + log), dedup memeriksa antrean, flush ke DB saat tulis berhasil. Test evict+re-delivery tidak emit ulang; DB pulih → ada setelah restart. (human ~4 jam / CC ~20 min)
B) Keep D3
D3 tanpa perubahan: cache saja, bisa ter-evict; emit ganda/hilang mungkin saat DB gagal. (human ~0 / CC ~0)
C) Investigate dulu
Uji perilaku node:sqlite nyata saat disk penuh dulu, D3 berlaku sementara. (human ~2 jam / CC ~15 min)
D) Defer (TODO)
D3 di #16, antrean retry dicatat TODO (bisa digabung R3). (human ~0 / CC ~0)

State: approved
Actual answer: A) Apply: antrean retry ter-pin — jawaban D9, 2026-12-04
Accepted scope: D3 + pesan gagal tulis disimpan di antrean retry ter-pin (tidak di-evict, maks 10.000/instance; lewat batas buang tertua + log error), dedup memeriksa antrean, flush ke DB saat tulis berhasil; test evict cache + re-delivery → tidak emit ulang; DB pulih → antrean ter-flush dan pesan ada setelah restart.
History: D3 (approved A: cache saja, tetap emit, log, error sekali, coba lagi) — diperluas oleh D9 karena risiko emit ganda/hilang setelah evict.

### R10: Batas `limit` paging
Finding: outside voice O8 [P2], pi; miaw-api basic-gets.ts:275-296, v2/chats.ts:116-136 (tanpa schema query paging), core cli/commands/get.ts:325-346 (slice setelah fetch), pola clamp `loadMoreMessages` MiawClient.ts:4915-4916
Plan baseline: Remediasi 1 approved — `getChatMessages(jid, { limit, before })` + `nextCursor`; batas tidak diatur
Runtime evidence: static read di atas
Comparison grid:
| Choice | Current | A Apply | B Keep | C Investigate | D Defer |
|---|---|---|---|---|---|
| `limit` di core | tak dibatasi | di-clamp 1..500 di core; `before` tanpa `limit` → 50 | tak dibatasi | — | tak dibatasi |
| API v1/v2 | — | query `limit` integer 1..500 (default 50), `before` string; 400 bila di luar | tanpa validasi | — | tanpa validasi |
| CLI `get messages --limit` | slice setelah fetch | diteruskan ke `getChatMessages` | slice | — | slice |
| Tanpa opsi | isi cache | isi cache (tetap) | isi cache | isi cache | isi cache |
Question D10:
D10 — Batasi `limit` paging history: 1..500, default 50?
Project/branch/task: miaw-core + miaw-api feat/16, paging cursor (Remediasi 1).
ELI10: Paging baru memungkinkan minta pesan lama per halaman. Tanpa batas, satu request `limit=1000000` membaca seluruh 90 hari sekaligus dan membekukan proses untuk semua nomor. Usulan: maksimal 500 per halaman (sama dengan batas cache per chat), default 50, dicek di core dan di API, dan CLI meneruskan `--limit`-nya.
Stakes if we pick wrong: satu request besar membekukan proses miaw-api untuk semua tenant.
Recommendation: A because batas di core melindungi semua pemanggil, dan 500 cocok dengan batas cache yang sudah ada.
Completeness: A=10/10, B=5/10, C=7/10, D=5/10
Pros / cons:
A) Apply: 1..500, default 50 (recommended)
  ✅ Tidak ada request yang bisa membaca seluruh history sekaligus
  ✅ Satu aturan di core berlaku untuk API v1, v2, dan CLI
  ❌ Konsumen yang butuh >500 harus mengikuti `nextCursor` beberapa kali (human ~2 jam / CC ~15 min)
B) Keep: tanpa batas
  ✅ Konsumen bebas memilih ukuran halaman
  ✅ Kode paling sedikit
  ❌ Request besar membekukan proses; tidak ada perlindungan (human ~0 / CC ~0)
C) Investigate dulu
  ✅ Ukur waktu query untuk 500/5000 baris di DB nyata sebelum memilih angka
  ✅ Angka bisa disesuaikan data
  ❌ Paging dibangun tanpa batas sampai diukur (human ~1 jam / CC ~10 min)
D) Defer (TODO)
  ✅ Scope #16 tetap
  ✅ Bisa ditambah setelah ada pemakai nyata
  ❌ Rilis pertama tanpa perlindungan (human ~0 / CC ~0)
Net: halaman berbatas yang aman untuk semua tenant, vs kebebasan ukuran halaman dengan risiko proses beku.
Header: Batas limit
Options:
A) Apply: 1..500, default 50 (recommended)
Core clamp limit 1..500 (before tanpa limit → 50); API v1/v2 query limit integer 1..500 default 50 + before, 400 bila di luar; CLI --limit diteruskan ke getChatMessages; tanpa opsi tetap isi cache. (human ~2 jam / CC ~15 min)
B) Keep: tanpa batas
Paging tanpa batas limit; tanpa validasi API; CLI tetap slice. (human ~0 / CC ~0)
C) Investigate dulu
Ukur waktu query 500/5000 baris di DB nyata dulu, lalu pilih angka. (human ~1 jam / CC ~10 min)
D) Defer (TODO)
Tanpa batas di #16; catat TODO. (human ~0 / CC ~0)

State: approved
Actual answer: A) Apply: 1..500, default 50 — jawaban D10, 2026-12-04
Accepted scope: core clamp `limit` 1..500 (`before` tanpa `limit` → 50); API v1/v2 query `limit` integer 1..500 default 50 + `before` string, 400 bila di luar; CLI `get messages --limit` diteruskan ke `getChatMessages`; tanpa opsi tetap isi cache.
History: —

### R11: TODO — isi celah history otomatis setelah mati listrik (turunan D6)
Finding: D6 (synchronous=NORMAL) — commit sejak checkpoint terakhir bisa hilang saat mati listrik; user bertanya cara recover
Plan baseline: pemulihan manual via Load Older + data di Mongo backend (D6 accepted scope)
Runtime evidence: `loadMoreMessages` sudah ada (#6), dedup via `put`
What: setelah start, deteksi celah (mis. ts pesan terakhir di DB jauh lebih lama dari waktu mati) dan otomatis panggil Load Older per chat aktif.
Why: history miaw lengkap tanpa tindakan manual setelah mati listrik.
Pros: tidak ada celah yang perlu diisi manual. Cons: heuristik deteksi celah rapuh; Load Older massal ke HP saat start bisa memicu rate limit WhatsApp; kasusnya jarang (mati listrik host) dan data ada di Mongo.
Context: D6 di plan-review.md; titik mulai `loadMoreMessages` MiawClient.ts.
Depends on: #16 dirilis dengan mode sqlite.
Question D12:
D12 — Catat TODO untuk isi celah history otomatis setelah mati listrik?
Project/branch/task: miaw-core feat/16, turunan D6.
ELI10: Dengan pilihan D6, mati listrik bisa menghapus beberapa detik pesan terakhir dari history miaw (bukan dari backend). Sekarang pemulihannya manual lewat Load Older. Fitur otomatis harus menebak ada celah lalu meminta pesan lama ke HP untuk banyak chat sekaligus, yang berisiko kena batas WhatsApp, untuk kasus yang jarang.
Stakes if we pick wrong: mencatat TODO yang tidak akan dikerjakan = kebisingan; membangunnya sekarang = risiko rate limit untuk kasus langka.
Recommendation: B because kasusnya jarang, data tetap ada di Mongo, Load Older manual sudah cukup, dan versi otomatis membawa risiko rate limit.
Note: options differ in kind, not coverage — no completeness score.
Pros / cons:
A) Tambah ke TODOS.md
  ✅ Ide tidak hilang kalau kelak dibutuhkan
  ✅ Konteks (D6, risiko rate limit) tercatat untuk pengerja berikutnya
  ❌ Membuat file TODOS.md baru di repo untuk item yang kemungkinan tidak dikerjakan (human ~10 min / CC ~2 min)
B) Skip (recommended)
  ✅ Tidak menambah backlog untuk kasus langka yang sudah punya jalur manual
  ✅ Menghindari fitur yang bisa memicu rate limit WhatsApp
  ❌ Kalau mati listrik sering terjadi, tidak ada pengingat tertulis (human ~0 / CC ~0)
C) Bangun sekarang di PR ini
  ✅ History otomatis lengkap setelah mati listrik
  ✅ Tidak ada langkah manual
  ❌ Scope #16 membesar; heuristik rapuh; risiko rate limit Load Older massal (human ~2 hari / CC ~1 jam)
Net: catatan untuk kasus langka vs backlog bersih vs fitur berisiko sekarang.
Header: TODO celah
Options:
A) Tambah ke TODOS.md
Buat TODOS.md dengan item isi celah otomatis (What/Why/Pros/Cons/Context/Depends). (human ~10 min / CC ~2 min)
B) Skip (recommended)
Tidak dicatat; pemulihan tetap manual via Load Older + Mongo (D6). (human ~0 / CC ~0)
C) Bangun sekarang di PR ini
Deteksi celah saat start + Load Older otomatis per chat aktif, masuk scope #16. (human ~2 hari / CC ~1 jam)

State: approved
Actual answer: B) Skip — jawaban D12, 2026-12-04
Accepted scope: tidak ada; pemulihan tetap manual via Load Older + Mongo backend (D6). Tidak membuat TODOS.md.
History: —

Approval readiness: PASS — R1 (D2), R2 (D3), R3 (D11), R4 (D4), R5 (D5), R6 (D6), R7 (D7), R8 (D8),
R9 (D9), R10 (D10), R11 (D12); semua `State: approved` dengan actual answer 2026-12-04. Struktur: D1 (Scope record).
Disposisi tanpa pertanyaan (O1–O3a, O5–O7, O9; Section 2 #2–3; Section 4 #3) = required proof dari kontrak yang sudah disetujui.

## Reality rows

| premise | claim | receipt | verdict |
|---|---|---|---|
| P1 | Baileys `getMessage` tidak dipasang | `MiawClient.ts:438` (opsi `makeWASocket` tanpa `getMessage`; grep kosong) | true |
| P2 | Lookup quote/edit/delete/react di miaw-api memindai chat | `../miaw-api/src/routes/messaging.ts:33`, `v2/messaging-mutations.ts:72` | true |
| P3 | `@types/node` masih ^20 | `package.json:61` | true |
| P4 | CLI `get messages --limit` slice setelah fetch | `src/cli/commands/get.ts:346-348` | true |
| P5 | Batas cache #15 ada sebagai opsi | `src/types/index.ts:81,88` | true |
| P6 | dev-mis Node v22.21.0 | exe proses miaw-api (sesi T1) | true |
| P7 | PROD Node ≥22.13 | belum dicek (T16) | unverified |

unverified=1

REALITY: premise-table pass 6/7 terverifikasi, PROD Node unverified (dicek sebelum T16) package.json:61
REALITY: already-done pass `git log origin/main --since=2026-11-01 --grep sqlite --grep 'message store'` kosong src/client/MiawClient.ts:438
REALITY: surface-check pass PATCH `/instances/:id` ada, CLI `--limit` ada; env `MESSAGE_STORE`/`MESSAGE_RETENTION_DAYS` baru (dibuat di T7/T10) src/cli/commands/get.ts:346
REALITY: binding-decisions finding body issue #16 masih menyebut blob proto, rename `.migrated`, hapus DB saat `DELETE /instances/:id`; semuanya ditimpa Decisions log → sinkronkan di T13; todo T9 juga masih "rename `.migrated`" tasks/todo-16.md:17
REALITY: numbers pass batas 500/10.000 [measured: src/types/index.ts:81,88]; ±75–100 MB/hari [estimated: tasks/plan-16.md:260]; file ±150 MB [estimated: AC teknis 4 issue #16, tasks/todo-16.md:22]; jumlah `it` suite #15 [measured: sesi eng review] tasks/plan-review-1.md:233
REALITY: deferred-asks finding issue In-scope "hapus messages.db saat hapus instance" & AC teknis 4/6 (rename, DELETE) tidak dikerjakan — alasan Remediasi 11 dan 7 (sesi dipertahankan; file asli untuk rollback); AC diperbarui di T13 tasks/plan-16.md:191
REALITY: pr-count pass tanpa `.gstack/ship-policy.json` → default; plan = 2 PR (core, api; repo berbeda) tanpa tambahan tasks/todo-16.md:27

## NOT in scope

- Store kontak/chat/label ke SQLite — Out scope issue #16; tetap di memori.
- Payload protobuf — diganti JSON compact (keputusan user); optimasi terpisah.
- Isi celah history otomatis setelah mati listrik — D12 Skip; pemulihan manual Load Older + Mongo.
- Alert sisa disk host — dipindah ke maxchat-id/infra#12 (D11).
- Ekstraksi schema respons instance bersama di miaw-api — refactor di luar scope (O7).
- Hapus DB saat `deleteInstance` — perilaku sesi sekarang dipertahankan (Remediasi 11).

## What already exists

- `src/utils/message-store.ts` (#15) — reader/serializer JSON: dipakai ulang oleh `MemoryMessageStore`;
  reader migrasi dibangun baru (async resumable, O3a) karena versi sinkron tak bisa yield.
- Batas + trim + hold #15 di `MiawClient.ts:4103-4250` — dipindah apa adanya jadi `MemoryMessageStore` (D5),
  juga dipakai sebagai hot cache Sqlite (D1 susunan A).
- `loadMoreMessages` (#6) + `mayBelongToChat` — dipakai ulang untuk anchor (Remediasi 5).
- Pola `syncFullHistory` di `InstanceManager.createClient` — dipakai ulang untuk `messageRetentionDays`.
- Fallback quote miaw-api #15 — tetap untuk pesan di luar retensi.

## Diagrams

```
connect()
  ├─ mode memory: loadMessagesFromFile() ─────────────────────────┐
  └─ mode sqlite: SqliteMessageStore.open()                       │
        ├─ mkdir, pragma WAL/NORMAL, schema/user_version          │
        ├─ gagal → MessageStoreUnavailableError → disconnected    │
        │          (tanpa scheduleReconnect)                      │
        ├─ migrasi? (meta.migrated_json ≠ size+mtime)             │
        │    semaphore(2) → messages.json → .untrimmed            │
        │    per 5000: BEGIN … put … progress … COMMIT, yield     │
        └─ warm cache (≤500/chat, ≤10.000 total) ─────────────────┤
                                                                  ▼
                                                       makeWASocket()
messages.upsert → put(): DB ON CONFLICT → cache
   ├─ inserted/upgraded → emit('message')
   ├─ duplicate → diam
   └─ DB throw → cache + antrean retry ter-pin (≤10.000) → emit, flush saat pulih
timer 1 jam: prune(ts < cutoff) per 5000 → incremental_vacuum (ditahan saat migrating)
disconnect(): DB tetap buka · dispose(): close · clearSession(): close+unlink db/-wal/-shm
```

Diagram inline di kode: `SqliteMessageStore` (state open/migrating/closed/destroyed) dan alur `put` + antrean retry.

## Failure modes

| Jalur | Kegagalan PROD | Test | Error handling | Terlihat user? |
|---|---|---|---|---|
| open | DB korup / izin | sqlite-lifecycle | UnavailableError, `MESSAGE_STORE_UNAVAILABLE` | ya (event `error`, state) |
| open | Node <22.13 | sqlite-lifecycle | ctor throw | ya (create gagal) |
| migrasi | crash di tengah | sqlite-migration resume | progress per batch | tidak perlu (lanjut) |
| migrasi | banyak instance besar | semaphore test 3→2 | D8 | lambat, bukan diam |
| put | disk penuh | message-store D3 | cache + antrean + `MESSAGE_STORE_WRITE_FAILED` | log/error sekali |
| put | antrean >10.000 | D9 test | buang tertua + log | log (pesan tertua hilang dari history miaw, ada di Mongo) |
| prune | chunk lama | — (soak T11) | chunk 5000 + setImmediate | tidak |
| mati listrik | commit hilang | crash kill (T11, proses saja) | D6 terima; Load Older manual | tidak (diterima, D6/D12) |
| clearSession saat update | tulis ke DB tertutup | clear-session extend | no-op + epoch guard | tidak perlu |

Critical gaps: 0 (setiap jalur diam punya test atau handling).

## Worktree parallelization strategy

| Step | Modules touched | Depends on |
|---|---|---|
| T5 refactor MemoryMessageStore | `src/utils/`, `src/client/`, `tests/unit/` | — |
| T6 SqliteMessageStore + kontrak | `src/utils/`, `tests/unit/` | T5 (interface) |
| T7 wiring + flag | `src/client/`, `src/types/` | T5, T6 |
| T8 retensi | `src/utils/`, `src/client/` | T6 |
| T9 migrasi | `src/utils/` | T6 |
| T10 miaw-api | `../miaw-api/src/` | T7 (API core) |

Lane A: T5 → T6 → T7 → T8/T9 (shared `src/utils/`, `src/client/`). Lane B: T10 setelah API publik T7 stabil.
Execution order: A sampai T7; lalu T10 paralel dengan T8 + T9 (repo berbeda). Conflict flags: T8/T9 sama-sama di `src/utils/` → berurutan.

## Implementation Tasks
Synthesized from this review's findings. Each task derives from a specific
finding above. Run with Claude Code or Codex; checkbox as you ship.
Estimasi: rasio human÷CC features ~30x, tests ~50x, architecture ~5x.

- [ ] **T1 (P1, human: ~1d / CC: ~45min)** — core — Refactor murni `MessageStore` + `MemoryMessageStore`
  - Surfaced by: R5/D5, O9 (9 file test field privat)
  - Files: `src/utils/memory-message-store.ts`, `src/client/MiawClient.ts`, 9 file test
  - Verify: 7 suite #15 hijau, `expect` tidak berubah
- [ ] **T2 (P1, human: ~2h / CC: ~10min)** — core — `newest/oldest` urut (ts,seq) kedua mode (commit sendiri)
  - Surfaced by: R4/D4, Section 2 #1
  - Files: store, `tests/unit/chat-management.test.ts`
  - Verify: test pesan lebih tua masuk belakangan
- [ ] **T3 (P1, human: ~3d / CC: ~1.5h)** — core — `SqliteMessageStore` + suite kontrak bersama, `chat_counts` trigger, index `(ts)`, WAL/NORMAL
  - Surfaced by: R6/D6, R7/D7, Section 4 #3, Section 3 GAP
  - Files: `src/utils/sqlite-message-store.ts`, `tests/unit/sqlite-message-store.test.ts`
  - Verify: kontrak hijau di dua implementasi
- [ ] **T4 (P1, human: ~1d / CC: ~30min)** — core — DB gagal tulis: cache + antrean ter-pin + kode error
  - Surfaced by: R2/D3, R9/D9, R3/D11
  - Files: sqlite store, `tests/unit/message-store.test.ts`
  - Verify: emit sekali; evict+re-delivery tanpa emit ulang; pulih → ada setelah restart
- [ ] **T5 (P1, human: ~2d / CC: ~1h)** — core — Migrasi union per batch, reader async resumable, semaphore 2
  - Surfaced by: R1/D2, R8/D8, O1, O3a
  - Files: `src/utils/`, `tests/unit/sqlite-migration.test.ts`
  - Verify: resume, file berubah, destroy di tengah, 3 instance → ≤2 aktif, lag p99 < 100 ms
- [ ] **T6 (P1, human: ~1d / CC: ~30min)** — core — Paging `limit` 1..500/`before`/`nextCursor` + CLI `--limit`
  - Surfaced by: R10/D10
  - Files: `MiawClient.ts`, `src/cli/commands/get.ts`
  - Verify: cursor stabil ≥3 pesan per detik; clamp
- [ ] **T7 (P1, human: ~1d / CC: ~30min)** — core — Lifecycle (O2), warm cache (O5), salinan `getStoredMessage` (O6), validasi `setMessageRetentionDays`
  - Surfaced by: outside voice O2/O5/O6, Section 2 #2
  - Files: `MiawClient.ts`, `tests/unit/sqlite-lifecycle.test.ts`, `clear-session.test.ts`
  - Verify: test lifecycle + restart tanpa history sync
- [ ] **T8 (P1, human: ~2d / CC: ~1h)** — miaw-api — retensi create/PATCH/v2 runtime, 4 schema respons, paging route, `getStoredMessage` di 3 route
  - Surfaced by: O7, R10/D10, Section 1 #3
  - Files: `../miaw-api/src/{services,routes,schemas,types}`
  - Verify: `pnpm test` + test schema↔type
- [ ] **T9 (P2, human: ~2h / CC: ~10min)** — docs — sinkronkan body/AC issue #16 dengan Decisions log
  - Surfaced by: REALITY binding-decisions, deferred-asks
  - Files: issue #16 (T13 todo)
  - Verify: AC teknis 4/6 tidak lagi menyebut rename/DELETE

## Unresolved decisions

Tidak ada.

## Completion summary

- Step 0: Scope Challenge — scope accepted as-is
- Reality rows: 7/7 applicable rows emitted (`PLAN_REALITY` line), 1 unverified premise
- Architecture Review: 4 issues found
- Code Quality Review: 3 issues found
- Test Review: diagram produced, 20 gaps identified
- Performance Review: 4 issues found
- NOT in scope: written
- What already exists: written
- TODOS.md updates: 1 item proposed to user (D12, skipped)
- Failure modes: 0 critical gaps flagged
- Unresolved decisions: 0 in this review
- Outside voice: pi / openai-codex, completed (pass 1 + pass 2)
- Parallelization: 2 lanes, 1 parallel / 1 sequential
- Lake Score: 8/10

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | — |
| Outside Review | pi / openai-codex (`pi-review --plan`, eng phase) | Independent 2nd opinion | 1 | completed | issues_found: pass 2 = 9 temuan (O1–O9), semua didisposisi/diputuskan |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 1 | ISSUES OPEN | 31 issues, 0 critical gaps |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |

**OUTSIDE COVERAGE:** pi (outside_provider pi-codex), phase plan-review, completed, commit `1760e07`; pass 1 (pi-review sebelum eng review) diremediasi di plan-16.md "Remediasi T4", tidak tercatat di log.
**VERDICT:** Eng Review ISSUES OPEN = 31 temuan terpetakan ke Implementation Tasks T1–T9, semua keputusan approved (R1–R11); eng review required (status log bukan `clean`).
NO UNRESOLVED DECISIONS
