/**
 * `npm run speed` — is the app fast on a poor line, and does it stay so?
 *
 * Boots the large synthetic clinic (scripts/lib/bench-db.ts) and the production build
 * (`npm run build` first), then
 *   1. times every menu screen on the server: ms, compressed page and refresh size;
 *   2. opens the app in a real browser (Edge/Chrome) through a proxy that behaves like the
 *      clinics' line to the server: 200 ms per round trip and 1.6 Mbit/s for everything
 *      together (HTTP/2, as in production), and times what people wait for.
 * Each figure has a limit (LIMITS); one over its limit fails the run. Raise a limit only
 * with a reason. Nothing outside its own throw-away database is touched.
 *
 *   -- --only server | browser   one half;  BENCH_DIR=<folder>  reuse the filled database
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { openBenchDb, type BenchClinic } from "./lib/bench-db";
import { ensureCertificates } from "./lib/certs";

const args = process.argv.slice(2);
const only = args.includes("--only") ? args[args.indexOf("--only") + 1] : null;
const APP_PORT = 3215;
const LINE_PORT = 3217; // one per person from here on
const RTT_MS = Number(process.env.SPEED_RTT_MS ?? 200);
const BYTES_PER_MS = (Number(process.env.SPEED_KBIT ?? 1600) * 1000) / 8 / 1000;
const PASSWORD = "Synthetic-Passw0rd-2026";

/** What a clinic may be made to wait for on such a line (ms), and what may travel (KB). */
const LIMITS = {
  serverMs: 400,
  pageKB: 60,
  refreshKB: 30,
  signInMs: 2000,
  /** The sign-in page with everything it loads behind it. */
  signInKB: 420,
  firstScreenMs: 2500,
  reloadMs: 2000,
  clickMs: 1300,
  returnMs: 250,
  /** Mostly the main screens fetched in advance (one each few quiet seconds), then only the live screens' small question. */
  idleRequests: 16,
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const kb = (n: number) => n / 1024;
const failures: string[] = [];
function judge(name: string, value: number, limit: number, unit: string) {
  const over = value > limit;
  if (over) failures.push(`${name}: ${value.toFixed(0)} ${unit} (limit ${limit})`);
  console.log(`  ${over ? "✗" : "✓"} ${name.padEnd(46)} ${value.toFixed(0).padStart(6)} ${unit}  (limit ${limit})`);
}

const agent = new http.Agent({ keepAlive: true });
function get(pathname: string, headers: Record<string, string> = {}): Promise<{ status: number; ms: number; bytes: number; location?: string }> {
  const t = performance.now();
  return new Promise((resolve, reject) =>
    http
      .get({ host: "127.0.0.1", port: APP_PORT, path: pathname, agent, headers: { "accept-encoding": "gzip", accept: "text/html", ...headers } }, (r) => {
        let bytes = 0;
        r.on("data", (b: Buffer) => (bytes += b.length));
        r.on("end", () => resolve({ status: r.statusCode ?? 0, ms: performance.now() - t, bytes, location: r.headers.location }));
      })
      .on("error", reject),
  );
}

async function startApp(): Promise<() => void> {
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(APP_PORT)], {
    env: { ...process.env, NODE_ENV: "production", LOCAL_MODE: "1", APP_URL: `https://localhost`, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "ignore", "inherit"],
    windowsHide: true,
  });
  for (let i = 0; i < 100; i++) {
    if (await get("/api/health").then((r) => r.status === 200, () => false)) return () => void child.kill();
    await wait(200);
  }
  child.kill();
  throw new Error("The app did not start (run `npm run build` first).");
}

// ───────────── 1. the server's own time ─────────────

const SCREENS: Record<"owner" | "login" | "doctor", string[]> = {
  owner: ["", "/control", "/reports", "/day-report", "/billing", "/payment-plans", "/expenses", "/payouts", "/staff", "/doctors", "/services", "/inventory", "/hr", "/settings", "/templates", "/structure", "/roles", "/audit", "/branches", "/facilities", "/integrations", "/feedback", "/recall", "/lab", "/inpatient", "/support-access"],
  login: ["/desk", "/checkout", "/queue", "/appointments", "/patients", "/patients/new", "/cash"],
  doctor: ["/my-queue", "/patients", "/studies", "/medicines", "/dispensary", "/analysis", "/my-schedule", "/my-earnings"],
};

