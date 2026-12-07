# HANDOFF — Issue #21: `maxReconnectAttempts: 0` menjadi `Infinity`

> **Diarsipkan 2026-12-07** (trio aktif pindah ke #24, branch `fix/24-pairing-code-timing`). #21 belum tutup: retarget + merge menunggu core#17 / api#8.

Issue: https://github.com/maxchat-id/miaw-core/issues/21 · PR: https://github.com/maxchat-id/miaw-core/pull/23 + https://github.com/maxchat-id/miaw-api/pull/10
Delivery Desk: https://delivery.maxchat.dev/features/MC-643
Plan: [plan-21.md](plan-21.md) · Todo: [todo-21.md](todo-21.md) · Sebelumnya: [HANDOFF-19.md](https://github.com/maxchat-id/miaw-core/blob/fix/19-store-connect-gaps/tasks/HANDOFF-19.md) (branch `fix/19-store-connect-gaps`)
Branch: `fix/21-reconnect-attempts-zero` di core dan API, dari `origin/fix/bound-message-store` (core `e577cd2`, API `d05621e`), sudah di-push.

## 1. Status (sesi 2026-12-07 selesai)

**Coding #21 selesai.** plan.md: T0–T5 + QA dev-mis selesai. Sisa hanya administrasi setelah PR di bawahnya
merge (core#17, api#8).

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
- Commit tanpa trailer `Co-Authored-By` (aturan global user).

## 4. Setengah jadi / known issues

- Tidak ada test merah. Tidak ada kode setengah jadi.
- **Tanpa outside coverage**: `pi-review` belum pernah jalan untuk #21 (limit Codex). Buat ulang diff:
  `git diff e577cd2..HEAD -- . ':!tasks'` (core), `git diff d05621e..HEAD` (API).
- `8e17761` (arsip trio #19) di branch `fix/19-store-connect-gaps` **belum di-push**; link `HANDOFF-19.md` /
  `todo-19.md` di trio ini baru hidup setelah push.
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

Tugas berikut: tunggu core#17 dan api#8 merge, lalu bawa #21 ke merge.

1. Cek status: `gh pr view 17 -R maxchat-id/miaw-core --json state,baseRefName` dan
   `gh pr view 8 -R maxchat-id/miaw-api --json state,baseRefName`. Setelah merge: retarget #23 ke base #17
   (`feat/miaw-maxchat-integration`) dan api#10 ke `main`; pastikan diff hanya berisi commit #21.
2. Opsional sebelum merge: ulang `pi-review` (cross-model) bila limit Codex pulih; verifikasi tiap temuan ke kode.
3. Setelah merge: Delivery Desk MC-643 step 4 (Merge; `booking_ref` masih owed); tutup #21 manual setelah sampai
   `main` (`Closes` tidak jalan di base non-default).

## 6. Perintah test

```bash
# core (miaw-core, branch fix/21-reconnect-attempts-zero)
npm test -- tests/unit/reconnect-options.test.ts   # test #21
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
