# Plan — Issue #24: pairing code diminta sebelum WebSocket terbuka

Issue: https://github.com/maxchat-id/miaw-core/issues/24 · Todo: [todo-24.md](todo-24.md) · Handoff: [HANDOFF-24.md](HANDOFF-24.md)
Asal: temuan QA #21. Sebelumnya: [HANDOFF-21.md](https://github.com/maxchat-id/miaw-core/blob/fix/21-reconnect-attempts-zero/tasks/HANDOFF-21.md) (branch `fix/21-reconnect-attempts-zero`).

Status: **disetujui user** (A1–A4, 2026-12-07); T1–T3 selesai. Tier: Light (satu alur auth + test). Root cause: jelas dari
baca kode + repro (escape `diagnosing-bugs`).

## Root cause

Baris mengacu ke base PROD `fix/bound-message-store` (`e577cd2`), sama dengan branch ini.

- `connect()` memanggil `maybeRequestPairingCode()` (`src/client/MiawClient.ts:491`) tepat setelah
  `registerSocketEvents()` (`:487`). Method itu (`:563-583`) langsung memanggil `socket.requestPairingCode()`.
- Baileys 7.0.0-rc13 `requestPairingCode()` (`node_modules/.../baileys/lib/Socket/socket.js:593`):
  1. mengisi `creds.me` dan memancarkan `creds.update` (`:598-603`) **sebelum** `sendNode()`;
  2. `sendNode()` gagal karena WebSocket belum terbuka.
- Handshake lalu memilih `generateLoginNode(creds.me.id)` (`socket.js:322`), bukan registrasi.
  WhatsApp menjawab 401 `loggedOut`, dan `handleDisconnect()` menghapus session.
- Event `qr` (`MiawClient.ts:655`) dibuang ketika `usePairingCode` aktif. Padahal event ini titik yang benar
  untuk meminta kode: Baileys hanya memancarkannya setelah WebSocket terbuka dan server meminta registrasi.
- `logger.error("Failed to request pairing code:", err)` (`:581`): pino membuang `err` (argumen kedua dianggap
  argumen format), jadi log tidak memuat penyebabnya.
- Test `tests/unit/pairing-code.test.ts` me-mock `socket.requestPairingCode`, jadi urutannya tidak teruji.

