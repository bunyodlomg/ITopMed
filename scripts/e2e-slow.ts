/**
 * `npm run e2e:slow` — proves in a real browser (Edge) that a slow or flickering
 * connection is never reported as "no connection", and shows what screens weigh:
 *
 *   1. bytes of a full page load and of a background refresh
 *   2. the server answers 5 s late → the live screen opens, no "no connection" note
 *   3. one connection is dropped → tried again, no note
 *   4. Windows says "offline" although the server answers (VPN, clinic network
 *      without internet) → no note, live screens keep asking the server
 *   5. the server really cannot be reached → the note appears; it goes by itself afterwards
 *
 * The script puts its own small proxy (port 3210) in front of the app to delay and
 * drop answers. Run against a production build (--target, default 127.0.0.1:3000).
 * Account: ITM_AUDIT_LOGIN / ITM_AUDIT_PASSWORD (may open patients and the desk or
 * the doctor's queue in --slug). Only reads; creates nothing.
 */
import "dotenv/config";
import http from "node:http";
import { chromium, type Page } from "playwright-core";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1]! : d);
const TARGET = new URL(arg("target", "http://127.0.0.1:3000"));
const SLUG = arg("slug", "shifo-med");
const PORT = 3210;
const BASE = `http://127.0.0.1:${PORT}`;
const C = `${BASE}/c/${SLUG}`;

const net = { delay: 0, down: false, dropNext: 0 };
const seen: { url: string; rsc: boolean; bytes: number }[] = [];
const isStatic = (u: string) => /^\/(_next\/static|icons|brand|fonts)\//.test(u) || u === "/sw.js";

const proxy = http.createServer((req, res) => {
  const url = req.url ?? "/";
  if (net.down) return void req.socket.destroy();
  if (net.dropNext > 0 && url.startsWith("/c/") && !isStatic(url)) {
    net.dropNext--;
    return void req.socket.destroy();
  }
  const entry = { url, rsc: req.headers.rsc === "1", bytes: 0 };
  seen.push(entry);
  setTimeout(
    () => {
      const up = http.request({ host: TARGET.hostname, port: TARGET.port, method: req.method, path: url, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.on("data", (b: Buffer) => (entry.bytes += b.length));
        r.pipe(res);
      });
      up.on("error", () => res.destroy());
      req.pipe(up);
    },
    isStatic(url) ? 0 : net.delay,
  );
});

const failures: string[] = [];
async function check(label: string, run: () => Promise<string | void>) {
  const t0 = Date.now();
  try {
    const note = await run();
    console.log(`  ✓ ${label}${note ? `: ${note}` : ""} (${Date.now() - t0} ms)`);
  } catch (e) {
    failures.push(label);
    console.error(`  ✗ ${label}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
  } finally {
    Object.assign(net, { delay: 0, down: false, dropNext: 0 });
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
const offlineNote = (page: Page) => page.locator("[role=status] svg.lucide-cloud-off");

async function noOfflineNote(page: Page, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await offlineNote(page).count()) throw new Error('"no connection" is shown although the server answers');
    await wait(150);
  }
}

async function main() {
  const login = process.env.ITM_AUDIT_LOGIN;
  const password = process.env.ITM_AUDIT_PASSWORD;
  if (!login || !password) throw new Error("set ITM_AUDIT_LOGIN and ITM_AUDIT_PASSWORD");
  await new Promise<void>((resolve) => proxy.listen(PORT, "127.0.0.1", resolve));
  const browser = await chromium.launch({ channel: "msedge" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(`${BASE}/login`);
    await page.fill('input[name="username"]', login);
    await page.fill('input[name="password"]', password);
    await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/login")), page.press('input[name="password"]', "Enter")]);
    await page.goto(`${C}/patients`);
    await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
    await page.reload(); // controlled by the service worker: this copy is kept
    await wait(1500);

    await check("weight", async () => {
      seen.length = 0;
      await page.goto(`${C}/patients`);
      const full = seen.find((s) => s.url === `/c/${SLUG}/patients` && !s.rsc)!;
      await page.evaluate(async (u) => void (await (await fetch(u, { headers: { rsc: "1" }, cache: "no-store" })).text()), `${C}/patients?_rsc=x`);
      const refresh = seen.filter((s) => s.rsc && s.url.startsWith(`/c/${SLUG}/patients?`)).sort((a, b) => b.bytes - a.bytes)[0]!;
      return `page ${kb(full.bytes)}, background refresh ${kb(refresh.bytes)} (compressed)`;
    });

    await check("a 5 s slow answer is not called offline", async () => {
      net.delay = 5000;
      await page.goto(`${C}/patients`);
      await noOfflineNote(page, 2500);
    });

    await check("one dropped connection is tried again", async () => {
      await wait(500);
      net.dropNext = 1;
      await page.goto(`${C}/patients`);
      if (await page.locator('meta[name="itm-cached-at"]').count()) throw new Error("an old copy was shown");
      await noOfflineNote(page, 1500);
    });

    await check("Windows says offline, the server answers", async () => {
      const p = await context.newPage();
      await p.addInitScript({ content: 'Object.defineProperty(Navigator.prototype, "onLine", { get: () => false })' });
      await p.goto(`${C}/desk`);
      await p.locator("main h1").first().waitFor({ state: "attached" });
      const live = new URL(p.url()).pathname.endsWith("/desk") ? "desk" : "my-queue"; // no right to the desk: another page answers
      if (live !== "desk") await p.goto(`${C}/${live}`);
      seen.length = 0;
      await noOfflineNote(p, 12_000); // asked every 5 s: two rounds, whenever the page became ready
      if (seen.filter((s) => s.url.endsWith("/changes")).length < 2) throw new Error("the live screen stopped asking the server");
      await p.close();
    });

    await check("the server is really unreachable: said so, and it goes by itself", async () => {
      await page.goto(`${C}/patients`);
      await wait(1000);
      net.down = true;
      await page.reload();
      await offlineNote(page).waitFor({ timeout: 15_000 });
      net.down = false;
      await offlineNote(page).waitFor({ state: "detached", timeout: 15_000 });
    });
  } finally {
    await browser.close();
    proxy.close();
    proxy.closeAllConnections();
  }
  if (failures.length) throw new Error(`${failures.length} check(s) failed`);
  console.log("\nSlow and flickering connections checked.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
