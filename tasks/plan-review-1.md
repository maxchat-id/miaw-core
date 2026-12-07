# Eng review — Issue #16 plan (bagian 1: Section 1–4, ledger R1–R7)

Lanjutan & report: [plan-review.md](plan-review.md). Target: [plan-16.md](plan-16.md).

## Scope Challenge findings

1. [INFORMATIONAL] (confidence: 8/10) plan-16.md Gate #2 — `node:sqlite` di lini Node 22 berstatus
   "Active development" (Node 26: 1.2 RC); opsi busy `timeout` baru sejak 22.16; tidak ada helper
   transaksi. dev-mis v22.21.0 memenuhi. Reviewer: Claude (WebSearch). Disposisi: dicatat; tidak
   mengubah keputusan driver (user sudah memutuskan), risiko ditangani oleh flag default `memory`.

## Section 1 — Architecture findings

1. [CRITICAL] (confidence: 8/10) plan-16.md:166-167 — "impor **union** … dalam satu transaksi, reader yield
   tiap chunk (`setImmediate`)". `node:sqlite` = satu koneksi per DB; selama yield, tulisan lain ke
   koneksi yang sama (prune timer, `clearSession`→`destroy`, `dispose`) masuk/menutup transaksi migrasi
   yang masih terbuka. Kode sekarang memuat store sebelum socket dibuat (`MiawClient.ts:415` load,
   `:438` `makeWASocket`), jadi upsert live belum ada — tapi invarian itu tidak tertulis. → R1.
2. [CRITICAL] (confidence: 8/10) plan-16.md Remediasi 4/Temuan 4 — `put` ke DB bisa gagal (disk penuh
   `SQLITE_FULL`, file korup setelah open). Plan tidak menyebut perilakunya; di jalur upsert
   (`MiawClient.ts:961` `storeMessage` → `isNew` → `emit("message")`) exception = pesan hilang dari
   event `message` untuk bot. → R2.
3. [INFORMATIONAL] (confidence: 7/10) design-twice — dua bentuk dibandingkan di D1; dipilih A.
   Red flag "hand-synced list": `messageRetentionDays` harus ditambah di 4 tempat miaw-api (schema
   create, schema update, `InstanceClientOptions`, `InstanceState`) + core `RuntimeOptions`. Pola
   ini sudah ada untuk `syncFullHistory`; fix: test schema↔type di miaw-api yang membuat instance
   dengan field itu dan membaca PATCH response. Masuk test plan, bukan keputusan baru.
4. [INFORMATIONAL] (confidence: 7/10) Hot cache dimiliki `SqliteMessageStore` (state satu pemilik) —
   tidak ada split ownership di susunan A.

## Decision ledger

### R1: Migrasi — batas transaksi dan siapa boleh menulis selama migrasi
Finding: Section 1 #1, CRITICAL, 8/10, plan-16.md:166-167, MiawClient.ts:415/438, reviewer Claude
Plan baseline: Remediasi 7 — satu transaksi untuk seluruh union, yield tiap chunk (belum disetujui sebagai mekanisme; disetujui implisit sebagai remediasi pi)
Runtime evidence: load store sebelum `makeWASocket` (static read); `node:sqlite` tanpa helper transaksi, satu koneksi (WebSearch, docs)
Comparison grid:
| Choice | Current | A | B |
|---|---|---|---|
| Batas transaksi migrasi | satu txn + yield | satu txn per batch (5000 pesan) + `meta.migration_progress` (offset file); resume dari progress | satu txn tanpa yield (blok event loop selama migrasi) |
| Penulis lain selama migrasi | tak diatur | store berstatus `migrating`: prune timer belum mulai; `destroy/close` menunggu batch berjalan selesai lalu berhenti; `connect` await migrasi sebelum `makeWASocket` (invarian tertulis + test) | sama dengan A secara otomatis (tidak ada yield) |
| AC event-loop lag (Remediasi 14) | p99 <100 ms | tetap | **dilanggar** (file 150 MB = detik-an blok) |
| Gagal di tengah | rollback semua | batch yang sudah commit tetap; resume dari progress (dedup aman) | rollback semua |
Question D2:
D2 — Migrasi JSON→SQLite: satu transaksi besar dengan yield, atau transaksi per batch?
Project/branch/task: miaw-core feat/16-sqlite-message-store, plan #16 Remediasi 7.
ELI10: Saat pertama pindah ke SQLite, pesan dari messages.json (bisa 150 MB) diimpor. Plan bilang "satu transaksi, tapi istirahat tiap chunk supaya server tidak macet". Masalahnya SQLite di Node hanya punya satu sambungan per file: selama istirahat, hal lain (hapus pesan lama, logout) bisa ikut masuk atau menutup transaksi yang masih setengah jalan. Pilihan: impor per batch kecil yang masing-masing selesai sendiri dan bisa dilanjutkan, atau satu transaksi tanpa istirahat.
Stakes if we pick wrong: logout/dispose di tengah migrasi bisa meninggalkan DB terkunci/setengah terisi, atau server macet beberapa detik untuk semua nomor di proses itu.
Recommendation: A because satu-satunya opsi yang memenuhi AC event-loop lag sekaligus aman terhadap logout di tengah migrasi.
Completeness: A=10/10, B=6/10
Pros / cons:
A) Transaksi per batch + progress (recommended)
  ✅ Event loop tidak terblokir; nomor lain di proses yang sama tetap jalan selama migrasi
  ✅ Gagal/restart di tengah melanjutkan dari progress, tidak mulai dari nol
  ❌ Perlu tabel/kunci `meta` progress dan status `migrating` + test resume (human ~1 hari / CC ~30 min)