Repro (issue #24): 3/3 percobaan tanpa proxy di dev-mis. Permintaan gagal di +50–94 ms, WebSocket terbuka di
+197–308 ms, lalu `loggedOut`.

## Asumsi (perlu konfirmasi)

- A1 Branch `fix/24-pairing-code-timing` dari `origin/fix/bound-message-store` (base PROD, sama seperti #21).
  PR bertumpuk ke #17. Alternatif: dari `fix/21-reconnect-attempts-zero` bila ingin satu tumpukan. Rekomendasi:
  dari base PROD, karena kode #21 dan #24 tidak bersinggungan.
- A2 Hanya miaw-core. miaw-api sudah meneruskan `pairing_code` (`InstanceManager.ts:520-523`) dan menyajikannya di
  `GET …/authentication/pairing-code`, jadi tidak berubah.
- A3 Kode diminta **sekali per percobaan koneksi**, pada `qr` pertama. Baileys memancarkan `qr` baru tiap ~20 s;
  meminta ulang tiap kali akan membatalkan kode yang sedang diketik user.
- A4 Sesudah 515 (restart pasca-pairing), sesi sudah punya `creds.me` dan `registered`, jadi tidak ada `qr` lagi
  dan tidak ada permintaan ulang. Ini perlu dibuktikan di QA nyata.

## Fix (usulan)

1. Hapus panggilan langsung di `connect()` (`:491`). `maybeRequestPairingCode()` dipanggil dari handler
   `connection.update` saat `qr` datang dan `usePairingCode` aktif. Simpan penanda per percobaan
   (reset di `connect()`), agar permintaan hanya sekali.
2. State saat menunggu kode: `qr_required`, sama seperti alur QR. Sekarang state tertahan `connecting` dan
   hanya miaw-api yang mengubahnya lewat event `pairing_code`. Status yang sama juga membuat watchdog `connecting`
   tidak memutus alur pairing.
3. Log error dengan objek: `this.logger.error({ err }, "Failed to request pairing code")` atau pola yang dipakai
   di file ini (cek dulu sebelum menulis).
4. Tidak menyentuh `creds.me` yang diisi Baileys saat permintaan gagal. Dengan pemicu `qr` kegagalan itu jauh
   lebih jarang. Bila tetap terjadi, perilakunya sama dengan sekarang. Dicatat sebagai risiko sisa, bukan scope.

## Langkah

- T1 Failing test (unit, socket mock dengan `ev` EventEmitter):
  (a) `connect()` tidak memanggil `requestPairingCode` sebelum `qr`;
  (b) `qr` pertama memanggil sekali dan memancarkan `pairing_code`;
  (c) `qr` kedua dan ketiga tidak memanggil lagi;
  (d) `connect()` baru (percobaan berikut) boleh meminta lagi;
  (e) tanpa `usePairingCode`, `qr` tetap memancarkan `qr` (alur QR tidak berubah);
  (f) state `qr_required` setelah `qr` pada mode pairing code;
  (g) `qr` dari socket lama tidak meminta kode di socket baru.
  Sesuaikan 4 test lama di `pairing-code.test.ts` yang memanggil `maybeRequestPairingCode()` langsung.
  → verify: merah sebelum fix.
- T2 Fix sesuai §Fix → verify: T1 hijau, `npm test -- tests/unit` + build + lint hijau.
- T3 Docs: CHANGELOG [Unreleased] Fixed; `docs/USAGE.md` bagian pairing code bila menyebut waktu permintaan.
- T4 Review (pi-review bila limit Codex pulih; kalau tidak, laporkan tanpa outside coverage).
- T5 QA dev-mis di worktree terisolasi (:3011, seperti #21): pairing code sungguhan dengan nomor test →
  kode terbit, dimasukkan di HP, 515, `connected`. Lalu logout perangkat QA.
- T6 PR (base `fix/bound-message-store`), Delivery Desk bila diminta.
- T7 Kode kedaluwarsa (ditambahkan 2026-12-07 atas permintaan user, opsi 2): socket aktif tutup setelah kode
  diminta dan bukan 515 → `invalidateSessionData()`, state `disconnected`, tanpa reconnect, tanpa `loggedOut`
  palsu; `connect()` berikutnya menerbitkan kode baru. miaw-api: kosongkan `lastPairingCode` saat `disconnected`.
  Test (h)–(m) + test API → QA dev-mis (biarkan kode kedaluwarsa, lalu kode kedua dipakai).

## Decisions log

- 2026-12-07 User setujui A1–A4 tanpa perubahan.
- 2026-12-07 Penanda `pairingCodeRequested` diletakkan di dalam `maybeRequestPairingCode()` (bukan di handler
  `qr`), jadi 4 test guard lama tidak perlu diubah. Reset di `connect()` setelah `connectionAttemptGeneration`.
- 2026-12-07 Tambah test (g) + guard `socket === this.socket` hanya di cabang pairing code: `connect()` saat
  `qr_required` tidak menutup socket lama, dan `qr` socket lama akan meminta kode di socket baru yang belum terbuka.
- 2026-12-07 Log: `logger.error({ err }, msg)`.
- 2026-12-07 T7 masuk #24 (gejala sama: `loggedOut` + session terhapus). User pilih opsi 2 (berhenti bersih,
  kode baru hanya lewat `connect()`) karena tiap permintaan kode memberi notifikasi ke HP; kode otomatis = spam
  dan risiko batas WhatsApp. A2 gugur: PR pendamping miaw-api (`fix/24-pairing-code-expiry`). File ini belum punya pola objek-pertama, ini yang pertama.
