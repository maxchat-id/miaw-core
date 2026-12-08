# HANDOFF — Issue #24: pairing code diminta sebelum WebSocket terbuka

Issue: https://github.com/maxchat-id/miaw-core/issues/24
Plan: [plan-24.md](plan-24.md) · Todo: [todo-24.md](todo-24.md) · Sebelumnya: [HANDOFF.md](https://github.com/maxchat-id/miaw-core/blob/fix/21-reconnect-attempts-zero/tasks/HANDOFF.md) (branch `fix/21-reconnect-attempts-zero`)
Branch: `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (`e577cd2`), di-push ke `origin`.

## 1. Status

2026-12-07: **T1–T7 selesai.** PR https://github.com/maxchat-id/miaw-core/pull/25 + pendamping
https://github.com/maxchat-id/miaw-api/pull/11 (keduanya base `fix/bound-message-store`, retarget setelah #17 merge).
QA: issue #24 komentar 7483500107 (timing) dan 7484607250 (kode kedaluwarsa).

| Langkah | Hasil |
|---|---|
| T1 | 7 test (a)–(g) di `tests/unit/pairing-code.test.ts`, merah sebelum fix: (a), (d), (f), (g) |
| T2 | Kode diminta di `qr` pertama per percobaan (`pairingCodeRequested`, reset di `connect()`), hanya dari socket aktif; state `qr_required`; log `{ err }`. Unit 519/519, build, lint hijau |
| T3 | CHANGELOG [Unreleased] Fixed + paragraf di `docs/USAGE.md` §Pairing Code |
| T4 | pi-review gagal (limit Codex). Self-review tanpa outside coverage, lihat §2 |
| T5 | QA dev-mis :3011 PASS, lihat §2 |
| T6 | PR #25, komentar QA di #24, umur kode dicatat di `docs/USAGE.md` (`db6c602`) |
| T7 | Kode kedaluwarsa → `disconnected` tanpa reconnect/`loggedOut` palsu, creds dibuang (`10b4a3a`); api#11 `9d9cbd3` kosongkan `lastPairingCode` saat `disconnected`. Core 525/525, API 422/422. QA PASS |

## 2. Temuan

- Root cause dan fix: lihat plan.md.
- Test (g): `connect()` saat `qr_required` membuat socket baru tanpa menutup yang lama (pre-existing). `qr` socket lama
  dulu akan meminta kode di socket baru sebelum WS-nya terbuka. Guard hanya di cabang pairing; mode QR tidak diubah.
- miaw-api (A2) aman: `connectIfIdle` hanya `connect()` saat `disconnected`; `pairing_code` sudah set `qr_required`.
- Self-review, non-blocking: (1) permintaan gagal tidak di-retry dalam percobaan yang sama (sama seperti dulu);
  (2) permintaan in-flight dari socket lama bisa memancarkan kode basi setelah `connect()` baru (jarang).
- QA T5 (worktree core `fix/24` + API `fix/bound-message-store` `d05621e`, :3011, nomor 6289521850468):
  - Percobaan 1: kode terbit 63 ms setelah `qr_required` (+1,26 s dari `connecting`), tanpa `loggedOut`
    (sebelum fix: gagal 3/3). User memasukkan kode di menit ~2; HP bilang kedaluwarsa. Baileys sempat
    `companion_finish` (`registered: true`, 20:20:03) tapi `pair-success` tidak datang. Ref QR habis
    (60 s + 5×20 s ≈ 2 m 40 s) → `timedOut` → reconnect dengan `creds.me` → `loggedOut` → session dihapus.
    Umur kode terikat socket yang menerbitkannya. Perilaku Baileys, bukan regresi; kandidat catatan docs.
  - Percobaan 2: kode 20:21:31, dimasukkan segera → 515 20:21:55 → `connected` 20:21:59. Sesudah 515 tidak ada
    `qr_required` / kode baru (A4 terbukti), stabil >35 s, GET pairing-code 404.
  - Cleanup: `DELETE …/authentication` (loggedOut, sessionCleared), API :3011 dimatikan, worktree + `qa/24` +
    bundle dihapus. :3001 tidak disentuh (online, restart 7, `/health` 200). Log QA: dev-mis `/tmp/qa24-api.log`.

## 3. Keputusan

- T7 masuk #24, opsi 2 (berhenti bersih; kode baru hanya lewat `connect()`), karena tiap permintaan kode memberi
  notifikasi ke HP. A2 gugur: ada PR pendamping miaw-api #11.
- Umur kode dari QA: ~40 s berhasil, ~1 m 46 s ditolak. Docs: "about a minute".
- Catatan untuk tim dashboard: halaman pairing code jangan polling `connect` (`connectIfIdle` connect ulang saat
  `disconnected` → kode baru tiap poll). Connect hanya lewat tombol "Minta kode baru".

- A1–A4 disetujui tanpa perubahan. Detail implementasi di plan.md §Decisions log.

## 4. Berikutnya

1. Tunggu review PR core#25 + api#11; retarget keduanya setelah #17 merge. Merge core dulu.
   Cek 2026-12-07 (sesi baru): core#17, core#25, api#8, api#11 semua OPEN, 0 review, 0 komentar.
2. Delivery Desk: **MC-644** (module `Omnichannel/Miaw Core`, step 3 Build, link sudah di body issue #24).
   Soft warning `MODULE_HELD`: Athiq juga memegang module ini. Link DD belum ada di body PR #25 / api#11.
3. api#11 + `lastQr`: dikosongkan juga saat `disconnected` (`d40e2cc`, di-push 2026-12-08), test + CHANGELOG,
   body PR diperbarui. Vitest 423/423, build, lint, prettier hijau. QA dev-mis :3011 PASS 2026-12-08
   (komentar #24 7505264303): sebelum fix QR basi tetap 200 setelah `DELETE …/connection`, sesudah fix 404;
   `autoReconnect: false` + QR habis → `timedOut` → `disconnected` → 404. Log dev-mis `/tmp/qa24b-api-*.log`.
4. Socket lama saat `connect()` di `qr_required`: issue terpisah core#26 (di luar scope #24).
5. Temuan QA, issue core#27 (butuh keputusan desain, lihat issue): sesi QR yang belum pernah pair, dengan opsi default, berhenti retry setelah
   `PRELOGIN_MAX_RECONNECT_ATTEMPTS` (5) tapi state tetap `reconnecting` (bukan `disconnected`), jadi QR cache juga tetap.

## 5. Catatan

- `HANDOFF.md` di root repo adalah sisa issue #8, bukan trio aktif.

- #21: coding selesai, PR #23 + api#10 menunggu core#17 / api#8 merge. Lihat `tasks/HANDOFF.md` di branch `fix/21` (trio aktif, juga memuat #27).
- QA pairing butuh nomor test (6289521850468 dipakai di QA #21; juga ter-pair ke instance tenant di dev-mis
  :3001, aman ditambah perangkat). QA dev-mis di worktree :3011, jangan sentuh :3001 (stack sqlite #16/#19).
- Akses dev-mis: `command ssh dev-mis` (alias `ssh` = kitten kitty, butuh TTY). Core `origin` di dev-mis =
  `biji-dev`; fetch branch maxchat-id lewat URL langsung.