B) Satu transaksi tanpa yield
  ✅ Paling sederhana: gagal = rollback total, tidak ada status setengah
  ✅ Tidak ada penulis lain yang bisa menyela karena event loop tidak pernah dilepas
  ❌ Memblokir event loop seluruh proses miaw-api selama migrasi file besar; melanggar Remediasi 14 (human ~2 jam / CC ~10 min)
Net: sedikit kode ekstra untuk migrasi yang bisa dilanjutkan dan tidak membekukan proses, vs kesederhanaan dengan harga server macet.
Header: Migrasi txn
Options:
A) Per batch + progress (recommended)
Transaksi per 5000 pesan + meta.migration_progress, resume dari progress; status `migrating` menahan prune; destroy/close menunggu batch berjalan; connect await migrasi sebelum makeWASocket (invarian + test). Memenuhi AC lag p99 <100 ms. (human ~1 hari / CC ~30 min)
B) Satu transaksi, tanpa yield
Seluruh union dalam satu transaksi sinkron; gagal = rollback total. Memblokir event loop selama migrasi; melanggar AC lag Remediasi 14. (human ~2 jam / CC ~10 min)

State: approved
Actual answer: A) Per batch + progress — jawaban D2, 2026-12-04
Accepted scope: migrasi union dengan transaksi per 5000 pesan + `meta.migration_progress` (posisi per file), resume dari progress; status `migrating` menahan prune timer; `destroy`/`close` menunggu batch berjalan lalu berhenti; `connect` await migrasi sebelum `makeWASocket` (invarian tertulis + test); AC lag p99 <100 ms tetap.
History: —

### R2: Perilaku saat tulis ke DB gagal (disk penuh, I/O error)
Finding: Section 1 #2, CRITICAL, 8/10, plan-16.md Temuan 4 + MiawClient.ts:961, reviewer Claude
Plan baseline: tidak diatur (original proposal: `put` ke DB, hasil dari `changes()`)
Runtime evidence: jalur upsert sinkron `storeMessage` → `isNew` → `emit("message")` (static read); perilaku `node:sqlite` saat `SQLITE_FULL` = throw (unknown sampai dites)
Comparison grid:
| Choice | Current | A | B |
|---|---|---|---|
| `put` saat DB throw | tak diatur (exception naik → pesan tidak di-emit) | catch: simpan ke cache saja, dedup pakai cache, emit `message` seperti biasa; log error (rate-limited); emit `error` sekali per episode; `put` berikutnya coba DB lagi | biarkan throw; upsert handler menangkap dan log, pesan tidak di-emit |
| Test | — | test: DB dibuat gagal (file read-only / stub) → `message` tetap ter-emit satu kali, error ter-log | test: error ter-log |
Question D3:
D3 — Kalau simpan ke SQLite gagal (disk penuh), pesan tetap diteruskan ke bot atau tidak?
Project/branch/task: miaw-core feat/16-sqlite-message-store, plan #16.
ELI10: Setiap pesan masuk disimpan dulu, lalu diteruskan ke bot/webhook. Kalau disk penuh, penyimpanan ke SQLite gagal. Plan belum bilang apa yang terjadi. Kalau dibiarkan error, pesan itu tidak sampai ke bot sama sekali. Pilihan: tetap teruskan pesan dan simpan di memori sementara, atau biarkan gagal.
Stakes if we pick wrong: disk penuh di server = semua nomor di server itu diam-diam berhenti meneruskan pesan masuk ke backend.
Recommendation: A because menyimpan riwayat lebih tidak penting daripada meneruskan pesan; gagal DB tidak boleh mematikan alur utama.
Completeness: A=10/10, B=5/10
Pros / cons:
A) Fallback ke cache, tetap emit (recommended)
  ✅ Pesan masuk tetap sampai ke bot/webhook walau disk penuh atau DB bermasalah
  ✅ Error terlihat jelas (log + event `error` sekali) tanpa banjir log per pesan
  ❌ Pesan selama episode gagal hanya ada di cache, hilang dari history setelah restart (human ~3 jam / CC ~15 min)
B) Biarkan throw, hanya log
  ✅ Kode paling sedikit; kegagalan tidak disamarkan
  ✅ Tidak ada state "setengah tersimpan" antara cache dan DB
  ❌ Pesan tidak di-emit sama sekali selama DB gagal: bot/backend kehilangan pesan masuk (human ~30 min / CC ~5 min)
Net: alur pesan tetap hidup dengan history bolong sementara, vs kesederhanaan dengan harga pesan hilang.
Header: DB gagal
Options:
A) Fallback cache, tetap emit (recommended)
Catch error put: simpan ke cache saja (dedup pakai cache), emit `message` seperti biasa, log rate-limited, emit `error` sekali per episode, put berikutnya coba DB lagi. Test: DB gagal → message ter-emit sekali. (human ~3 jam / CC ~15 min)
B) Biarkan throw, hanya log
Exception naik ke upsert handler, di-log, pesan tidak di-emit selama DB gagal. Test: error ter-log. (human ~30 min / CC ~5 min)

