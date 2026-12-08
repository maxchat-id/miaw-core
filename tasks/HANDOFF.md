# HANDOFF — Issue #21: `maxReconnectAttempts: 0` menjadi `Infinity`

> Trio aktif (tanpa suffix) sejak 2026-12-08: #21 (+ issue #27, ditutup 2026-12-08 sebagai duplikat #19). Diarsipkan 2026-12-07 sebagai `-21`,
> dibuka lagi 2026-12-08. Trio #24 diarsipkan di `fix/24-pairing-code-timing` (`tasks/HANDOFF-24.md`).

Issue: https://github.com/maxchat-id/miaw-core/issues/21 · PR: https://github.com/maxchat-id/miaw-core/pull/23 + https://github.com/maxchat-id/miaw-api/pull/10
Delivery Desk: https://delivery.maxchat.dev/features/MC-643
Plan: [plan.md](plan.md) · Todo: [todo.md](todo.md) · Sebelumnya: [HANDOFF-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/HANDOFF-19.md) (branch `fix/19-store-connect-gaps`)
Branch: `fix/21-reconnect-attempts-zero` di core dan API, dari `origin/fix/bound-message-store` (core `e577cd2`, API `d05621e`), sudah di-push.

## 1. Status (sesi 2026-12-08 kedua selesai)

