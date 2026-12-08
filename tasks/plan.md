# Plan — Issue #21: `maxReconnectAttempts: 0` menjadi `Infinity`

Issue: https://github.com/maxchat-id/miaw-core/issues/21 · Todo: [todo.md](todo.md) · Handoff: [HANDOFF.md](HANDOFF.md)
Asal: temuan R3 saat cross-check #19. Sebelumnya: [HANDOFF-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/HANDOFF-19.md) (branch `fix/19-store-connect-gaps`).

Status: **coding selesai** 2026-12-07. T0–T5 + QA dev-mis PASS; PR core #23 + API maxchat-id/miaw-api#10
terbuka, menunggu core#17 / api#8 merge. Delivery Desk MC-643. Tier: Light
(default opsi + validasi schema API + test + docs). Root cause: jelas dari baca kode.

## Yang jalan di PROD (dicek 2026-12-07, `prod-jump` → `ssh miaw`, read-only)

| repo | branch | commit | PR terbuka |
|---|---|---|---|
| miaw-core | `fix/bound-message-store` | `e577cd2` (= `maxchat-v1.12.0` + 4: #13 post-pairing reconnect + bound store) | core#17 → `feat/miaw-maxchat-integration` |
| miaw-api | `fix/bound-message-store` | `d05621e` (= `v1.5.0` + 1) | api#8 → `main` |

Bug ada di commit PROD: `MiawClient.ts:331` `options.maxReconnectAttempts || Infinity`. Schema create API di
`d05621e` (`src/schemas/index.ts:117-118`) menerima `maxReconnectAttempts` dan `reconnectDelay` `minimum: 0`.

## Root cause

Konstruktor `MiawClient` (di base PROD `:331`):

```ts
maxReconnectAttempts: options.maxReconnectAttempts || Infinity,
```

`0 || Infinity` → `Infinity`. Klien dengan `0` mencoba ulang tanpa batas (sesi pra-login tetap dibatasi
`PRELOGIN_MAX_RECONNECT_ATTEMPTS` lewat `maxReconnectAttempts()`).

Inkonsistensi yang sudah ada: `setRuntimeOptions()` (base PROD `:8611`) menyimpan `0` apa adanya, jadi `0` lewat
patch runtime = tidak reconnect, sedangkan `0` lewat konstruktor = selamanya.

Opsi waktu dengan pola `||` yang sama: `reconnectDelay`, `stuckStateTimeout`, `qrGracePeriod`, `qrScanTimeout`,
`connectionTimeout`. `0` di sini berbahaya (mis. `reconnectDelay: 0` → reconnect tanpa jeda), dan negatif/`NaN`
saat ini lolos (`-1 || 3000` → `-1`).

## Pemanggil di miaw-api

- `InstanceManager` `new MiawClient(clientOptions)`; `clientOptions` dipersist per instance.
- Schema create: `maxReconnectAttempts minimum: 0`, `reconnectDelay minimum: 0`.
- Schema patch runtime (`routes/v2/session.ts`): `maxReconnectAttempts minimum: 0`, `reconnectDelay minimum: 100,
  maximum: 600000`.
- Risiko: instance tersimpan dengan `maxReconnectAttempts: 0` hari ini reconnect selamanya; setelah fix, saat
  restart miaw-api, instance itu **berhenti** reconnect. Cek data tersimpan sebelum rilis (T0).

## Keputusan / asumsi

- A1 ✅ Base = yang jalan di PROD. Core: branch `fix/21-reconnect-attempts-zero` dari `origin/fix/bound-message-store`
  (`e577cd2`), PR bertumpuk ke `fix/bound-message-store` (core#17). API: branch sama dari
  `origin/fix/bound-message-store` (`d05621e`), PR bertumpuk ke api#8. Retarget setelah #17 / api#8 merge.
- A2 ✅ `maxReconnectAttempts`: bilangan bulat ≥ 0 dipakai apa adanya (`0` = tidak reconnect);
  `undefined`/`NaN`/negatif/pecahan → `Infinity`. Pola sama dengan `messageLimit()`; konstruktor jadi konsisten
  dengan `setRuntimeOptions()`.
- A3 ✅ Opsi waktu: hanya bilangan > 0 yang dipakai; `0`/negatif/`NaN` → default. Perilaku `0` tidak
  berubah; negatif/`NaN` yang sekarang lolos jadi tertolak. Satu helper kecil, pola `messageLimit()`.
- A4 ✅ Masuk issue ini: schema create miaw-api `reconnectDelay` `minimum: 100` (`maximum: 600000`), sama dengan
  patch runtime. PR pendamping di miaw-api.

## Langkah

- T0 Cek miaw-api PROD + dev-mis: instance tersimpan dengan `clientOptions.maxReconnectAttempts === 0` atau
  `reconnectDelay < 100` (baca saja) → verify: jumlah dicatat di HANDOFF; bila ada, putuskan migrasi sebelum rilis.
- T1 Core failing test (unit): `maxReconnectAttempts: 0`, sesi sudah login, close non-loggedOut → tidak ada timer
  reconnect, state `disconnected`; `undefined`/`NaN`/`-1`/`1.5` → `Infinity`; opsi waktu `0`/`-1`/`NaN` → default
  → verify: merah sebelum fix.
- T2 Core fix konstruktor → verify: T1 hijau, full suite + build + lint hijau.
- T3 API failing test: create dengan `reconnectDelay: 50` → 400; `100` → diterima; `maxReconnectAttempts: 0` tetap
  diterima → fix schema → verify: unit miaw-api hijau, build hijau, memakai core T2.
- T4 Docs: core `CHANGELOG.md` [Unreleased] **Changed** (breaking bagi yang mengirim `0`), `docs/MIGRATION.md`,
  `docs/USAGE.md` tabel opsi; API CHANGELOG/README bila ada referensi → verify: baca ulang.
- T5 Review (pi-review) → PR core (base `fix/bound-message-store`) + PR API (base `fix/bound-message-store`) →
  QA dev-mis → Delivery Desk bila diminta.

## Decisions log

- 2026-12-07 A1: base = branch yang jalan di PROD (`fix/bound-message-store` di core dan API), bukan `main`.
- 2026-12-07 A4: validasi `reconnectDelay` miaw-api masuk scope #21.
- 2026-12-07 A2–A3 disetujui user.
- 2026-12-07 T0: registry `sessions/instances.json` PROD (40 instance) dan dev-mis (2) tidak menyimpan
  `maxReconnectAttempts`, `reconnectDelay`, atau `autoReconnect` → fix tidak mengubah perilaku instance yang ada.
- 2026-12-07 `0` juga melewatkan restart 515 pasca-pairing (setara `autoReconnect: false`); opsi pengecualian 515
  ditolak agar arti `0` sederhana. QA: kredensial tersimpan, satu `connect()` manual menuntaskan login.
- 2026-12-07 `willReconnectAfter()` jadi gerbang `scheduleReconnect()` di close dan di catch `connect()` (temuan
  review P2), agar `0` tidak memancarkan error palsu "Max reconnection attempts reached".
- 2026-12-07 Review: pi-review gagal (limit Codex) → tanpa outside coverage; reviewer in-host dipakai sebagai cek tambahan.
- 2026-12-07 QA di worktree terisolasi :3011, bukan :3001 (stack sqlite #16/#19 di dev-mis; base PROD menurunkan store).
- 2026-12-07 Bug pairing code dipisah ke issue #24 (di luar scope #21).
- 2026-12-08 #27 dimasukkan ke PR #23 (opsi 2 dari user: tema sama, kode bersebelahan, PR belum direview), bukan
  trio/branch sendiri. Trio #21 jadi trio aktif tanpa suffix (aturan trio); link di trio #24 (`fix/24`) ikut diperbarui.
- 2026-12-08 Cek silang plan #27: pi-review gagal (limit Codex); reviewer in-host (Plan): HIGH = jalur `connect()`
  gagal kini langsung `disconnected` → poll `connectIfIdle` ~10 s memicu 1 percobaan/poll (dulu ~1/30 s). Usulan
  terima + catat CHANGELOG; **belum diputuskan user**.
- 2026-12-08 Plan #27 ditahan: `a43bc87` + `bd5d4d5` di `origin/fix/19-store-connect-gaps` (PR #20) sudah
  mengerjakan hal yang sama, termasuk watchdog. Yang tidak ada di #19: pesan `(no QR issued)` masih salah
  (`MiawClient.ts:2178` di branch #19). Pilihan di sesi berikut: backport (cherry-pick) ke `fix/21` untuk base PROD,
  atau tutup #27 sebagai duplikat #19.
- 2026-12-08 #27 **ditutup sebagai duplikat #19** (keputusan user): #27 rilis bersama #16 (tumpukan sqlite #16 → #19),
  jadi tidak di-backport ke `fix/21`. Pesan `(no QR issued)` diperbaiki di `fix/19` (PR #20) `589a4c0`. Komentar
  #27 7506283444. Addendum di bawah jadi arsip; R1–R6 tidak dikerjakan.

## Addendum: issue #27 (batas reconnect tercapai, state tertinggal `reconnecting`)

Issue: https://github.com/maxchat-id/miaw-core/issues/27 (lihat komentar koreksi 7505560901). Masuk PR #23 atas
keputusan user 2026-12-08 (opsi 2: tema sama dengan #21, kode bersebelahan, PR belum direview).
Tier: **Full** (state machine reconnect). Status: **ditutup 2026-12-08 sebagai duplikat #19** (tidak dikerjakan di sini; dulu ditahan): fix yang sama sudah ada di
PR #20 (#19, base `feat/16-sqlite-message-store`): `a43bc87` (batas → `disconnected`, watchdog dilewati saat timer
pending) + `bd5d4d5` (catch `connect()` → `reconnecting`/`disconnected`). Lihat Decisions log 2026-12-08. Cek silang: pi-review gagal
(limit Codex) → tanpa outside coverage; reviewer in-host (Plan): 1 HIGH, 3 MEDIUM, 3 LOW, semua diverifikasi ke kode.

### Root cause (dibuktikan unit probe 2026-12-08)

- `handleDisconnect()` (`MiawClient.ts:2027`) memasang `reconnecting` bila `willReconnectAfter()` (`:2014`) true.
  `willReconnectAfter()` tidak melihat jumlah percobaan.
- `scheduleReconnect()` (`:2078`), cabang batas tercapai (`:2111`): `logger.error` + `emit("error")` lalu `return`,
  **tanpa** mengubah state. Tidak ada timer reconnect.
- Watchdog (`startConnectionWatchdog()`, `:2184`) baru memasang `disconnected` setelah `stuckStateTimeout` (30 s).
- Jalur kedua: `connect()` gagal (`:503-510`) → `scheduleReconnect()` di batas → state tertinggal `connecting`
  sampai watchdog.
- Pesan pra-login `... (no QR issued)` salah untuk QR yang dibiarkan habis (`timedOut`): QR sudah terbit.
- Probe: `connection:reconnecting` → event `disconnected` → state `reconnecting` tanpa timer → 30 s →
  `connection:disconnected`.

### Fix (revisi setelah cek silang in-host 2026-12-08)

1. Cabang batas `scheduleReconnect()` (`:2111`): `clearTimeout(this.reconnectTimer)` + `reconnectTimer = null`, lalu
   `updateConnectionState("disconnected")`, **sebelum** `emit("error")`. `updateConnectionState` juga mematikan
   watchdog. Timer dibersihkan karena callback timer (`:2138`) tidak pernah me-null-kan handle, dan `connect()` yang
   gagal sesudah `registerSocketEvents()` bisa memanggil `scheduleReconnect()` dua kali dari satu percobaan.
2. `connect()` catch (`:503-510`): `else this.updateConnectionState("disconnected")` bila tidak akan reconnect
   (`autoReconnect: false` atau `maxReconnectAttempts: 0`). Sekarang state tertinggal `connecting` 30 s. Kelas bug
   sama; `maxReconnectAttempts: 0` adalah fitur #21.
3. Pesan pra-login: `Could not register with WhatsApp after N attempts` (hapus `(no QR issued)`). Tidak ada
   kode/test/miaw-api yang mencocokkan string ini (grep 2026-12-08).
4. Tidak mengubah `willReconnectAfter()`.

### Impact analysis

- Jalur close (QR habis, 428, dll.): status miaw-api sudah `disconnected` sejak event `disconnected`
  (`InstanceManager.ts:536-538`), jadi `connectIfIdle` tidak berubah. Yang berubah: `connection: disconnected`
  datang segera, bukan 30 s kemudian → `lastQr`/`lastPairingCode` kosong segera; dua webhook `disconnected`
  (`:507` dan `:539`) kini berdempetan, sebelumnya berjarak 30 s. Jumlah webhook sama.
- **Jalur `connect()` gagal (perubahan perilaku, perlu keputusan):** sekarang di batas, status tertahan
  `connecting` 30 s, jadi `connectIfIdle` (poll dashboard ~10 s) diam. Sesudah fix status `disconnected`
  segera; `reconnectAttempts` hanya direset saat `open` (`:678`), jadi tiap poll = satu `connect()` yang gagal
  lalu langsung kena batas. Laju: sekitar 1 percobaan / 10 s selama halaman QR terbuka, dari sebelumnya ~1 / 30 s.
  Kegagalan di jalur ini terjadi sebelum socket WhatsApp dibuat (auth dari disk, ambil versi WA Web, proxy),
  bukan permintaan registrasi ke WhatsApp. Usulan: terima + catat di CHANGELOG.
- Watchdog (pre-existing, di luar scope, follow-up #27): backoff percobaan ke-5 pra-login 48 s > `stuckStateTimeout`
  30 s, jadi watchdog sudah membalik `reconnecting` → `disconnected` saat timer masih pending; `connectIfIdle`
  bisa balapan dengan reconnect terjadwal (generation guard membatalkan yang lama).
- `connect()` manual setelah batas: kena batas lagi pada close pertama (reset hanya saat `open`). Sama seperti
  sekarang, di luar scope.
- Disposed client: `scheduleReconnect()` sudah return lebih awal. 515: jalur fast-restart mereset `reconnectAttempts`
  (`:2087-2090`), tidak pernah kena batas. `loggedOut` / `connectionReplaced` / `loggingOut`: tidak lewat sini.

### Langkah

- R1 Test merah (perluas test batas yang ada di `reconnect-backoff.test.ts:71-93`, bukan duplikat):
  (a) batas pra-login lewat close `connection.update`: state `disconnected`, `connection: disconnected` sebelum
      `error`, tidak ada timer; maju `stuckStateTimeout` → tidak ada event `connection` kedua;
  (b) sesi terdaftar `maxReconnectAttempts: 2`: sama;
  (c) `connect()` gagal di batas: `disconnected`, bukan `connecting`;
  (d) timer pending saat batas → dibersihkan, `connect` tidak dipanggil;
  (e) `connect()` gagal dengan `autoReconnect: false` dan dengan `maxReconnectAttempts: 0`
      (`reconnect-options.test.ts:143-162` tambah asersi state) → `disconnected`;
  (f) pesan pra-login tanpa `no QR issued`.
- R2 Fix → unit penuh + build + lint hijau.
- R3 CHANGELOG [Unreleased] Fixed (core).
- R4 Review: pi-review diff (outside voice), self-review bila gagal.
- R5 QA dev-mis :3011 (worktree terisolasi, tanpa HP): instance QR default dibiarkan tak di-scan sampai batas
  (~6 siklus QR) → status + `qr-code` 404 segera saat batas, tanpa jeda 30 s.
- R6 Push ke `fix/21-reconnect-attempts-zero`, update body PR #23 (+ "Closes #27"), komentar QA di #27.