State: approved
Actual answer: A) Fallback cache, tetap emit — jawaban D3, 2026-12-04 ("setuju opsi A, dan agar tidak membuat aplikasi mati, mungkin ada semacam pemantau terkait kondisi disk, signoz barangkali")
Accepted scope: catch error `put`: simpan ke cache saja (dedup pakai cache), emit `message` seperti biasa, log rate-limited, emit `error` sekali per episode, `put` berikutnya coba DB lagi; test DB gagal → `message` ter-emit sekali. Pemantauan disk/SigNoz = pilihan terpisah R3 (belum disetujui).
History: —

### R3: Pemantauan kondisi disk / kegagalan store (usulan user di D3)
Finding: turunan R2/D3; user: "mungkin ada semacam pemantau terkait kondisi disk, signoz barangkali"
Plan baseline: tidak ada
Runtime evidence: miaw-api tidak punya OTel/SigNoz (grep `signoz|otel|opentelemetry` di src + package.json: kosong); `client.on('error')` sudah di-log dengan instanceId + webhook `error` (`InstanceManager.ts:532-535`); D3 sudah emit `error` sekali per episode
Comparison grid:
| Choice | Current | A | B | C |
|---|---|---|---|---|
| Kode di PR #16 | error D3 tanpa kode tetap | error D3 membawa `code: "MESSAGE_STORE_WRITE_FAILED"` (dan `MESSAGE_STORE_UNAVAILABLE` untuk gagal buka); miaw-api me-log `code` sebagai field terstruktur | tidak ada | tidak ada |
| Alert disk host (SigNoz/infra) | tidak ada | TODO ops (di luar repo) | TODO ops | tidak ada |
Question D11:
D11 — Pemantauan disk/kegagalan store: kait kode error sekarang + alert disk sebagai TODO ops?
Project/branch/task: miaw-core + miaw-api feat/16, usulan Anda di D3.
ELI10: miaw-api belum punya SigNoz/OpenTelemetry, tapi sudah menulis log dan mengirim webhook `error` setiap kali miaw-core melapor error. Kalau error DB gagal-tulis membawa kode tetap, alat pemantau apa pun (SigNoz dari log, atau backend dari webhook) bisa membuat alert tanpa menebak isi pesan. Alert sisa disk di host adalah pekerjaan infra di luar repo, jadi dicatat sebagai TODO.
Stakes if we pick wrong: tanpa kode tetap, disk penuh hanya terlihat sebagai teks error biasa dan mudah terlewat sampai history bolong.
Recommendation: A because kodenya hanya beberapa baris di jalur yang sudah dibangun D3, dan membuat alert mungkin tanpa memasang SigNoz di PR ini.
Completeness: A=9/10, B=7/10, C=4/10
Pros / cons:
A) Kode error sekarang + TODO alert disk (recommended)
  ✅ Error store punya kode tetap yang bisa difilter di log dan webhook
  ✅ Tidak menambah dependensi; SigNoz bisa dipasang kemudian dan langsung memakai kodenya
  ❌ Alert disk di host belum ada sampai TODO ops dikerjakan (human ~1 jam / CC ~10 min)
B) TODO saja
  ✅ Scope #16 tidak bertambah
  ✅ Semua pemantauan dirancang sekaligus nanti
  ❌ Error store tanpa kode tetap sampai TODO dikerjakan (human ~0 / CC ~0)
C) Skip
  ✅ Tidak ada pekerjaan tambahan
  ✅ Log error yang sudah ada tetap jalan
  ❌ Disk penuh hanya terlihat dari teks log; tidak ada rencana alert (human ~0 / CC ~0)
Net: beberapa baris sekarang agar alert bisa dibuat kapan pun, vs menunda semuanya.
Header: Pemantauan
Options:
A) Kode error sekarang + TODO alert disk (recommended)
Error D3 membawa code MESSAGE_STORE_WRITE_FAILED (dan MESSAGE_STORE_UNAVAILABLE untuk gagal buka), miaw-api log `code` terstruktur; alert sisa disk host (SigNoz/infra) ditulis sebagai TODO ops. (human ~1 jam / CC ~10 min)
B) TODO saja
Tidak ada perubahan kode; TODO mencakup kode error + alert disk. (human ~0 / CC ~0)
C) Skip
Tidak ada kode, tidak ada TODO. (human ~0 / CC ~0)

State: approved
Actual answer: A) Kode error sekarang, dengan perubahan: alert sisa disk dibuat sebagai issue di repo infra, bukan TODO — jawaban D11, 2026-12-04 ("kalau error atau gagal memang setuju opsi A, tapi kalau alert sisa, buat issue di repo infra")
Accepted scope: error store membawa `code` tetap `MESSAGE_STORE_WRITE_FAILED` (tulis gagal, D3/D9) dan `MESSAGE_STORE_UNAVAILABLE` (gagal buka); miaw-api me-log `code` sebagai field terstruktur. Alert sisa disk host: https://github.com/maxchat-id/infra/issues/12 (dibuat 2026-12-04).
History: —

## Section 2 — Code quality findings

