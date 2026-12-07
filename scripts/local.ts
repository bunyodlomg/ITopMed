/**
 * `npm run local` — runs ITop Med on ONE computer for the whole clinic network.
 * `npm run app` starts this same server hidden in the background.
 *
 *   this computer ──http://127.0.0.1:3000──┐
 *   phones, tablets, other PCs             ├─► proxy (this script) ─► next start on 127.0.0.1:3100
 *     ──https://<this-pc-ip>:3443──────────┤        (production build)
 *     ──http://<this-pc-ip>[:80|:3443]─────┘  → "connect this device" page or redirect to HTTPS
 *   + embedded PostgreSQL + notification worker
 *
 * It is a supervisor: the database, the app and the worker are restarted
 * automatically if they stop, the app is restarted if it stops answering, and
 * the certificate follows the computer's IP address while running. Children
 * are started with `node` directly (no cmd.exe/npx), so closing a terminal
 * window never stops the server.
 *
 * HTTPS is required on other devices: session cookies are `Secure` in
 * production and phones only install the app from a secure origin. The
 * certificate comes from a private certificate authority created here on the
 * first run (.data/certs, never committed); each device trusts it once via the
 * /connect page. The CA private key never leaves this computer.
 *
 * Options: --build (force a fresh production build), --port 3443.
 */
import dotenv from "dotenv";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import pg from "pg";
import { ensureCertificates as issueCertificates } from "./lib/certs";
import { startEmbeddedDb } from "./lib/embedded-db";
import { createEnvFile } from "./lib/env-file";
import { applyMigrations, pendingMigrations } from "./lib/migrate";
import { createBackup, backupKey } from "./lib/backup";
import { BAD_MARK, EXE, installedVersions, pruneVersions, readBuildInfo, stageUpdate, UPDATE_BASE_URL } from "./lib/auto-update";
import { lanAddresses } from "../src/server/local/lan";

/**
 * Packaged Windows app (ITM_PACKAGED=1, see scripts/package/build-win.ts): the
 * program folder (ITM_ROOT) holds a prebuilt app and its own Node runtime; all
 * data lives in ITM_HOME (%LOCALAPPDATA%\ITopMed) - settings, database,
 * certificates, logs, backups - so replacing the program folder updates the app
 * without touching data. From a source checkout everything stays in the project.
 */
const PACKAGED = process.env.ITM_PACKAGED === "1";
const ROOT = PACKAGED ? process.env.ITM_ROOT! : process.cwd();
const DATA = PACKAGED ? process.env.ITM_HOME! : path.join(ROOT, ".data");
if (PACKAGED) {
  if (createEnvFile(path.join(DATA, ".env"))) console.log("Created the settings of this computer (first start).");
  dotenv.config({ path: path.join(DATA, ".env"), quiet: true });
} else {
  dotenv.config({ quiet: true });
}
const CERTS = path.join(DATA, "certs");
const args = process.argv.slice(2);
const PUBLIC_PORT = Number(args[args.indexOf("--port") + 1] || 0) || 3443;
const LOOPBACK_PORT = 3000; // what the desktop window and this computer's browser open
const APP_PORT = 3100; // next start, internal only
const DB_PORT = Number(process.env.DEV_PG_PORT ?? 54329);
const PID_FILE = path.join(DATA, "local.pid");
const STOP_FILE = path.join(DATA, "local.stop");
const STATUS_FILE = path.join(DATA, "local.status.json");
const NODE = process.execPath;
const bin = {
  next: path.join(ROOT, "node_modules", "next", "dist", "bin", "next"),
  prisma: path.join(ROOT, "node_modules", "prisma", "build", "index.js"),
  tsx: path.join(ROOT, "node_modules", "tsx", "dist", "cli.mjs"),
};
const isWin = process.platform === "win32";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

/* ---------------------------------------------------------------- certificates */

/** Private CA (once, 10 years) + server certificate for localhost and every LAN address (re-issued when they change). Pure Node: no OpenSSL needed. */
function ensureCertificates(ips: string[]) {
  const host = os.hostname().toLowerCase();
  return issueCertificates(CERTS, ["localhost", host, `${host}.local`], ["127.0.0.1", ...ips], log);
}