async function serverTimes(big: BenchClinic) {
  const { loginClinicUser } = await import("../src/server/auth/clinic-auth");
  console.log("\nServer: ms (median of 5), compressed KB of the page and of a refresh");
  const all: { name: string; ms: number; page: number; refresh: number }[] = [];
  for (const role of ["owner", "login", "doctor"] as const) {
    const r = await loginClinicUser(big[role], PASSWORD, { ip: `198.51.100.${role.length}`, userAgent: "speed" });
    if (!r.ok) throw new Error(`sign-in of ${role}: ${r.reason}`);
    const cookie = `__Host-itm_session=${r.token}; itm_mode=admin`;
    for (const s of SCREENS[role]) {
      const url = `/c/${big.slug}${s}`;
      const first = await get(url, { cookie });
      if (first.status !== 200) {
        console.log(`  - ${role} ${s || "/"}: ${first.status} ${first.location ?? ""}`);
        continue;
      }
      const times: number[] = [];
      for (let i = 0; i < 5; i++) times.push((await get(url, { cookie })).ms);
      const rsc = { cookie, rsc: "1", accept: "*/*" };
      let refresh = await get(url, rsc);
      if (refresh.location) refresh = await get(refresh.location.replace(/^https?:\/\/[^/]+/, ""), rsc); // Next adds its own ?_rsc=
      if (refresh.status !== 200) throw new Error(`refresh of ${url}: ${refresh.status}`);
      all.push({ name: `${role === "login" ? "desk" : role} ${s || "/"}`, ms: times.sort((a, b) => a - b)[2]!, page: kb(first.bytes), refresh: kb(refresh.bytes) });
    }
  }
  all.sort((a, b) => b.ms - a.ms);
  for (const x of all) console.log(`    ${x.name.padEnd(26)} ${x.ms.toFixed(0).padStart(5)} ms ${x.page.toFixed(1).padStart(7)} KB ${x.refresh.toFixed(1).padStart(7)} KB`);
  judge(`slowest screen on the server (${all[0]!.name})`, all[0]!.ms, LIMITS.serverMs, "ms");
  const heavy = [...all].sort((a, b) => b.page - a.page)[0]!;
  judge(`heaviest page (${heavy.name})`, heavy.page, LIMITS.pageKB, "KB");
  const refresh = [...all].sort((a, b) => b.refresh - a.refresh)[0]!;
  judge(`heaviest refresh (${refresh.name})`, refresh.refresh, LIMITS.refreshKB, "KB");
}

// ───────────── 2. what a person waits for on a poor line ─────────────

interface Seen {
  url: string;
  kind: "page" | "data" | "prefetch" | "static" | "other";
  bytes: number;
}
interface Line {
  base: string;
  seen: Seen[];
  close: () => void;
}

