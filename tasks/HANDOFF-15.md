# HANDOFF — Issue #15: miaw-api crash berulang karena store pesan tanpa batas

Issue: https://github.com/maxchat-id/miaw-core/issues/15 (assignee: mishbah, status Ready)
Plan: [plan-15.md](plan-15.md) · Todo: [todo-15.md](todo-15.md)

> **Diarsipkan 2026-12-04.** User: issue ini sudah dikerjakan. Lanjutan: #16 (SQLite) di
> [HANDOFF-16.md](HANDOFF-16.md). Todo di bawah tidak dilacak lagi di sini.

## Situasi (2026-12-04)

- PROD miaw-api (v1.5.0 + core `maxchat-v1.12.0`) crash `Reached heap limit` 887x sejak 1 Des.
  Pemicu: 5 nomor `bank-mandiri`, `messages.json` 160–190 MB/nomor. Sudah dihapus 3 Des 16:28,
  tapi masalah dasar (store tanpa batas + tulis ulang penuh) masih ada untuk semua tenant.
- **Fix sudah ditulis oleh iqbalmnaufal**, belum ada PR ("PR nyusul"):
  - core: `origin/fix/bound-message-store` @ `ac17241` — 1 commit di atas `feat/miaw-maxchat-integration`
    (`maxchat-v1.12.0`). Baru: `src/utils/message-store.ts`, `tests/unit/message-store-limits.test.ts`;
    ubah `MiawClient.ts`, `constants/{cache,timeouts}.ts`, `types/index.ts`.
  - api: `origin/fix/bound-message-store` @ `d05621e` — di atas `origin/main`. Env limit di
    `src/config/index.ts`, quote fallback di `routes/messaging.ts` + `routes/v2/messaging-send.ts`,
    flush di `server.ts`/`InstanceManager.ts`.
- Core branch merge bersih dengan PR #14 (`fix/13-post-pairing-reconnect`) — dicek `git merge-tree`.
- Self-test iqbal (lokal): 170 MB/nomor + banjir grup → 0 crash, 150/150 kirim ok; nomor asli restart tanpa QR.

## Asumsi (konfirmasi ke user)

1. Peran kita = **review, verifikasi, PR, deploy** fix iqbal — bukan tulis ulang.
2. PR core base `feat/miaw-maxchat-integration`; PR api base `main`.
3. Pembersihan file besar di PROD + `kill_timeout` PM2 = out of scope, butuh persetujuan lead.

## Catatan

- Branch lokal sekarang `fix/issue-8-message-store-persistence` (sudah merged sebagai #11).
  Ada perubahan belum commit di `package.json` (`jest --runInBand`) — bukan bagian #15.
- Tier: **Full** (hot module: persistence + MiawClient, multi-repo core+api).
- miaw-api pakai `"miaw-core": "file:../miaw-core"` → di server, core harus di-checkout dulu, lalu
  `pnpm install` sebelum restart (lihat memori dev-mis).

## Next task

T1 di [todo-15.md](todo-15.md): checkout kedua branch, build + full suite hijau.