/* ---------------------------------------------------------------- build */

/** True when there is no production build, or the code changed since it was made (e.g. after `git pull`). */
function buildIsStale(): boolean {
  const stamp = path.join(ROOT, ".next", "BUILD_ID");
  if (!fs.existsSync(stamp)) return true;
  const built = fs.statSync(stamp).mtimeMs;
  const newer = (p: string): boolean => {
    if (!fs.existsSync(p)) return false;
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.mtimeMs > built;
    return fs.readdirSync(p).some((n) => newer(path.join(p, n)));
  };
  return ["src", "messages", "public", "prisma/schema.prisma", "package.json", "next.config.ts"].some((p) => newer(path.join(ROOT, p)));
}

/** Runs a node script to completion, with its output in this log. */
function runOnce(label: string, argv: string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) => {
    const c = spawn(NODE, argv, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = (b: Buffer) => b.toString().split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${label}] ${l}`));
    c.stdout.on("data", out);
    c.stderr.on("data", out);
    c.on("error", reject);
    c.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${label} failed (exit ${code})`))));
  });
}

async function retry<T>(what: string, fn: () => Promise<T>, attempts = 5): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts) throw e;
      log(`${what} failed (${e instanceof Error ? e.message.split("\n")[0] : e}); retrying (${i}/${attempts - 1})…`);
      await sleep(1500 * i);
    }
  }
}

/* ---------------------------------------------------------------- database */

let db: { stop: () => Promise<void> } | null = null;

function portOpen(port: number, host = "127.0.0.1"): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ port, host }, () => (s.end(), resolve(true)));
    s.on("error", () => resolve(false));
    s.setTimeout(2000, () => (s.destroy(), resolve(false)));
  });
}

/** True only when PostgreSQL really answers a query (an open port alone can still be "starting up"). */
async function databaseAnswers(): Promise<boolean> {
  const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!url) return portOpen(DB_PORT);
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3000 });
  try {
    await c.connect();
    await c.query("SELECT 1");
    return true;
  } catch {
    return false;
  } finally {
    await c.end().catch(() => undefined);
  }
}

const PG_DIR = process.env.DEV_PG_DIR ?? (PACKAGED ? path.join(DATA, "pg") : path.join(os.homedir(), ".itopmed-dev", "pg"));

/**
 * True when the process listening on the database port runs OUR data directory.
 * A second ITop Med on this computer (the packaged app next to a source
 * checkout, or two program folders) uses the same port with another data
 * directory: that database must never be stopped by us.
 */
function portHeldByOurDatabase(): boolean | null {
  try {
    if (isWin) {
      const out = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$own = @(Get-NetTCPConnection -LocalPort ${DB_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" | Where-Object { $own -contains $_.ProcessId } | ForEach-Object { $_.CommandLine }`,
        ],
        { encoding: "utf8", windowsHide: true },
      ).trim();
      if (!out) return null; // unknown owner (not postgres, or no rights to see it)
      const norm = (p: string) => p.replace(/\\/g, "/").toLowerCase();
      return norm(out).includes(norm(PG_DIR));
    }
    const out = execFileSync("pgrep", ["-af", "postgres"], { encoding: "utf8" });
    return out.includes(PG_DIR);
  } catch {
    return null;
  }
}

class ForeignDatabase extends Error {}

/**
 * After a crash or power cut, PostgreSQL helper processes can survive their
 * main process and keep the port open without answering. Stop the ones that
 * belong to OUR data directory so the database can start again.
 */