1. [INFORMATIONAL] (confidence: 8/10) MiawClient.ts:5380-5381 — `const msgs = this.messagesStore.get(jid);
   const last = msgs && msgs.length > 0 ? msgs[msgs.length - 1] : undefined;` memakai urutan
   kedatangan; bucket hanya di-`push` (tidak ada `unshift`/`sort` di MiawClient), jadi setelah Load
   Older (#6) elemen terakhir bisa pesan lama → archive/markRead/clear memakai "last message" yang
   salah (bug yang sudah ada). Plan T3 menulis `newest(chat)` "(ts, lalu rowid)" tanpa menyebut
   bahwa ini mengubah perilaku, dan untuk mode memory tidak ditentukan. → R4.
2. [INFORMATIONAL] (confidence: 7/10) plan-16.md `setMessageRetentionDays(n)` — validasi tidak disebut.
   Bagian wajib dari kontrak yang sudah disetujui (retensi bisa diatur, `0` = off): setter core
   menolak non-integer/negatif (`{success:false}`), schema API `integer ≥ 0`. Required proof, bukan
   pilihan baru.
3. [INFORMATIONAL] (confidence: 6/10) kolom `placeholder` disimpan saat `put` dari `isPlaceholder()`;
   aturan placeholder adalah allowlist yang bisa berubah (learning
   transient-stub-allowlist-not-any-stubtype). Baris lama memakai nilai lama. Medium confidence,
   verify: dampak hanya pada pesan stub lama; tidak butuh keputusan — catat di komentar kode.

### R4: Arti "pesan terakhir" untuk chatModify (`getLastMessages`)
Finding: Section 2 #1, INFORMATIONAL, 8/10, MiawClient.ts:5380, reviewer Claude
Plan baseline: T3 tabel baris 5380 → `newest(chat)` "(ts, lalu rowid)" (mode memory tidak ditentukan; tidak disetujui eksplisit)
Runtime evidence: memory = elemen terakhir array (urutan kedatangan); bucket hanya push (grep `unshift|sort|reverse` di MiawClient.ts: tidak ada); test `tests/unit/chat-management.test.ts:47`
Comparison grid:
| Choice | Current | A | B |
|---|---|---|---|
| `newest(chat)` mode memory | elemen terakhir array | pesan dengan (ts, seq) terbesar | elemen terakhir array (tidak berubah) |
| `newest(chat)` mode sqlite | — | (ts, seq) terbesar | (ts, seq) terbesar |
| Test | chat-management.test.ts:47 | tambah kasus: setelah pesan lebih tua masuk belakangan, archive tetap memakai pesan terbaru (kedua mode) | test sqlite saja |
Question D4:
D4 — "Pesan terakhir" untuk archive/markRead: urut waktu di kedua mode, atau biarkan mode memory apa adanya?
Project/branch/task: miaw-core feat/16-sqlite-message-store, plan #16 tabel T3 baris 5380.
ELI10: Archive, tandai dibaca, dan hapus chat di WhatsApp butuh "pesan terakhir" chat itu. Sekarang miaw mengambil pesan yang paling akhir *masuk ke store*, bukan yang paling baru waktunya. Setelah Load Older, yang paling akhir masuk justru pesan lama, jadi archive bisa memakai pesan yang salah. Plan SQLite memakai urutan waktu; pertanyaannya apakah mode memory ikut diperbaiki supaya dua mode sama.
Stakes if we pick wrong: dua mode memberi hasil archive/markRead berbeda, atau bug lama tetap ada di mode memory yang jadi default.
Recommendation: A because dua mode harus bersemantik sama (prinsip yang sudah disetujui di paging) dan perbaikannya kecil.
Completeness: A=10/10, B=7/10
Pros / cons:
A) Urut (ts, seq) di kedua mode (recommended)
  ✅ Archive/markRead/clear memakai pesan yang benar-benar terbaru, juga setelah Load Older
  ✅ Mode memory dan sqlite berperilaku sama; satu test berlaku untuk keduanya
  ❌ Mengubah perilaku mode memory yang sekarang default (kecil, tapi perubahan) (human ~1 jam / CC ~10 min)
B) Memory tetap elemen terakhir
  ✅ Nol perubahan di mode memory; kode #15 tidak tersentuh untuk ini
  ✅ Lebih sedikit test yang perlu disesuaikan
  ❌ Bug lama tetap di mode default, dan dua mode memberi jawaban berbeda (human ~20 min / CC ~5 min)
Net: perbaiki bug kecil sekaligus menyamakan dua mode, vs nol sentuhan pada mode default.
Header: Last message
Options:
A) Urut (ts, seq) di kedua mode (recommended)
`newest(chat)` = pesan dengan (ts, seq) terbesar di memory dan sqlite; test baru di chat-management: pesan lebih tua masuk belakangan → archive tetap pakai yang terbaru, untuk kedua mode. (human ~1 jam / CC ~10 min)
B) Memory tetap elemen terakhir
Mode memory tidak berubah (elemen terakhir array); hanya sqlite pakai (ts, seq). Test sqlite saja. (human ~20 min / CC ~5 min)

State: approved
Actual answer: A) Urut (ts, seq) di kedua mode — jawaban D4, 2026-12-04
Accepted scope: `newest(chat)` = pesan dengan (ts, seq) terbesar di mode memory dan sqlite; test baru di chat-management.test.ts: pesan lebih tua masuk belakangan → archive tetap memakai yang terbaru, untuk kedua mode.
History: —

## Section 3 — Test review