/** One person's line: all answers share it, bytes leave one after another at its speed. */
function startLine(port: number): Promise<Line> {
  const seen: Seen[] = [];
  let lineFree = 0;
  const overLine = (bytes: number) => {
    const now = performance.now();
    lineFree = Math.max(now, lineFree) + bytes / BYTES_PER_MS;
    return lineFree - now;
  };
  const dir = path.join(os.tmpdir(), "itopmed-speed-certs");
  const certs = ensureCertificates(dir, ["localhost"], ["127.0.0.1"], () => {});
  const server = http2.createSecureServer({ key: fs.readFileSync(certs.key), cert: fs.readFileSync(certs.crt), allowHTTP1: true }, (req, res) => {
    const url = req.url ?? "/";
    const h = req.headers;
    const kind = /^\/(_next\/static|icons|brand|fonts)\//.test(url) ? "static" : h["next-router-prefetch"] ? "prefetch" : h.rsc === "1" ? "data" : h["sec-fetch-mode"] === "navigate" ? "page" : "other";
    const entry: Seen = { url, kind, bytes: 0 };
    seen.push(entry);
    const headers = Object.fromEntries(Object.entries(h).filter(([k]) => !k.startsWith(":") && k !== "connection"));
    headers.host = String(h[":authority"] ?? h.host);
    headers["x-forwarded-proto"] = "https";
    setTimeout(() => {
      const up = http.request({ host: "127.0.0.1", port: APP_PORT, method: req.method, path: url, headers, agent }, (r) => {
        const out = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !["connection", "keep-alive", "transfer-encoding"].includes(k)));
        let last = Promise.resolve();
        const later = (run: () => void, bytes: number) => {
          const at = wait(overLine(bytes));
          last = last.then(() => at).then(run, () => {});
        };
        later(() => void (!res.stream?.destroyed && res.writeHead(r.statusCode ?? 502, out)), 200);
        r.on("data", (b: Buffer) => {
          entry.bytes += b.length;
          later(() => void res.write(b), b.length);
        });
        r.on("end", () => later(() => void res.end(), 0));
      });
      up.on("error", () => res.stream?.destroy());
      req.pipe(up);
    }, RTT_MS);
  });
  server.on("sessionError", () => {});
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({ base: `https://localhost:${port}`, seen, close: () => void server.close() })));
}

/** From a click on the menu to the new screen's own content (its heading, without the skeleton). */
async function open(page: Page, seen: Seen[], href: string): Promise<{ ms: number; requests: number }> {
  const link = page.locator(`a[href="${href}"]:visible`).first();
  await link.waitFor();
  const old = await page.locator("main h1").first().textContent().catch(() => "");
  const from = seen.length;
  const ms = await page.evaluate(
    ({ href, old }) =>
      new Promise<number>((resolve, reject) => {
        const a = [...document.querySelectorAll<HTMLAnchorElement>(`a[href="${href}"]`)].find((x) => x.offsetParent !== null)!;
        const t = performance.now();
        const done = () => {
          const h = [...document.querySelectorAll<HTMLElement>("main h1")].find((x) => x.offsetParent !== null);
          if (location.pathname === href && h && h.textContent !== old) resolve(performance.now() - t);
          else if (performance.now() - t > 20_000) reject(new Error(`${href} did not open`));
          else requestAnimationFrame(done);
        };
        a.click();
        requestAnimationFrame(done);
      }),
    { href, old },
  );
  return { ms, requests: seen.length - from };
}

/** SPEED_LIST=1: every request, to see what a figure is made of. */
const list = (seen: Seen[], from: number) => process.env.SPEED_LIST && console.log(seen.slice(from).map((x) => `          ${x.kind} ${kb(x.bytes).toFixed(1)} KB ${x.url}`).join("\n"));

const report = (seen: Seen[], from: number) => {
  const by = new Map<string, { n: number; b: number }>();
  for (const s of seen.slice(from)) {
    const x = by.get(s.kind) ?? { n: 0, b: 0 };
    x.n++;
    x.b += s.bytes;
    by.set(s.kind, x);
  }
  return [...by].map(([k, x]) => `${x.n} ${k} ${kb(x.b).toFixed(0)} KB`).join(", ") || "nothing";
};

