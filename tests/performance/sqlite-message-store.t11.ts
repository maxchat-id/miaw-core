/**
 * Issue #16 T11 measurements for the sqlite message store, outside the jest suite.
 *
 *   node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts crash [rounds]
 *   node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts migrate [targetMb]
 *   node --expose-gc --import tsx tests/performance/sqlite-message-store.t11.ts soak [minutes]
 *
 * Each prints one JSON line of results at the end.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, createWriteStream, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { SqliteMessageStore } from "../../src/utils/sqlite-message-store.js";
import type { MiawMessage } from "../../src/types/index.js";

const SELF = fileURLToPath(import.meta.url);
const LIMITS = { maxMessagesPerChat: 500, maxStoredMessages: 10_000 };
const MB = 1024 * 1024;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (n: number) => Math.round(n * 10) / 10;

/** A group message shaped like what the memory store wrote, raw included (~1.5 KB). */
function groupMessage(chat: number, n: number, timestamp: number): MiawMessage {
  const from = `1203630${String(chat).padStart(11, "0")}@g.us`;
  const participant = `62812${String((n * 7919) % 1e7).padStart(7, "0")}@s.whatsapp.net`;
  const id = `3EB0${chat.toString(16).padStart(6, "0")}${n.toString(16).padStart(10, "0")}`;
  const text = `pesan ${n} di grup ${chat}: ` + "lorem ipsum dolor sit amet ".repeat(6);
  return {
    id,
    from,
    senderPhone: participant.split("@")[0],
    senderName: `Member ${n % 300}`,
    text,
    timestamp,
    isGroup: true,
    participant,
    fromMe: false,
    type: "text",
    raw: {
      key: { remoteJid: from, fromMe: false, id, participant },
      messageTimestamp: timestamp,
      pushName: `Member ${n % 300}`,
      broadcast: false,
      message: {
        extendedTextMessage: {
          text,
          contextInfo: {
            stanzaId: `3EB0${(n - 1).toString(16).padStart(16, "0")}`,
            participant,
            quotedMessage: { conversation: "pesan sebelumnya ".repeat(10) },
          },
        },
        messageContextInfo: {
          deviceListMetadata: { senderKeyHash: "a".repeat(28), senderTimestamp: timestamp },
          deviceListMetadataVersion: 2,
          messageSecret: "b".repeat(44),
        },
      },
      verifiedBizName: null,
    },
  };
}

// ---------------------------------------------------------------- crash

/** Child: write messages until killed, reporting each committed count on stdout. */
async function crashChild(dir: string, mode: string): Promise<void> {
  const store = new SqliteMessageStore({ dir, cacheLimits: LIMITS });
  store.open();
  if (mode === "migrate") {
    await store.migrate({ onProgress: ({ read }) => writeSync(1, `${read}\n`) });
    writeSync(1, "done\n");
    return;
  }
  let n = store.stats().messages;
  for (;;) {
    for (let i = 0; i < 50; i++, n++) store.put(groupMessage(n % 40, n, 1_700_000_000 + n));
    writeSync(1, `${n}\n`);
    if (n % 1000 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Run the child and SIGKILL it after `afterMs`; the last count it reported. */
function killChild(dir: string, mode: string, afterMs: number): Promise<{ reported: number; done: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", SELF, "crash-child", dir, mode], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let reported = 0;
    let done = false;
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (line === "done") done = true;
        else if (line) reported = Number(line);
      }
    });
    // Count from the first write, not from process start (tsx boot time varies).
    let timer: NodeJS.Timeout | undefined;
    child.stdout.once("data", () => {
      timer = setTimeout(() => child.kill("SIGKILL"), afterMs);
    });
    child.on("exit", () => {
      clearTimeout(timer);
      resolve({ reported, done });
    });
  });
}