Framework: Jest (`npm test`, `NODE_OPTIONS=--experimental-vm-modules`); miaw-api: `pnpm test`
(`test/unit/{routes,services,...}`). Suite #15 yang terkait: message-store (22 it), message-store-limits
(42), message-store-persistence (37), load-older (28), history-sync (5), clear-session (7),
chat-management (14).

```
CODE PATHS (proposed)                                   USER FLOWS
[+] SqliteMessageStore (baru)                           [+] Bot menerima pesan masuk
  ├── open(): mkdir, pragma WAL/NORMAL     [GAP]          ├── [★★★ TESTED] dedup + emit sekali — message-store.test.ts:317
  │   ├── Node <22.13 → ctor throw         [GAP]          ├── [GAP] dedup setelah keluar cache (sqlite)
  │   └── DB korup → UnavailableError,     [GAP]          └── [GAP] disk penuh → tetap emit sekali (D3)
  │       tanpa reconnect                               [+] Load Older lalu baca ulang
  ├── put: insert/upgrade/duplicate        [GAP]          ├── [★★★ TESTED] memory — load-older.test.ts
  │   ├── id kosong di-append              [★★★ memory :199] └── [GAP] sqlite: baris lama tetap terbaca (hold)
  │   └── DB throw → cache-only (D3)       [GAP]        [+] Ambil history >500 (paging)
  ├── list(cursor (ts,seq))                [GAP]          ├── [GAP] cursor stabil, banyak pesan di detik sama
  ├── findMessages({id,fromMe})            [GAP]          └── [GAP] [→E2E] (headless) route v1+v2 limit/before/nextCursor
  ├── newest/oldest (D4, kedua mode)       [★★ memory chat-management:47, GAP order]
  ├── counts()                             [★★ memory]  [+] Quote/edit/delete/react by id
  ├── prune + evict cache                  [GAP]          └── [GAP] miaw-api getStoredMessage di 3 route + CLI media
  ├── destroy/close → no-op                [GAP]        [+] Atur retensi per instance
  └── migrate union per batch (D2)         [GAP]          ├── [GAP] create clientOptions.messageRetentionDays persist
      ├── resume dari progress             [GAP]          ├── [GAP] PATCH v1 → setter + persist + response
      ├── file berubah → impor ulang       [GAP]          └── [GAP] v2 runtime GET/PATCH persist (v2-session.test.ts)
      └── destroy di tengah batch          [GAP]        [+] Logout/clearSession
[+] MemoryMessageStore (refactor #15)                     └── [★★ TESTED] clear-session.test.ts; [GAP] saat update masuk (sqlite)
  └── semua perilaku #15                   [★★★ 7 suite] → REGRESSION (R5)
[+] MiawClient wiring
  ├── handlePollVote epoch guard           [GAP]
  ├── getChatMessages tanpa opsi = cache   [★★★ memory :293]
  └── setMessageRetentionDays validasi     [GAP]

COVERAGE (proposed paths): 7/27 punya test ★★+ (26%) | GAPS: 20 (1 E2E headless)
QUALITY: ★★★:5 ★★:2
```

Test yang diusulkan (semua turunan kontrak yang sudah disetujui, jadi required proof):
- `tests/unit/sqlite-message-store.test.ts` (baru): suite kontrak bersama `describeMessageStore(factory)`
  dijalankan ke Memory dan Sqlite — put/upgrade/duplicate/id kosong, list+cursor (≥3 pesan di detik
  sama), findMessages fromMe, newest/oldest, counts, prune+cache, destroy no-op.
  Value: protects=kontrak store sama di dua mode; fails_when=satu implementasi menyimpang (dedup, urutan, cursor); why_new=belum ada store sqlite; seam=factory store; no_claim=I/O disk nyata selain tmp dir
- `tests/unit/sqlite-lifecycle.test.ts`: open di folder belum ada; ctor throw di Node lama (stub versi);
  DB korup → error, tanpa scheduleReconnect; destroy hapus db/-wal/-shm.
  Value: protects=gagal konfigurasi tidak reconnect selamanya; fails_when=catch connect kembali memanggil scheduleReconnect; why_new=tidak ada; seam=none; no_claim=izin FS selain tmp
- `tests/unit/sqlite-migration.test.ts`: union `.untrimmed`+`messages.json`, resume dari progress,
  file berubah → impor ulang aman, destroy di tengah batch, lag p99 (sintetis besar, ukur).
  Value: protects=tidak ada pesan hilang saat migrasi; fails_when=union/resume/dedup rusak; why_new=tidak ada; seam=none; no_claim=file PROD asli
- `tests/unit/message-store.test.ts` (extend): disk penuh → `message` emit sekali (D3); dedup setelah evict cache (sqlite).
- `tests/unit/chat-management.test.ts` (extend): D4 pesan lebih tua masuk belakangan, kedua mode.
- `tests/unit/load-older.test.ts` (extend): sqlite — baris Load Older terbaca via getChatMessages (hold).
- `tests/unit/clear-session.test.ts` (extend): clearSession saat `messages.update` poll masuk (sqlite).
- miaw-api `test/unit/routes/*` (extend): paging v1+v2 (`limit`,`before`,`nextCursor`), PATCH retensi
  (validasi, persist, response), v2 runtime retensi, getStoredMessage di messaging/v2 mutations/v2 send.
- Soak 1 jam + crash kill child (T11): manual/skrip, bukan Jest.

