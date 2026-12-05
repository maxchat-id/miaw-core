# Plan — Issue #15: batasi store pesan miaw

## Goal

miaw-api tidak lagi crash karena memori: store pesan terbatas, file lama besar dipangkas saat
start tanpa dimuat penuh, tulis disk ter-throttle, reply ke pesan terbuang tetap terkirim.
Fix sudah ada di branch `fix/bound-message-store` (core + api). Rencana ini memverifikasi,
me-review, dan mengirimkannya.

## Root cause (dari issue, escape: log PROD jelas)

1. Store tanpa batas — semua pesan + payload mentah WA disimpan di memori dan `messages.json`;
   start memuat seluruh file → heap ±2,7 GB dalam 80 detik.
2. Tulis ulang penuh per pesan — `JSON.stringify` seluruh store tiap pesan baru (lanjutan #8);
   3 dari 8 crash di stringify, disk 16 MB/s.

## Scope (dari issue)

In:
- Batas 500/chat, 10.000/nomor, via env. Pesan terakhir tiap chat + pesan poll selalu disimpan.
- Pangkas `messages.json` besar saat start secara streaming; asli → `messages.json.untrimmed`.
- Tulis store maks 1x/10 detik.
- Thumbnail media tidak disimpan (env untuk aktifkan lagi).
- Reply ke pesan yang tidak ada di store → terkirim tanpa quote.

Out: webhook-less instance, instanceId di log dekripsi, alert offline, PM2 `kill_timeout`,
cleanup PROD, penyebab logout, split proses / pindah ke DB.

## Verifikasi per titik

| Titik | Cek |
|---|---|
| Batas store | unit `message-store-limits.test.ts`: 501 pesan/chat → 500; 10.001/nomor → 10.000; last-per-chat + poll bertahan |
| Pangkas streaming | file sintetis ±150 MB: heap puncak saat load jauh < ukuran file; `.untrimmed` ada; hasil valid JSON |
| Throttle tulis | banjir pesan 30 detik → ≤ 4 tulis; flush saat shutdown/dispose tidak hilang data |
| Thumbnail | `jpegThumbnail` tidak ada di file; env on → ada |
| Quote fallback (api) | `quoted-not-stored.test.ts`; v1 + v2 send dengan quotedId tak dikenal → 200, tanpa quote |
| Regresi | edit/hapus/reaction/poll vote/Load Older masih menemukan pesan terbaru; restart tanpa QR |

## Review fokus (Impact Analysis)

- Pemanggil `messagesStore` di `MiawClient.ts`: getMessages, Load Older (#6), edit/delete/react,
  poll vote decrypt, LID resolution — semua masih dapat pesan yang mereka butuhkan.
- Interaksi dengan persistence #11 (`f22e9bc`): tidak ada dua jalur tulis; timer dibersihkan di
  dispose/logout/clearSession; `clearSession` juga hapus `.untrimmed`?
- Race: flush throttled vs dispose vs logout (file ditulis ulang setelah session dihapus?).
- File korup / setengah tertulis saat crash → start tetap jalan (tulis atomik tmp+rename?).
- Env parsing di api: nilai invalid/0/negatif → default, bukan unbounded.
- Merge dengan PR #14: bersih secara teks; cek semantik di reconnect path.

## Deploy

1. PR core → `feat/miaw-maxchat-integration`; PR api → `main`. Body pakai format MaxChat + self test.
2. dev-mis: checkout core branch, `pnpm install` di api, restart (:3001). Jangan jalankan suite
   integrasi di sana. QA pakai TC #1–#10 di issue.
3. PROD: lewat `maxchat-prod-deploy`, setelah QA PASS + persetujuan lead. Snapshot sesi dulu.
   File `.untrimmed` akan muncul per nomor — rencanakan disk & cleanup terpisah.

## Risiko

- Pesan lama hilang dari store → fitur yang butuh pesan lama (quote, edit lama) degrade. Diterima
  oleh scope; fallback quote menutup kasus utama.
- Disk: `.untrimmed` menggandakan pemakaian sesaat untuk nomor besar.