async function person(context: BrowserContext, { base, seen }: Line, big: BenchClinic, role: "owner" | "login" | "doctor", first: string, next: string[], back: string[]) {
  const C = `/c/${big.slug}`;
  await context.addInitScript({ content: "globalThis.__name = (f) => f" }); // tsx names functions; the page has no such helper
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  let from = seen.length;
  let t = performance.now();
  await page.goto(`${base}/login`, { waitUntil: "commit" });
  await page.locator('input[name="username"]').waitFor();
  judge(`${role}: sign-in page, first time ever`, performance.now() - t, LIMITS.signInMs, "ms");
  await page.waitForLoadState("networkidle");
  await wait(1500); // the service worker installs itself now
  judge(`${role}: downloaded by then`, kb(seen.slice(from).reduce((n, s) => n + s.bytes, 0)), LIMITS.signInKB, "KB");
  console.log(`      ${role}: ${report(seen, from)}`);
  list(seen, from);
  await page.fill('input[name="username"]', big[role]);
  await page.fill('input[name="password"]', PASSWORD);
  from = seen.length;
  t = performance.now();
  await page.press('input[name="password"]', "Enter");
  await page.waitForFunction(() => location.pathname.startsWith("/c/") && !!document.querySelector("main h1"));
  judge(`${role}: from Enter to the first screen`, performance.now() - t, LIMITS.firstScreenMs, "ms");
  await wait(4000);
  console.log(`      ${role}: with the 4 s after it: ${report(seen, from)}`);
  list(seen, from);

  if (role === "owner") await context.addCookies([{ name: "itm_mode", value: "admin", url: `${base}${C}` }]);
  await page.goto(`${base}${C}${first}`);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null, undefined, { timeout: 15_000 });
  await wait(3000);
  from = seen.length;
  t = performance.now();
  await page.reload({ waitUntil: "commit" });
  await page.locator("main h1").first().waitFor();
  judge(`${role}: reload of ${first || "/"}`, performance.now() - t, LIMITS.reloadMs, "ms");
  await wait(3000);
  console.log(`      ${role}: with the 3 s after it: ${report(seen, from)}`);
  list(seen, from);

  for (const s of next) {
    const from2 = seen.length;
    const r = await open(page, seen, `${C}${s}`);
    judge(`${role}: click ${s || "/"}`, r.ms, LIMITS.clickMs, "ms");
    await wait(1500);
    console.log(`      ${role}: with the 1.5 s after it: ${report(seen, from2)}`);
    list(seen, from2);
  }
  for (const s of back) {
    const r = await open(page, seen, `${C}${s}`);
    judge(`${role}: back to ${s || "/"} (seen a moment ago)`, r.ms, LIMITS.returnMs, "ms");
    await wait(800);
  }
  from = seen.length;
  await wait(10_000);
  judge(`${role}: requests in 10 quiet seconds`, seen.length - from, LIMITS.idleRequests, "");
  console.log(`      ${role}: ${report(seen, from)}`);
  list(seen, from);
  await page.close();
}

async function browserTimes(big: BenchClinic) {
  const browser = await chromium.launch({ channel: process.env.SPEED_BROWSER ?? "msedge", args: ["--ignore-certificate-errors"] });
  console.log(`\nBrowser: ${RTT_MS} ms per round trip, ${(BYTES_PER_MS * 8).toFixed(0)} kbit/s for each of three people working at once`);
  const people = [
    // Where they go, and which screens (kept in memory) they come back to.
    ["login", "/desk", ["/patients", "/checkout"], ["/patients"]],
    ["doctor", "/my-queue", ["/patients"], ["/my-queue", "/patients"]],
    ["owner", "", ["/staff", "/services"], ["", "/staff"]],
  ] as const;
  try {
    await startLine(LINE_PORT - 1).then((l) => l.close()); // the certificates, once
    await Promise.all(
      people.map(async ([role, first, next, back], i) => {
        const line = await startLine(LINE_PORT + i);
        const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ignoreHTTPSErrors: true });
        try {
          await person(context, line, big, role, first, [...next], [...back]);
        } catch (e) {
          failures.push(`${role}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
          console.log(`  ✗ ${failures.at(-1)}`);
        }
        await context.close();
        line.close();
      }),
    );
  } finally {
    await browser.close();
  }
}

async function main() {
  const { big, close } = await openBenchDb();
  let stop = () => {};
  try {
    stop = await startApp();
    if (only !== "browser") await serverTimes(big);
    if (only !== "server") await browserTimes(big);
  } finally {
    stop();
    await close();
  }
  if (failures.length) throw new Error(`\nOver the limit:\n  ${failures.join("\n  ")}`);
  console.log("\nFast enough everywhere.");
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