Tests made obsolete: tidak ada (akses field privat di 3 file dimigrasi, bukan dihapus).

### R5: Kontrak regresi untuk refactor #15 → `MemoryMessageStore`
Finding: Section 3 REGRESSION RULE, CRITICAL, 9/10, D1 (susunan A) memindahkan logika `MiawClient.ts:4103-4250` + loader `:4676-4790`, reviewer Claude
Plan baseline: Test strategy plan-16.md "Regresi: suite #15 tetap hijau dengan `MESSAGE_STORE=memory`" + Remediasi 13 (migrasi akses field privat) — belum disetujui sebagai kontrak eksplisit
Runtime evidence: 7 suite terkait, 155 `it(` (grep); akses field privat di message-store.test.ts:122-124, persistence:84,342-343, limits:110-115
Comparison grid:
| Choice | Current | A | B |
|---|---|---|---|
| Perilaku yang dijaga | implisit | semua assertion di 7 suite tidak diubah; satu-satunya beda disengaja = D4 (getLastMessages) | sama |
| Cara mengubah test | — | hanya jalur akses (field privat → `MemoryMessageStore`/accessor test); diff test ditinjau: tidak ada `expect` yang berubah kecuali D4 | sama |
| Bukti | — | baseline: suite hijau di commit sebelum refactor (`ac17241`+trio) dicatat; T5 = commit refactor terpisah tanpa perubahan perilaku, suite hijau sebelum T6 | baseline + suite kontrak bersama juga dijalankan ke Memory |
| Suite kontrak bersama | Section 3 (Sqlite + Memory) | ke kedua implementasi | ke kedua implementasi |
Question D5:
D5 — Bukti bahwa pemindahan kode #15 tidak mengubah perilaku: commit refactor terpisah, atau digabung?
Project/branch/task: miaw-core feat/16-sqlite-message-store, T5 (refactor #15 ke MemoryMessageStore, pilihan D1).
ELI10: Susunan A memindahkan kode store #15 (yang baru menghentikan crash PROD) ke kelas sendiri. Supaya yakin tidak ada yang rusak, 155 test lama harus tetap lulus tanpa diubah isinya. Pertanyaannya cara membuktikannya: refactor dikirim sebagai commit sendiri yang hanya memindahkan kode (dan test hanya ganti cara akses), dicek hijau sebelum mulai SQLite; atau refactor dan SQLite dikerjakan bercampur.
Stakes if we pick wrong: regresi di fix crash #15 tersembunyi di dalam diff SQLite besar dan baru ketahuan di PROD.
Recommendation: A because commit refactor murni dengan assertion beku adalah satu-satunya cara reviewer bisa melihat bahwa perilaku #15 tidak berubah.
Completeness: A=10/10, B=7/10
Pros / cons:
A) Commit refactor murni dulu (recommended)
  ✅ Diff T5 hanya memindahkan kode; reviewer bisa memastikan tidak ada `expect` yang berubah
  ✅ Kalau suite merah, penyebabnya pasti refactor, bukan SQLite
  ❌ Satu commit/langkah tambahan dan disiplin tidak menyentuh perilaku saat T5 (human ~2 jam / CC ~15 min)
B) Refactor + SQLite bercampur
  ✅ Lebih cepat ditulis, tidak perlu memisah langkah
  ✅ Tetap dijaga suite yang sama di akhir
  ❌ Perubahan perilaku #15 yang tak disengaja tersembunyi di diff besar; sulit di-bisect (human ~0 tambahan / CC ~0)
Net: satu langkah ekstra untuk bukti regresi yang bisa dibaca, vs kecepatan dengan risiko tersembunyi.
Header: Regresi #15
Options:
A) Commit refactor murni dulu (recommended)
Baseline suite hijau dicatat sebelum refactor; T5 commit terpisah hanya memindah kode, test hanya ganti jalur akses (tidak ada `expect` berubah kecuali D4); suite hijau sebelum T6; suite kontrak bersama juga ke Memory. (human ~2 jam / CC ~15 min)
B) Refactor + SQLite bercampur
Refactor dan SQLite dikerjakan bersamaan; suite #15 hanya dicek hijau di akhir; suite kontrak bersama ke Memory. (human ~0 / CC ~0 tambahan)

State: approved
Actual answer: A) Commit refactor murni dulu — jawaban D5, 2026-12-04
Accepted scope: baseline 7 suite hijau dicatat sebelum refactor; T5 = commit terpisah yang hanya memindah kode #15 ke `MemoryMessageStore`, test hanya ganti jalur akses (tidak ada `expect` berubah; perubahan D4 masuk commit sendiri sesudahnya); suite hijau sebelum T6; suite kontrak bersama dijalankan ke Memory dan Sqlite.
History: —

## Section 4 — Performance findings

1. [CRITICAL] (confidence: 8/10) plan-16.md Desain "**Memori:** `cache_size` negatif … `mmap_size=0`" —
   pragma `synchronous` tidak disebut; default SQLite `FULL` = fsync per commit. `DatabaseSync`
   berjalan di thread utama, jadi setiap insert pesan live memblokir event loop seluruh proses
   (N instance) selama fsync (ms per pesan; skala: grup ramai puluhan pesan/detik). → R6.