function integrity(dir: string): string {
  const db = new DatabaseSync(join(dir, "messages.db"));
  try {
    return (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
  } finally {
    db.close();
  }
}

async function crash(rounds: number): Promise<void> {
  const results = { putRounds: 0, putLost: 0, migrateRounds: 0, migrateKilledMidway: 0, failures: [] as string[] };

  // Live writes: everything put() returned for before the kill is there after reopening.
  const dir = mkdtempSync(join(tmpdir(), "miaw-t11-crash-"));
  for (let i = 0; i < rounds; i++) {
    const { reported } = await killChild(dir, "put", 300 + Math.random() * 1500);
    const check = integrity(dir);
    const store = new SqliteMessageStore({ dir, cacheLimits: LIMITS });
    store.open();
    const stored = store.stats().messages;
    store.close();
    results.putRounds++;
    if (check !== "ok") results.failures.push(`put round ${i}: integrity ${check}`);
    if (stored < reported) {
      results.putLost += reported - stored;
      results.failures.push(`put round ${i}: reported ${reported}, stored ${stored}`);
    }
  }
  rmSync(dir, { recursive: true, force: true });

  // Migration: killed mid-import, the next run resumes and ends with every message.
  const total = 60_000;
  for (let i = 0; i < Math.max(1, Math.floor(rounds / 4)); i++) {
    const mdir = mkdtempSync(join(tmpdir(), "miaw-t11-crashmig-"));
    await writeStoreFile(join(mdir, "messages.json"), total, 200);
    let killedMidway = false;
    for (let attempt = 0; attempt < 20; attempt++) {
      const { reported, done } = await killChild(mdir, "migrate", 200 + Math.random() * 400);
      if (integrity(mdir) !== "ok") results.failures.push(`migrate round ${i}: integrity`);
      if (done) break;
      if (reported > 0) killedMidway = true;
    }
    const store = new SqliteMessageStore({ dir: mdir, cacheLimits: LIMITS });
    store.open();
    await store.migrate();
    const stored = store.stats().messages;
    store.close();
    results.migrateRounds++;
    if (killedMidway) results.migrateKilledMidway++;
    if (stored !== total) results.failures.push(`migrate round ${i}: stored ${stored} of ${total}`);
    rmSync(mdir, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ test: "crash", ...results }));
}

// ---------------------------------------------------------------- migrate

/** Write a messages.json of `count` messages over `chats` chats; resolves to its size. */
async function writeStoreFile(file: string, count: number, chats: number): Promise<number> {
  const out = createWriteStream(file);
  const write = (text: string) =>
    out.write(text) ? undefined : new Promise<void>((resolve) => out.once("drain", resolve));
  const perChat = Math.ceil(count / chats);
  await write("{");
  let n = 0;
  for (let chat = 0; chat < chats && n < count; chat++) {
    const messages: string[] = [];
    for (let i = 0; i < perChat && n < count; i++, n++) {
      messages.push(JSON.stringify(groupMessage(chat, n, 1_700_000_000 + n)));
    }
    const jid = groupMessage(chat, 0, 0).from;
    await write(`${chat ? "," : ""}${JSON.stringify(jid)}:[${messages.join(",")}]`);
  }
  await write("}");
  await new Promise((resolve) => out.end(resolve));
  return statSync(file).size;
}

async function migrate(targetMb: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "miaw-t11-migrate-"));
  const otherDir = mkdtempSync(join(tmpdir(), "miaw-t11-other-"));
  const messageBytes = JSON.stringify(groupMessage(1, 1, 1)).length + 1;
  const count = Math.round((targetMb * MB) / messageBytes);
  const fileBytes = await writeStoreFile(join(dir, "messages.json"), count, 2000);

  // Another instance with history of its own, opened while the import runs.
  const other = new SqliteMessageStore({ dir: otherDir, cacheLimits: LIMITS });
  other.open();
  other.transaction(() => {
    for (let n = 0; n < 20_000; n++) other.put(groupMessage(n % 100, n, 1_700_000_000 + n));
  });
  other.close();
  // Baseline: the same open with nothing else running.
  const baselineStarted = performance.now();
  const baseline = new SqliteMessageStore({ dir: otherDir, cacheLimits: LIMITS });
  baseline.open();
  const otherOpenBaselineMs = performance.now() - baselineStarted;
  baseline.close();

  global.gc?.();
  const baseHeap = process.memoryUsage().heapUsed;
  const baseRss = process.memoryUsage().rss;
  let peakHeap = baseHeap;
  let peakRss = baseRss;
  const sampler = setInterval(() => {
    const { heapUsed, rss } = process.memoryUsage();
    peakHeap = Math.max(peakHeap, heapUsed);
    peakRss = Math.max(peakRss, rss);
  }, 20);

  // Event-loop lag of the import alone: a 10 ms timer's lateness, leaving out
  // ticks that overlap the other instance's (synchronous) open below.
  const lags: number[] = [];
  let probe: [number, number] = [0, 0];
  let expected = performance.now() + 10;
  let lagTimer: NodeJS.Timeout;
  const tick = () => {
    const now = performance.now();
    const overlapsProbe = expected - 10 < probe[1] && now > probe[0];
    if (!overlapsProbe) lags.push(Math.max(0, now - expected));
    expected = now + 10;
    lagTimer = setTimeout(tick, 10);
  };
  lagTimer = setTimeout(tick, 10);
  const store = new SqliteMessageStore({ dir, cacheLimits: LIMITS });
  store.open();
  const started = performance.now();
  const migration = store.migrate();

  // "Startup of another instance": open + warm its store, and a timer, during the import.
  await sleep(1000);
  const openStarted = performance.now();
  const otherAgain = new SqliteMessageStore({ dir: otherDir, cacheLimits: LIMITS });
  otherAgain.open();
  const otherOpenMs = performance.now() - openStarted;
  probe = [openStarted, performance.now()];
  const timerStarted = performance.now();
  await sleep(100);
  const timerLateMs = performance.now() - timerStarted - 100;

  const imported = await migration;
  const migrateMs = performance.now() - started;
  clearTimeout(lagTimer!);
  clearInterval(sampler);
  lags.sort((a, b) => a - b);
  const percentile = (p: number) => lags[Math.min(lags.length - 1, Math.floor((p / 100) * lags.length))];
  const stored = store.stats().messages;
  const dbBytes = statSync(store.file).size;
  store.close();
  otherAgain.close();
  rmSync(dir, { recursive: true, force: true });
  rmSync(otherDir, { recursive: true, force: true });

  console.log(
    JSON.stringify({
      test: "migrate",
      node: process.versions.node,
      fileMb: round(fileBytes / MB),
      messages: count,
      imported,
      stored,
      dbMb: round(dbBytes / MB),
      seconds: round(migrateMs / 1000),
      messagesPerSecond: Math.round(count / (migrateMs / 1000)),
      heapPeakOverBaseMb: round((peakHeap - baseHeap) / MB),
      rssPeakOverBaseMb: round((peakRss - baseRss) / MB),
      lagP50Ms: round(percentile(50)),
      lagP99Ms: round(percentile(99)),
      lagMaxMs: round(lags[lags.length - 1]),
      lagSamples: lags.length,
      otherOpenMs: round(otherOpenMs),
      otherOpenBaselineMs: round(otherOpenBaselineMs),
      otherTimerLateMs: round(timerLateMs),
    })
  );
}