function killOrphanPostgres() {
  try {
    if (isWin) {
      // Only postgres.exe processes tied to OUR database port: its owner, or children that inherited the
      // listening socket from a dead owner (never the test database or anything else).
      execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `$own = @(Get-NetTCPConnection -LocalPort ${DB_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique); Get-CimInstance Win32_Process -Filter "Name='postgres.exe'" | Where-Object { $own -contains $_.ProcessId -or $own -contains $_.ParentProcessId } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
        ],
        { stdio: "ignore", windowsHide: true },
      );
    } else {
      execFileSync("pkill", ["-9", "-f", `postgres.*${PG_DIR}`], { stdio: "ignore" });
    }
  } catch {
    /* nothing to stop */
  }
}

async function ensureDatabase(graceSeconds = 15) {
  if (await databaseAnswers()) return;
  const required = (k: string) => {
    const v = process.env[k];
    if (!v) throw new Error(`Missing ${k} in .env (run: npm run setup)`);
    return v;
  };
  if (await portOpen(DB_PORT)) {
    // Another installation's database on our port: never touch it, and do not fight over the port.
    if (portHeldByOurDatabase() === false) throw new ForeignDatabase(`Port ${DB_PORT} is used by another ITop Med (another data folder). Close the other ITop Med first (its "stop" shortcut), then start this one again.`);
    // Something holds the port but does not answer: give a starting/recovering server 15 s, then clear leftovers.
    for (let i = 0; i < graceSeconds; i++) {
      if (await databaseAnswers()) return;
      await sleep(1000);
    }
    log("The database port is held by a process that does not answer; clearing leftover database processes…");
    killOrphanPostgres();
    await sleep(1500);
  }
  if (!(await portOpen(DB_PORT))) {
    log("Starting the database…");
    const started = await startEmbeddedDb({
      dataDir: PG_DIR,
      port: DB_PORT,
      superuserPassword: required("DEV_PG_SUPERUSER_PASSWORD"),
      ownerPassword: required("DEV_PG_OWNER_PASSWORD"),
      appPassword: required("DEV_PG_APP_PASSWORD"),
      platformPassword: required("DEV_PG_PLATFORM_PASSWORD"),
      portalPassword: required("DEV_PG_PORTAL_PASSWORD"),
      postgresFlags: ["-c", "io_method=sync"],
    });
    db = started;
  }
  for (let i = 0; i < 60; i++) {
    if (await databaseAnswers()) return;
    await sleep(1000);
  }
  throw new Error("The database does not answer");
}

/* ---------------------------------------------------------------- supervised processes */

interface Supervised {
  name: string;
  argv: string[];
  child?: ChildProcess;
  restarts: number[];
}
const supervised: Supervised[] = [];
let stopping = false;

function startSupervised(s: Supervised, env: NodeJS.ProcessEnv) {
  const c = spawn(NODE, s.argv, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  s.child = c;
  const out = (b: Buffer) => b.toString().split(/\r?\n/).filter(Boolean).forEach((l) => console.log(`[${s.name}] ${l}`));
  c.stdout?.on("data", out);
  c.stderr?.on("data", out);
  c.on("exit", (code) => {
    if (stopping || s.child !== c) return;
    const now = Date.now();
    s.restarts = s.restarts.filter((t) => now - t < 5 * 60_000).concat(now);
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(s.restarts.length - 1, 5));
    log(`${s.name} stopped (exit ${code}); restarting in ${Math.round(delay / 1000)} s`);
    setTimeout(() => !stopping && startSupervised(s, env), delay);
  });
}

function killTree(c?: ChildProcess) {
  if (!c?.pid || c.exitCode !== null) return;
  if (isWin) {
    try {
      execFileSync("taskkill", ["/pid", String(c.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    } catch {
      /* already gone */
    }
  } else c.kill("SIGTERM");
}

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  log("Stopping ITop Med…");
  for (const s of supervised) killTree(s.child);
  if (db) {
    // pg_ctl lets PostgreSQL finish cleanly (on Windows the library's stop() terminates it hard,
    // which leaves postmaster.pid behind and means crash recovery on the next start).
    const pgCtl = path.join(ROOT, "node_modules", "@embedded-postgres", `${isWin ? "windows" : process.platform}-${process.arch}`, "native", "bin", isWin ? "pg_ctl.exe" : "pg_ctl");
    try {
      execFileSync(pgCtl, ["stop", "-D", PG_DIR, "-m", "fast", "-w", "-t", "30"], { stdio: "ignore", windowsHide: true });
    } catch {
      await db.stop().catch(() => undefined);
    }
  }
  fs.rmSync(PID_FILE, { force: true });
  fs.rmSync(STOP_FILE, { force: true });
  fs.rmSync(STATUS_FILE, { force: true });
  log("Stopped.");
  process.exit(code);
}
process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
process.on("SIGHUP", () => void shutdown(0));

/* ---------------------------------------------------------------- proxy */

const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });

/**
 * Last time someone did something: saved a form (any non-GET request) or opened a page.
 * Background refreshes (queue screens, the TV board) do not count.
 */
let lastActivityAt = Date.now();

function forward(req: http.IncomingMessage, res: http.ServerResponse, proto: "http" | "https") {
  if ((req.method !== "GET" && req.method !== "HEAD") || req.headers["sec-fetch-mode"] === "navigate") lastActivityAt = Date.now();
  const headers = { ...req.headers, "x-forwarded-for": req.socket.remoteAddress ?? "", "x-forwarded-proto": proto, "x-forwarded-host": req.headers.host ?? "" };
  const upstream = http.request({ host: "127.0.0.1", port: APP_PORT, method: req.method, path: req.url, headers, agent }, (up) => {
    res.writeHead(up.statusCode ?? 502, up.headers);
    up.pipe(res);
  });
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(503, { "content-type": "text/html; charset=utf-8", "retry-after": "5", "cache-control": "no-store" });
    res.end(STARTING_PAGE);
  });
  req.pipe(upstream);
}

const STARTING_PAGE = `<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="4"><title>ITop Med</title>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#f5f5f7;color:#1d1d1f"><div style="text-align:center;padding:24px">
<img src="/icons/icon-192.png" alt="" width="64" height="64" style="display:block;border-radius:16px;margin:0 auto 16px">
<h1 style="font-size:20px;margin:0 0 8px">ITop Med ishga tushmoqda…</h1><p style="margin:0;color:#5b5b61">ITop Med is starting · ITop Med запускается</p></div></body></html>`;

/** Plain HTTP from another device: the connect page (to trust the certificate) works over HTTP, everything else goes to HTTPS. */
function plainHttp(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = req.url ?? "/";
  if (/^\/(connect(\/|$|\?)|_next\/static\/|icons\/|brand\/|favicon|manifest\.webmanifest)/.test(url)) return forward(req, res, "http");
  const host = (req.headers.host ?? "").replace(/:\d+$/, "") || lanAddresses()[0] || "localhost";
  const target = url === "/" ? `http://${host}:${PUBLIC_PORT}/connect` : `https://${host}:${PUBLIC_PORT}${url}`;
  res.writeHead(302, { location: target, "cache-control": "no-store" });
  res.end();
}

/* ---------------------------------------------------------------- main */

async function main() {
  fs.mkdirSync(path.join(DATA, "logs"), { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid));
  fs.rmSync(STOP_FILE, { force: true });
  // `npm run app:stop` asks for a clean stop by creating this file (taskkill /F could not let PostgreSQL shut down).
  setInterval(() => fs.existsSync(STOP_FILE) && void shutdown(0), 1000).unref();

  let ips = lanAddresses();
  let certs = ensureCertificates(ips);
  const primary = ips[0] ?? "localhost";
  const appUrl = `https://${primary}:${PUBLIC_PORT}`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: "production",
    LOCAL_MODE: "1",
    LOCAL_PUBLIC_PORT: String(PUBLIC_PORT),
    APP_URL: process.env.LOCAL_APP_URL ?? appUrl,
    SMS_TRANSPORT: "none",
    NEXT_TELEMETRY_DISABLED: "1",
    // Next standalone server (packaged) listens where the proxy expects it.
    PORT: String(APP_PORT),
    HOSTNAME: "127.0.0.1",
    ...(PACKAGED ? { ITM_HOME: DATA, ITM_PACKAGED: "1" } : {}),
  };

  // Show "starting…" on every entry point at once, before the slow steps.
  const loopback = http.createServer((req, res) => forward(req, res, "http"));
  loopback.keepAliveTimeout = 65_000;
  await new Promise<void>((resolve, reject) => {
    loopback.once("error", reject);
    loopback.listen(LOOPBACK_PORT, "127.0.0.1", () => resolve());
  }).catch((e: NodeJS.ErrnoException) => {
    throw new Error(e.code === "EADDRINUSE" ? `Port ${LOOPBACK_PORT} is already in use (is "npm run dev" or another ITop Med running?). Stop it and start again.` : e.message);
  });

  const secure = https.createServer({ key: fs.readFileSync(certs.key), cert: fs.readFileSync(certs.crt) }, (req, res) => forward(req, res, "https"));
  secure.keepAliveTimeout = 65_000;
  const plain = http.createServer(plainHttp);
  // One port for both: a TLS handshake starts with byte 0x16; anything else is plain HTTP (someone typed http://).
  const lan = net.createServer((socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (first) => {
      socket.pause();
      socket.unshift(first);
      (first[0] === 0x16 ? secure : plain).emit("connection", socket);
      process.nextTick(() => socket.resume());
    });
  });
  lan.listen(PUBLIC_PORT, "0.0.0.0");
  // http://<ip> without a port number, when port 80 is free (best effort).
  const port80 = http.createServer(plainHttp);
  port80.on("error", () => log("Port 80 is not available; other devices use the address with :3443."));
  port80.listen(80, "0.0.0.0");

  await retry("Database start", ensureDatabase, 4);
  log("Applying database migrations…");
  if (PACKAGED) {
    // No Prisma CLI in the package: same migrations, same bookkeeping table, then the plan catalog.
    // A new version with database changes: an encrypted backup first (no backup, no update).
    const migrationsDir = path.join(ROOT, "migrations");
    if ((await pendingMigrations(process.env.MIGRATION_DATABASE_URL!, migrationsDir)) > 0) {
      const dir = path.join(DATA, "backups");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `itopmed-${new Date().toISOString().replace(/[:.]/g, "-")}-before-update.itmbk`);
      log("Saving a backup before updating the database…");
      await createBackup({ databaseUrl: process.env.MIGRATION_DATABASE_URL!, file, key: backupKey(process.env.BACKUP_ENCRYPTION_KEY) });
      log(`Backup saved: ${file}`);
    }
    await retry("Migrations", () => applyMigrations(process.env.MIGRATION_DATABASE_URL!, migrationsDir, log), 4);
    await runOnce("seed", [path.join(ROOT, "seed.mjs")], process.env);
  } else {
    await retry("Migrations", () => runOnce("migrate", [bin.prisma, "migrate", "deploy"], process.env), 4);
    if (args.includes("--build") || buildIsStale()) {
      log("Building the production app (1–3 minutes)…");
      await runOnce("build", [bin.next, "build"], env);
    }
  }

  const app: Supervised = PACKAGED
    ? { name: "app", argv: [path.join(ROOT, "app", "server.js")], restarts: [] }
    : { name: "app", argv: [bin.next, "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], restarts: [] };
  const worker: Supervised = PACKAGED
    ? { name: "worker", argv: [path.join(ROOT, "app", "worker.mjs")], restarts: [] }
    : { name: "worker", argv: [bin.tsx, "--conditions=react-server", "scripts/worker.ts"], restarts: [] };
  supervised.push(app, worker);
  startSupervised(app, env);
  startSupervised(worker, env);
  for (let i = 0; i < 240 && !(await portOpen(APP_PORT)); i++) await sleep(500);

  // Watchdog: database down → start it again; app not answering for ~1 minute → restart it; IP changed → new certificate.
  let silent = 0;
  let dbSilent = 0;
  let busy = false;
  setInterval(async () => {
    if (stopping || busy) return;
    busy = true;
    try {
      await watchdog();
    } finally {
      busy = false;
    }
  }, 10_000).unref();

  async function watchdog() {
    dbSilent = (await databaseAnswers()) ? 0 : dbSilent + 1;
    if (dbSilent >= 2) {
      log("The database does not answer; starting it again…");
      dbSilent = 0;
      db = null;
      await ensureDatabase(2).catch(async (e) => {
        log(`Database restart failed: ${e instanceof Error ? e.message : e}`);
        // Two installations fighting over one port would restart each other forever (and open windows): stop this one.
        if (e instanceof ForeignDatabase) await shutdown(1);
      });
    }
    const answered = await new Promise<boolean>((resolve) => {
      const r = http.get({ host: "127.0.0.1", port: APP_PORT, path: "/api/health", timeout: 10_000, agent }, (res) => (res.resume(), resolve(true)));
      r.on("error", () => resolve(false));
      r.on("timeout", () => (r.destroy(), resolve(false)));
    });
    silent = answered ? 0 : silent + 1;
    if (silent >= 3 && app.child) {
      log("The app does not answer; restarting it");
      silent = 0;
      killTree(app.child); // the exit handler starts it again
    }
    // A short Wi-Fi drop (no address for a moment) keeps the current certificate; a new address gets a new one.
    const now = lanAddresses();
    if (now.length && now.join() !== ips.join()) {
      ips = now;
      certs = ensureCertificates(ips);
      secure.setSecureContext({ key: fs.readFileSync(certs.key), cert: fs.readFileSync(certs.crt) } as tls.SecureContextOptions);
      log(`Network changed: ${ips.map((ip) => `https://${ip}:${PUBLIC_PORT}`).join("  ")}`);
      writeStatus(ips);
    }
  }

  if (PACKAGED) scheduleBackups();
  if (PACKAGED) await afterUpdateCheck();
  if (PACKAGED) scheduleUpdates();
  writeStatus(ips);
  console.log(`
ITop Med is running.

  On this computer:   http://127.0.0.1:${LOOPBACK_PORT}
${ips.map((ip) => `  Other devices:      https://${ip}:${PUBLIC_PORT}     (first time: http://${ip}:${PUBLIC_PORT}/connect)`).join("\n") || "  Other devices:      no network connection"}

Stop: npm run app:stop (or Ctrl+C here).
`);
}

/**
 * Packaged app: an encrypted backup every day into %LOCALAPPDATA%\ITopMed\backups
 * (first one 10 minutes after start, then every 24 h), keeping the latest 14.
 * Copy them to a USB drive or another computer from time to time.
 */
function scheduleBackups() {
  const dir = path.join(DATA, "backups");
  const run = async () => {
    try {
      fs.mkdirSync(dir, { recursive: true });
      const latest = fs.readdirSync(dir).filter((n) => n.endsWith(".itmbk")).sort().pop();
      if (latest && Date.now() - fs.statSync(path.join(dir, latest)).mtimeMs < 20 * 3_600_000) return;
      const file = path.join(dir, `itopmed-${new Date().toISOString().replace(/[:.]/g, "-")}.itmbk`);
      await createBackup({ databaseUrl: process.env.MIGRATION_DATABASE_URL!, file, key: backupKey(process.env.BACKUP_ENCRYPTION_KEY) });
      const all = fs.readdirSync(dir).filter((n) => n.endsWith(".itmbk")).sort();
      for (const old of all.slice(0, Math.max(0, all.length - 14))) fs.rmSync(path.join(dir, old), { force: true });
      log(`Backup saved: ${file}`);
    } catch (e) {
      log(`Backup failed: ${e instanceof Error ? e.message : e}`);
    }
  };
  setTimeout(run, 10 * 60_000).unref();
  setInterval(run, 60 * 60_000).unref();
}

/* ---------------------------------------------------------------- automatic updates (packaged app) */

/** Set by "ITop Med.exe" when this start replaces an older version: the way back if this one fails. */
const PREVIOUS_EXE = process.env.ITM_PREVIOUS_EXE ?? "";
const UPDATE_IDLE_MS = 20 * 60_000;

/** Starts another "ITop Med.exe" that waits for this process to end, then this one stops. */
async function handOver(exe: string, extraEnv: Record<string, string>) {
  const env = { ...process.env, ...extraEnv };
  if (!extraEnv.ITM_PREVIOUS_EXE) delete env.ITM_PREVIOUS_EXE;
  spawn(exe, [`--after-update=${process.pid}`, "--no-window"], { cwd: path.dirname(exe), detached: true, stdio: "ignore", windowsHide: true, env }).unref();
  await shutdown(0);
}

/** This version came with an update and does not work: mark it bad and go back to the previous one. */
async function rollBack(reason: string) {
  if (!PACKAGED || !PREVIOUS_EXE || !fs.existsSync(PREVIOUS_EXE)) return false;
  log(`The updated version does not work (${reason}); going back to the previous version.`);
  try {
    fs.writeFileSync(path.join(ROOT, BAD_MARK), `${new Date().toISOString()} ${reason}\n`);
  } catch {
    /* the folder may be read-only; the previous version still starts */
  }
  await handOver(PREVIOUS_EXE, {});
  return true;
}

/** After an update: the app must answer within 6 minutes, or the previous version comes back. */
async function afterUpdateCheck() {
  if (!PREVIOUS_EXE) return;
  for (let i = 0; i < 72; i++) {
    const ok = await new Promise<boolean>((resolve) => {
      const r = http.get({ host: "127.0.0.1", port: APP_PORT, path: "/api/health", timeout: 5000, agent }, (res) => (res.resume(), resolve(res.statusCode === 200)));
      r.on("error", () => resolve(false));
      r.on("timeout", () => (r.destroy(), resolve(false)));
    });
    if (ok) {
      log(`Updated to ${readBuildInfo(ROOT)?.build ?? "a new version"}.`);
      return;
    }
    await sleep(5000);
  }
  await rollBack("no answer after 6 minutes");
}

/**
 * Packaged app: looks for a newer build 3 minutes after start and then every 6 hours,
 * downloads and unpacks it (see scripts/lib/auto-update.ts) and installs it at night
 * (20:00-07:00) once nobody has saved or opened anything for 20 minutes; otherwise it is
 * used at the next start. ITM_AUTO_UPDATE=0 turns this off; ITM_UPDATE_URL points elsewhere.
 */
function scheduleUpdates() {
  const current = readBuildInfo(ROOT);
  if (!current) {
    log("Automatic updates: this program folder has no version.json (built before automatic updates).");
    return;
  }
  try {
    pruneVersions(DATA, ROOT);
  } catch {
    /* cleaning is best effort */
  }
  if (process.env.ITM_AUTO_UPDATE === "0") {
    log("Automatic updates are off (ITM_AUTO_UPDATE=0).");
    return;
  }
  let ready: string | null = null;
  let checking = false;
  const check = async () => {
    if (checking || stopping) return;
    checking = true;
    try {
      ready = (await stageUpdate({ data: DATA, current, log, base: process.env.ITM_UPDATE_URL || UPDATE_BASE_URL })) ?? ready;
    } catch (e) {
      log(`Update check failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      checking = false;
    }
  };
  setTimeout(() => void check(), 3 * 60_000).unref();
  setInterval(() => void check(), 6 * 3_600_000).unref();
  setInterval(() => {
    if (!ready || stopping || Date.now() - lastActivityAt < UPDATE_IDLE_MS) return;
    const hour = new Date().getHours();
    if (hour >= 7 && hour < 20) return;
    const next = installedVersions(DATA).find((v) => path.resolve(v.dir) === path.resolve(ready!));
    if (!next) return void (ready = null);
    log(`Installing update ${next.info.build}…`);
    void handOver(path.join(next.dir, EXE), { ITM_PREVIOUS_EXE: path.join(ROOT, EXE) });
  }, 60_000).unref();
}

function writeStatus(ips: string[]) {
  fs.writeFileSync(STATUS_FILE, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), loopback: `http://127.0.0.1:${LOOPBACK_PORT}`, lan: ips.map((ip) => `https://${ip}:${PUBLIC_PORT}`), connect: ips.map((ip) => `http://${ip}:${PUBLIC_PORT}/connect`) }, null, 2));
}


main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  // A new version that cannot even start (e.g. a migration fails): the previous one comes back.
  // Not when another program holds our ports: the previous version would not start either.
  const foreign = e instanceof ForeignDatabase || /already in use/.test(e instanceof Error ? e.message : "");
  if (!foreign && (await rollBack(e instanceof Error ? e.message.split("\n")[0]! : "start failed").catch(() => false))) return;
  void shutdown(1);
});