2. [INFORMATIONAL] (confidence: 8/10) miaw-api `src/routes/session.ts:334` `const countsMap =
   client.getMessageCounts();` per request; plan `counts()` = SQL `GROUP BY` atas seluruh tabel
   (90 hari, ±ratusan ribu–jutaan baris; ukuran nyata unknown) → scan sinkron ratusan ms per request. → R7.
3. [INFORMATIONAL] (confidence: 7/10) plan-16.md Retensi `DELETE … WHERE rowid IN (SELECT rowid … WHERE ts < ? LIMIT 5000)`
   — index yang direncanakan `(chat_jid, ts, seq)` dan `(id)` tidak melayani filter `ts` global;
   pesan lama dari migrasi/history sync punya `seq` tinggi, jadi tiap chunk bisa memindai tabel.
   Koreksi faktual tanpa perubahan perilaku: tambah index `(ts)`. Diterapkan ke plan sebagai bagian
   kontrak retensi yang sudah disetujui.
4. [INFORMATIONAL] (confidence: 6/10) Memori total = N × (`cache_size` + hot cache #15). Default
   `cache_size` SQLite ±2 MB/DB; dengan 50 instance ±100 MB di luar heap. Medium confidence, verify
   dengan soak T11 (RSS), angka N di PROD unknown.

### R6: Pragma durabilitas `synchronous`
Finding: Section 4 #1, CRITICAL, 8/10, plan-16.md Desain baris Memori, reviewer Claude
Plan baseline: tidak diatur (default SQLite `FULL`)
Runtime evidence: `DatabaseSync` sinkron di thread utama (docs Node); WAL+NORMAL hanya fsync saat checkpoint (sqlite.org/wal.html)
Comparison grid:
| Choice | Current | A | B |
|---|---|---|---|
| `synchronous` | default FULL | `NORMAL` (WAL): tahan crash proses; mati listrik/kernel panic bisa kehilangan commit terakhir sejak checkpoint | `FULL`: fsync per commit, tidak ada kehilangan, event loop terblokir per pesan |
| Test/bukti | — | soak T11 mencatat event-loop lag p99 di beban grup | soak T11 mencatat lag p99 |
Question D6:
D6 — SQLite: fsync setiap pesan (paling aman) atau hanya saat checkpoint (cepat)?
Project/branch/task: miaw-core feat/16-sqlite-message-store, plan #16 bagian Desain.
ELI10: SQLite bisa memaksa data ke disk setiap kali satu pesan disimpan (FULL), atau hanya sesekali (NORMAL). Karena SQLite di Node berjalan di thread utama, FULL membuat seluruh proses miaw-api (semua nomor) berhenti sebentar setiap pesan masuk. NORMAL tetap aman kalau proses crash; yang bisa hilang hanya pesan beberapa detik terakhir jika server mati listrik.
Stakes if we pick wrong: FULL = latensi webhook naik untuk semua nomor saat grup ramai; NORMAL = beberapa pesan terakhir bisa hilang dari history saat mati listrik (backend Mongo tetap punya).
Recommendation: A because history di miaw adalah cache sekunder (Mongo backend sumber utama) dan memblokir event loop per pesan merugikan semua tenant.
Completeness: A=9/10, B=9/10
Pros / cons:
A) NORMAL (recommended)
  ✅ Tidak ada fsync per pesan; event loop tetap lancar saat banyak nomor ramai
  ✅ Tetap aman terhadap crash proses Node (yang paling sering terjadi)
  ❌ Mati listrik/kernel panic bisa menghilangkan commit sejak checkpoint terakhir (human ~10 min / CC ~2 min)
B) FULL
  ✅ Setiap pesan yang tersimpan benar-benar di disk, bahkan saat mati listrik
  ✅ Default SQLite, tidak ada keputusan khusus untuk dijelaskan
  ❌ fsync di thread utama per pesan: semua nomor di proses ikut tertahan (human ~0 / CC ~0)
Net: kelancaran semua tenant vs nol kehilangan saat mati listrik untuk data yang juga ada di backend.
Header: synchronous
Options:
A) NORMAL (recommended)
`PRAGMA journal_mode=WAL; synchronous=NORMAL`. Tahan crash proses; mati listrik bisa kehilangan commit sejak checkpoint. Soak T11 catat lag p99. (human ~10 min / CC ~2 min)
B) FULL
`PRAGMA journal_mode=WAL; synchronous=FULL`. fsync per commit; event loop tertahan per pesan. Soak T11 catat lag p99. (human ~0 / CC ~0)

State: approved
Actual answer: A) NORMAL — jawaban D6, 2026-12-04 ("setuju A, tapi adakah cara recover terkait pesan yang hilang?")
Accepted scope: `PRAGMA journal_mode=WAL; synchronous=NORMAL`; soak T11 mencatat event-loop lag p99. Jalur pemulihan (tanpa kode baru): pesan yang hilang dari history setelah mati listrik sudah ter-emit ke webhook (ada di Mongo backend) dan bisa diisi ulang dari HP lewat Load Older (`loadMoreMessages`, dedup via `put`). Isi celah otomatis = bukan scope (kandidat TODO).
History: —