// ---------------------------------------------------------------- soak

async function soak(minutes: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "miaw-t11-soak-"));
  const store = new SqliteMessageStore({ dir, cacheLimits: LIMITS });
  store.open();

  // 200 groups, ~300 messages/s in bursts; retention keeps the last 5 simulated minutes
  // (1 simulated second per message tick), pruned every 30 s as the hourly timer would.
  const RATE = 300;
  const CHATS = 200;
  const KEEP_SECONDS = 5 * 60 * RATE;
  let n = 0;
  let pruned = 0;
  const samples: { minute: number; rssMb: number; heapMb: number; messages: number }[] = [];
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const end = Date.now() + minutes * 60_000;
  const started = Date.now();
  let nextSample = started;
  let nextPrune = started + 30_000;

  while (Date.now() < end) {
    for (let i = 0; i < RATE / 10; i++, n++) {
      // A skewed flood: a few groups get most of the traffic.
      const chat = Math.random() < 0.7 ? n % 5 : n % CHATS;
      store.put(groupMessage(chat, n, 1_700_000_000 + n));
    }
    if (Date.now() >= nextPrune) {
      nextPrune += 30_000;
      pruned += await store.prune(1_700_000_000 + n - KEEP_SECONDS);
    }
    if (Date.now() >= nextSample) {
      nextSample += 60_000;
      global.gc?.();
      const { rss, heapUsed } = process.memoryUsage();
      samples.push({
        minute: Math.round((Date.now() - started) / 60_000),
        rssMb: round(rss / MB),
        heapMb: round(heapUsed / MB),
        messages: store.stats().messages,
      });
      console.error(JSON.stringify(samples[samples.length - 1]));
    }
    await sleep(100);
  }
  lag.disable();

  const rss = samples.map((s) => s.rssMb);
  const half = Math.floor(rss.length / 2);
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
  const firstHalf = avg(rss.slice(1, half)); // minute 0 is before the store fills
  const secondHalf = avg(rss.slice(half));
  const dbBytes = statSync(store.file).size;
  store.close();
  rmSync(dir, { recursive: true, force: true });
  console.log(
    JSON.stringify({
      test: "soak",
      minutes,
      written: n,
      pruned,
      dbMb: round(dbBytes / MB),
      rssFirstHalfMb: round(firstHalf),
      rssSecondHalfMb: round(secondHalf),
      rssGrowthPercent: round(((secondHalf - firstHalf) / firstHalf) * 100),
      rssMaxMb: Math.max(...rss),
      lagP99Ms: round(lag.percentile(99) / 1e6),
      samples,
    })
  );
}

const [command, arg1, arg2] = process.argv.slice(2);
switch (command) {
  case "crash-child":
    await crashChild(arg1, arg2);
    break;
  case "crash":
    await crash(Number(arg1 ?? 20));
    break;
  case "migrate":
    await migrate(Number(arg1 ?? 150));
    break;
  case "soak":
    await soak(Number(arg1 ?? 60));
    break;
  default:
    console.error("usage: crash [rounds] | migrate [targetMb] | soak [minutes]");
    process.exit(1);
}