**#21 coding selesai** (tabel di bawah), menunggu core#17 / api#8. **#27 ditutup sebagai duplikat #19**
(keputusan user: #27 rilis bersama #16, tumpukan sqlite #16 → #19). Tidak ada backport ke `fix/21`.
Pesan pra-login `(no QR issued)` diperbaiki di `fix/19-store-connect-gaps` (PR #20) `589a4c0` (test merah → hijau,
unit 32 suite / 632, build + lint hijau, di-push). Komentar #27 7506283444. Trio #19 dicatat di `6562d73` (di-push).
Plan #21 status: tidak berubah (coding selesai, menunggu merge); plan.md §Addendum #27 = arsip.

Sesi 2026-12-08 juga menutup sisa #24 di branch lain: MC-644, `lastQr` di api#11 (`d40e2cc`) + QA PASS (komentar
#24 7505264303), issue #26 dan #27, arsip trio #24 (`0a38bf2`). Detail: `tasks/HANDOFF-24.md` di `fix/24`.

| Langkah | Hasil |
|---|---|
| T0 cek data | Registry PROD (40 instance) + dev-mis (2) tidak menyimpan opsi reconnect → tidak ada perilaku berubah |
| T1–T2 core | `d8a8976` + `2aa1970`; unit 29 suite / 548 test, build + lint hijau |
| T3 API | `238c5be`; unit 36 file / 425 test, build + lint hijau |
| T4 docs | CHANGELOG core + API, `docs/MIGRATION.md`, `docs/USAGE.md` (`242a32c` memperjelas CHANGELOG API) |
| T5 review | pi-review **gagal** (limit Codex) → **tanpa outside coverage**; reviewer in-host 3 temuan, semua diperbaiki |
| QA dev-mis | PASS: issue #21 komentar 7481137762 (batas create + dead proxy) dan 7481484003 (pairing QR nyata: 515, `connect()` gagal, sesi terdaftar tanpa batas) |
| Delivery Desk | MC-643 dibuat, step 3 Build `in_progress`; link di issue #21, PR #23, api#10 |

## 2. File yang berubah

Core (`fix/21-reconnect-attempts-zero`):
- `src/client/MiawClient.ts:332`: `maxReconnectAttempts` lewat `messageLimit()` (bulat ≥ 0, lainnya `Infinity`).
- `src/client/MiawClient.ts:333-341`, `:383`: helper `positiveMs()` untuk 5 opsi waktu (> 0, lainnya default).
- `src/client/MiawClient.ts:2016`: `willReconnectAfter()` menolak `0`.
- `src/client/MiawClient.ts:674`: handler close memakai `willReconnectAfter()`, bukan `autoReconnect` saja (tanpa error palsu).
- `src/client/MiawClient.ts:508`: catch `connect()` memakai `willReconnectAfter(undefined)` (temuan review P2).
- `tests/unit/reconnect-options.test.ts`: test baru, 36 kasus (resolusi opsi, close 428/515, `connect()` gagal).
- `CHANGELOG.md`, `docs/MIGRATION.md`, `docs/USAGE.md`: perubahan breaking untuk `0` dan efek 515.
- `tasks/*`: trio #21 (arsip trio #19 di branch `fix/19-store-connect-gaps`, commit `8e17761`, belum di-push).
- `tasks/plan.md`, `tasks/todo.md`, `tasks/HANDOFF.md` (2026-12-08): addendum plan #27, Phase 3, handoff ini.

Sesi 2026-12-08 kedua (branch `fix/19-store-connect-gaps`, PR #20, bukan branch ini):
- `src/client/MiawClient.ts:2178`: hapus `(no QR issued)` dari pesan batas pra-login (QR kedaluwarsa juga kena).
- `tests/unit/reconnect-backoff.test.ts`: asersi teks pesan error batas pra-login.
- `CHANGELOG.md` [Unreleased] Fixed: satu entri untuk pesan itu.
- `tasks/{HANDOFF,plan,todo}-19.md`: catat penutupan #27 (`6562d73`).

Sesi 2026-12-08 kedua (branch ini): `tasks/{HANDOFF,plan,todo}.md` saja: keputusan #27, status, langkah berikut.

API (`fix/21-reconnect-attempts-zero`):
- `src/schemas/index.ts:119`: create `clientOptions.reconnectDelay` dibatasi 100–600000, sama dengan PATCH runtime.
- `test/unit/routes/v2-instances-connection.test.ts`: tolak 0/99/600001, terima 100 + `maxReconnectAttempts: 0`.
- `CHANGELOG.md`: batas create + efek `0`.

## 3. Keputusan (juga di plan.md Decisions log)

- Base = branch yang jalan di PROD (`fix/bound-message-store`) agar fix sampai ke kode PROD; PR bertumpuk ke #17 / api#8.
- `0` = tidak pernah reconnect, setara `autoReconnect: false`, termasuk melewatkan restart 515 pasca-pairing.
  Pengecualian 515 ditolak agar arti `0` sederhana; QA membuktikan kredensial tersimpan dan satu `connect()`
  manual menuntaskan login.
- Opsi waktu: `0`/negatif/`NaN` → default (perilaku `0` tidak berubah; negatif dulu lolos).
- Validasi `reconnectDelay` API masuk #21 (permintaan user).
- QA di worktree terisolasi (:3011), bukan :3001: dev-mis :3001 menjalankan stack sqlite #16/#19, dan base PROD
  akan menurunkan store.
- Bug pairing code dipisah ke issue #24 (di luar scope, belum ada pemakai di MaxChat).
- 2026-12-08: #27 ditutup sebagai duplikat #19, tanpa backport, karena #27 rilis bersama #16 (user). Pesan
  `(no QR issued)` masuk PR #20. Pertanyaan ke user ditulis dalam Bahasa Indonesia (koreksi user, ada di memory).
- Commit tanpa trailer `Co-Authored-By` (aturan global user).

## 4. Setengah jadi / known issues

- **#27 selesai (ditutup, duplikat #19)**; plan.md §Addendum tinggal arsip. Catatan lama: Root cause terbukti (probe, tidak di-commit):
  cabang batas `scheduleReconnect()` (`MiawClient.ts:2111-2118` di branch ini) emit `error` tanpa ubah state →
  `reconnecting` tanpa timer sampai watchdog 30 s (`:2184`). Catch `connect()` (`:503-510`) tanpa `else` → tertahan
  `connecting` 30 s bila `autoReconnect: false` / `0`.
- **Tumpang tindih #19**: `origin/fix/19-store-connect-gaps` (PR #20, base `feat/16-sqlite-message-store`, OPEN)
  `a43bc87` + `bd5d4d5` sudah memperbaiki keduanya (`scheduleReconnect()` → boolean; watchdog dilewati saat timer
  pending). Pesan `(no QR issued)` masih ada di sana (`:2178`).
- Plan #27 belum lewat outside voice (pi-review gagal, limit Codex).

- Tidak ada test merah. Tidak ada kode setengah jadi.
- **Tanpa outside coverage**: `pi-review` belum pernah jalan untuk #21 (limit Codex). Buat ulang diff:
  `git diff e577cd2..HEAD -- . ':!tasks'` (core), `git diff d05621e..HEAD` (API).
- `8e17761` (arsip trio #19) sudah ada di origin (dicek 2026-12-08); `589a4c0` (#27) di atasnya, juga sudah di-push.
  Body PR #20 belum menyebut `589a4c0` / #27 (opsional diperbarui).
- #27 ditutup dengan reason "not planned" (bukan label duplicate); komentar menjelaskan duplikat #19.
- Pre-existing di base PROD, diperbaiki #19 (PR #20), bukan #21:
  - `MiawClient.ts:503-510`: catch `connect()` tidak mengubah state → tertahan `connecting` sampai watchdog 30 s;
    timer reconnect memanggil `connect()` yang keluar karena `connecting` → auto-reconnect mati setelah 1 attempt.
  - Watchdog (`MiawClient.ts:2182` dst.) mengubah `reconnecting` → `disconnected` saat backoff > 30 s, padahal
    retry masih jalan (terlihat di QA item 3).
- Issue #24: `maybeRequestPairingCode()` (`MiawClient.ts:572`, dipanggil `:500`) meminta kode sebelum WebSocket
  terbuka → pairing code selalu gagal, 401, session terhapus. `logger.error(msg, err)` juga membuang `err` (pino).
- Prettier: `CHANGELOG.md`, `docs/MIGRATION.md`, `docs/USAGE.md` sudah gagal `prettier --check` di base; tidak diformat ulang.
- Host miaw PROD belum tercatat di infra#4 §3 (`prod-jump` → `ssh miaw`).

## 5. Berikutnya

Tugas berikut: **sisa #21**, menunggu core#17 / api#8 merge.

1. Cek: `gh pr view 17 -R maxchat-id/miaw-core --json state,baseRefName` dan `gh pr view 8 -R maxchat-id/miaw-api --json state`.
   Bila merge: retarget #23 / api#10 ke base baru, cek konflik, jalankan ulang unit + build + lint (§6).
2. (opsional) ulang pi-review diff #21 bila limit Codex pulih (perintah diff di §4).
3. Setelah merge: MC-643 step 4; tutup #21 manual setelah sampai `main`.
4. Saat #19 (PR #20) dan #21 bertemu: konflik di `MiawClient.ts` (close handler, catch `connect()`,
   `scheduleReconnect()`); ambil bentuk #19 (`scheduleReconnect()` boolean) + gerbang `willReconnectAfter()` #21.

## 6. Perintah test

```bash
# core (miaw-core, branch fix/21-reconnect-attempts-zero)
npm test -- tests/unit/reconnect-options.test.ts   # test #21
npm test -- tests/unit/reconnect-backoff.test.ts   # test batas reconnect (#27)
npm test -- tests/unit                              # 29 suite / 548
npm run build && npm run lint

# API (../miaw-api, branch fix/21-reconnect-attempts-zero; core #21 harus sudah di-build)
npx vitest run test/unit/routes/v2-instances-connection.test.ts
npm run test:unit                                   # 36 file / 425
npm run build && npm run lint
```

Jangan jalankan `npm run test:integration` miaw-api di dev-mis (bentrok :3000 backend). Test serial, RAM < 90%.

## 7. Catatan akses

- PROD read-only: `ssh prod-jump` lalu `ssh miaw` (user `max`, `/home/max/miaw/`). Di laptop pakai `command ssh`
  (alias `ssh` = kitten kitty yang butuh TTY).
- dev-mis core `origin` = `biji-dev/miaw-core`; fetch branch maxchat-id lewat URL langsung:
  `git fetch git@github.com:maxchat-id/miaw-core.git <branch>`.
- #19 masih terbuka (T6–T7 di [todo-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/todo-19.md), menunggu #18 merge). Jangan campur dengan branch #21.