### R7: `counts()` di mode sqlite
Finding: Section 4 #2, INFORMATIONAL, 8/10, miaw-api session.ts:334, reviewer Claude
Plan baseline: T3 tabel baris 4802 → `counts()` (SQL `GROUP BY`) — tidak disetujui eksplisit
Runtime evidence: route `getMessageCounts` per request (static read); ukuran DB PROD unknown
Comparison grid:
| Choice | Current | A | B | C | D |
|---|---|---|---|---|---|
| Sumber `counts()` sqlite | SQL GROUP BY per panggilan | tabel `chat_counts(chat_jid PK, n)` di DB, dijaga trigger INSERT/DELETE/UPDATE placeholder; `counts()` membaca tabel kecil itu | counter di memori; diisi satu GROUP BY saat open (tiap start/restart), diperbarui di put/upgrade/prune/destroy | SQL GROUP BY per panggilan | isi hot cache |
| Biaya saat restart | — | nol (angka sudah di disk) | satu scan tabel per instance | nol | nol |
| Biaya per request | scan | O(jumlah chat) | O(jumlah chat) | scan tabel | O(cache) |
| Arti angka | — | non-placeholder di DB | sama | sama | ≤500/chat (cache) |
| Test | — | suite kontrak: counts = GROUP BY setelah put/upgrade/prune/destroy/migrasi | sama | sama | dibanding cache |
Question D7:
D7 — Hitung pesan per chat di mode sqlite: tabel hitung dijaga trigger, counter di memori, query tiap kali, atau hitung cache?
Project/branch/task: miaw-core feat/16-sqlite-message-store, `getMessageCounts` (dipakai route session miaw-api).
ELI10: Ada endpoint yang menampilkan jumlah pesan per chat. Menghitung ulang seluruh tabel tiap request bisa ratusan milidetik dan membekukan proses. Counter di memori harus diisi ulang dengan satu scan tiap restart. Tabel hitung yang dijaga trigger SQLite menyimpan angkanya di disk dan ikut berubah otomatis di transaksi yang sama, jadi restart tidak perlu scan dan angka tidak bisa melenceng dari isi tabel.
Stakes if we pick wrong: query tiap request = endpoint lambat; counter memori = scan tiap restart dan risiko lupa memperbarui di satu jalur tulis; hitung cache = angka menyesatkan.
Recommendation: A because angka dijaga database sendiri di transaksi yang sama (tidak bisa melenceng), restart tanpa scan, request murah.
Completeness: A=10/10, B=9/10, C=8/10, D=6/10
Pros / cons:
A) Tabel hitung + trigger (recommended)
  ✅ Restart tanpa scan: angka sudah tersimpan di disk bersama pesan
  ✅ Trigger berjalan di transaksi yang sama, jadi angka tidak bisa melenceng dari isi tabel pesan
  ❌ Satu UPDATE kecil tambahan per insert/delete di thread utama; trigger perlu test (human ~3 jam / CC ~15 min)
B) Counter di memori
  ✅ Request O(jumlah chat), tidak ada skema tambahan
  ✅ Angka sesuai isi DB setelah diisi
  ❌ Satu scan tabel per instance tiap restart; setiap jalur tulis harus ingat memperbarui counter (human ~3 jam / CC ~15 min)
C) GROUP BY tiap panggilan
  ✅ Paling sederhana, tanpa state tambahan
  ✅ Selalu tepat dengan isi DB
  ❌ Scan sinkron per request; DB besar = ratusan ms blok untuk semua nomor (human ~30 min / CC ~5 min)
D) Hitung cache saja
  ✅ Konsisten dengan `getChatMessages` tanpa opsi
  ✅ Murah, tanpa state tambahan
  ❌ Angka ≤500 per chat, tidak mencerminkan history di DB (human ~30 min / CC ~5 min)
Net: database menjaga angka sendiri (A) vs app menjaga angka dengan scan saat restart (B) vs sederhana tapi lambat (C) vs cepat tapi menyesatkan (D).
Header: counts()
Options:
A) Tabel hitung + trigger (recommended)
Tabel chat_counts(chat_jid, n) dijaga trigger INSERT/DELETE/UPDATE placeholder di transaksi yang sama; counts() membaca tabel itu; restart tanpa scan. Test kontrak counts = GROUP BY setelah put/upgrade/prune/destroy/migrasi. (human ~3 jam / CC ~15 min)
B) Counter di memori
Counter per chat di memori, diisi satu GROUP BY saat open (tiap start/restart), diperbarui di put/upgrade/prune/destroy. Test kontrak sama. (human ~3 jam / CC ~15 min)
C) GROUP BY tiap panggilan
counts() menjalankan SQL GROUP BY tiap panggilan; scan sinkron per request. (human ~30 min / CC ~5 min)
D) Hitung cache saja
counts() = jumlah di hot cache (≤500/chat), konsisten dengan getChatMessages tanpa opsi. (human ~30 min / CC ~5 min)

State: approved
Actual answer: A) Tabel hitung + trigger — jawaban D7, 2026-12-04
Accepted scope: tabel `chat_counts(chat_jid PK, n)` dijaga trigger INSERT/DELETE/UPDATE placeholder di transaksi yang sama; `counts()` membaca tabel itu; restart tanpa scan; test kontrak counts = GROUP BY setelah put/upgrade/prune/destroy/migrasi.
History: Payload pertama (D7 tiga opsi: memori/GROUP BY/cache, rekomendasi counter memori) diganti setelah user bertanya "kalau counter di memory, data awalnya diambil dari mana, misalkan saat miaw core restart?" — jawabannya: satu GROUP BY saat open; opsi trigger ditambahkan karena menghilangkan scan saat restart.

