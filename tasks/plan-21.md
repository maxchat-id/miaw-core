# Plan — Issue #21: `maxReconnectAttempts: 0` menjadi `Infinity`

Issue: https://github.com/maxchat-id/miaw-core/issues/21 · Todo: [todo-21.md](todo-21.md) · Handoff: [HANDOFF-21.md](HANDOFF-21.md)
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
