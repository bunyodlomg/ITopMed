/**
 * `npm run e2e:offline` — proves in a real browser (Edge) that the app keeps working offline:
 *
 *   1. sign in; open a few screens online → the service worker keeps encrypted copies
 *      and fetches the main screens in the background
 *   2. network down: reload, menu navigation, a screen never opened, and the
 *      installed app's start page all open from the device (no error page)
 *   3. a form sent offline is kept on the device, encrypted
 *   4. network back: the record is sent by itself, deleted from the device, and exists on the server
 *      and the note on the form says so
 *   4a. one dropped connection while saving: nothing is noticed; the server's answer lost: the entry exists once;
 *       a short server restart (502): waited for
 *   5. signing out deletes every saved page copy
 *   6. /install renders
 *
 * Run against a production build (`npm run build && npm start`, or `npm run app`):
 * the service worker only registers in production. Account: ITM_AUDIT_LOGIN /
 * ITM_AUDIT_PASSWORD (any user who may register patients in --slug). Creates
 * one synthetic patient: development or demo databases only.
 */
import "dotenv/config";
import http from "node:http";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1]! : d);
const TARGET = new URL(arg("base", "http://127.0.0.1:3000"));
// The browser's "offline" switch does not reach the service worker's own requests, so the app is opened
// through this proxy and the line is really cut there.
const PORT = 3211;
const BASE = `http://127.0.0.1:${PORT}`;
let cut = false;
/** What happens to the next form requests: "drop" = never arrives, "lose" = done, but the answer is lost, "502" = server restarting. */
const mishaps: ("drop" | "lose" | "502")[] = [];
const line = http.createServer((req, res) => {
  if (cut) return void req.socket.destroy();
  const mishap = req.method === "POST" && req.headers["next-action"] ? mishaps.shift() : undefined;
  if (mishap === "drop") return void req.socket.destroy();
  if (mishap === "502") {
    req.resume();
    return void res.writeHead(502, { "content-type": "text/html" }).end("<h1>502 Bad Gateway</h1>");
  }
  const up = http.request({ host: TARGET.hostname, port: TARGET.port, method: req.method, path: req.url, headers: req.headers }, (r) => {
    if (mishap === "lose") return void r.resume().on("end", () => req.socket.destroy());
    res.writeHead(r.statusCode ?? 502, r.headers);
    r.pipe(res);
  });
  up.on("error", () => res.destroy());
  req.pipe(up);
});
async function setOffline(context: BrowserContext, off: boolean) {
  cut = off;
  if (off) line.closeAllConnections();
  await context.setOffline(off);
}
const SLUG = arg("slug", "shifo-med");
const C = `${BASE}/c/${SLUG}`;
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
let step = 0;

async function ok(page: Page, label: string, check: () => Promise<unknown>) {
  step++;
  const t0 = Date.now();
  try {
    await check();
    console.log(`  ✓ ${step}. ${label} (${Date.now() - t0} ms)`);
  } catch (e) {
    console.error(`  ✗ ${step}. ${label}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    await page.screenshot({ path: `.data/e2e-offline-fail-${step}.png`, fullPage: true }).catch(() => {});
    throw new Error(`offline check stopped at step ${step}`);
  }
}

/** Rows of an IndexedDB store, and whether any contains the given text unencrypted. */
function store(page: Page, name: "outbox" | "pages", needle: string) {
  return page.evaluate(
    ({ name, needle }) =>
      new Promise<{ count: number; leaked: boolean; urls: string[] }>((resolve, reject) => {
        const req = indexedDB.open("itm-offline");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(name)) {
            db.close();
            return resolve({ count: 0, leaked: false, urls: [] });
          }
          const get = db.transaction(name, "readonly").objectStore(name).getAll();
          get.onsuccess = () => {
            const rows = get.result as { data: ArrayBuffer; url?: string }[];
            const leaked = rows.some((r) => new TextDecoder().decode(r.data).includes(needle));
            db.close();
            resolve({ count: rows.length, leaked, urls: rows.map((r) => r.url ?? "") });
          };
          get.onerror = () => reject(get.error);
        };
      }),
    { name, needle },
  );
}

async function until(what: string, test: () => Promise<boolean>, ms = 45_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

/** The page on screen is a clinic screen served from the device (not the offline page, not an error). */
async function fromDevice(page: Page) {
  await page.locator('meta[name="itm-cached-at"]').waitFor({ state: "attached", timeout: 10_000 });
  await page.locator("main h1").first().waitFor({ timeout: 10_000 });
  if (await page.locator("text=This page couldn’t load").count()) throw new Error("browser error page");
}

async function main() {
  const login = process.env.ITM_AUDIT_LOGIN ?? process.env.ITM_AUDIT_EMAIL;
  const password = process.env.ITM_AUDIT_PASSWORD;
  if (!login || !password) throw new Error("set ITM_AUDIT_LOGIN and ITM_AUDIT_PASSWORD");

  await new Promise<void>((resolve) => line.listen(PORT, "127.0.0.1", resolve));
  const browser = await chromium.launch({ channel: "msedge" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  try {
    await ok(page, "sign in", async () => {
      await page.goto(`${BASE}/login`);
      await page.fill('input[name="username"]', login);
      await page.fill('input[name="password"]', password);
      await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/login")), page.press('input[name="password"]', "Enter")]);
    });

    let visited: string[] = [];
    await ok(page, "online: screens are kept on the device and the main ones fetched in advance", async () => {
      await page.goto(`${C}/patients`);
      await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 15_000 }).catch(async () => {
        await page.reload(); // first visit: the worker takes control from the next load
        await page.waitForFunction(() => navigator.serviceWorker?.controller != null, null, { timeout: 15_000 });
      });
      await page.goto(`${C}/patients/new`);
      await page.locator('input[name="lastName"]').waitFor();
      visited = [`/c/${SLUG}/patients`, `/c/${SLUG}/patients/new`];
      await until("page copies", async () => {
        const { urls } = await store(page, "pages", "");
        return visited.every((v) => urls.includes(v)) && urls.some((u) => !visited.includes(u) && !u.includes("?"));
      }, 40_000);
    });

    await ok(page, "page copies are encrypted (no readable HTML on the device)", async () => {
      const r = await store(page, "pages", "<html");
      if (r.leaked) throw new Error("plain HTML found in IndexedDB");
    });

    await setOffline(context, true);

    await ok(page, "offline: reload opens the screen from the device", async () => {
      await page.reload();
      await fromDevice(page);
      await page.locator('input[name="lastName"]').waitFor();
    });

    await ok(page, "offline: menu navigation works", async () => {
      await page.locator(`a[href="/c/${SLUG}/patients"]:visible`).first().click();
      await page.waitForURL(`${C}/patients`);
      await fromDevice(page);
    });

    await ok(page, "offline: a main screen never opened on this device opens too", async () => {
      const urls = (await store(page, "pages", "")).urls.filter((u) => !visited.includes(u) && !u.includes("?"));
      if (!urls.length) throw new Error("no warmed screen");
      await page.goto(`${BASE}${urls[0]}`);
      await fromDevice(page);
    });

    await ok(page, "offline: the installed app's start page opens the last clinic screen", async () => {
      await page.goto(`${BASE}/clinics?source=pwa`);
      await page.waitForURL(/\/c\//);
      await fromDevice(page);
    });

    const lastName = `Oflaynov${stamp}`;
    await ok(page, "offline: a form is saved on the device, encrypted", async () => {
      await page.goto(`${C}/patients/new`);
      await fromDevice(page);
      await page.fill('input[name="lastName"]', lastName);
      await page.fill('input[name="firstName"]', "Sinov");
      const n = Math.floor(Date.now() / 1000);
      const two = (x: number) => String(x).padStart(2, "0");
      await page.fill('input[name="birthDate"]', `${1940 + (n % 60)}-${two(1 + (Math.floor(n / 60) % 12))}-${two(1 + (Math.floor(n / 720) % 28))}`);
      await page.selectOption('select[name="sex"]', "MALE");
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.locator('form button[type="submit"]').last().click();
      await until("record in the outbox", async () => (await store(page, "outbox", lastName)).count === 1, 15_000);
      if ((await store(page, "outbox", lastName)).leaked) throw new Error("plain text found in the outbox");
      await page.locator("div[role=status][aria-live=polite]").filter({ hasText: /./ }).waitFor();
    });

    await ok(page, "network back: the record is sent and removed from the device", async () => {
      await setOffline(context, false);
      await until("outbox empty", async () => (await store(page, "outbox", lastName)).count === 0);
      await page.locator("form [role=status], form [role=alert]").filter({ hasNot: page.locator("svg.lucide-cloud-off") }).first().waitFor();
      if (await page.locator("form svg.lucide-cloud-off").count()) throw new Error("the form still says it is only on this device");
    });

    await ok(page, "the patient exists on the server", async () => {
      await page.goto(`${C}/patients?q=${encodeURIComponent(lastName)}`);
      await page.locator("main").getByText(lastName).first().waitFor();
    });

    for (const [i, mishap] of (["drop", "lose", "502"] as const).entries()) {
      const name = `Uzilgan${"abc"[i]}${stamp}`;
      await ok(page, `saving while the connection fails once (${mishap}): saved exactly once, nothing left on the device`, async () => {
        await page.goto(`${C}/patients/new`);
        await page.fill('input[name="lastName"]', name);
        await page.fill('input[name="firstName"]', "Sinov");
        const n = Math.floor(Date.now() / 1000) + i * 7;
        await page.fill('input[name="birthDate"]', `${1930 + (n % 60)}-0${1 + (n % 9)}-1${n % 9}`);
        await page.selectOption('select[name="sex"]', "FEMALE");
        mishaps.push(mishap);
        await page.locator('form button[type="submit"]').last().click();
        await until("the form was sent again", async () => mishaps.length === 0, 10_000);
        await page.waitForTimeout(5_000);
        if ((await store(page, "outbox", name)).count) throw new Error("kept on the device although the server answers");
        if (await page.locator("svg.lucide-cloud-off").count()) throw new Error('"no connection" is shown');
        await page.goto(`${C}/patients?q=${encodeURIComponent(name)}`);
        await page.locator("main").getByText(name).first().waitFor();
        const ids = await page.locator("main a[href*='/patients/']").evaluateAll((as, x) => [...new Set(as.filter((a) => a.textContent?.includes(x)).map((a) => /patients\/([0-9a-f-]{36})/.exec((a as HTMLAnchorElement).href)?.[1]))].filter(Boolean), name);
        if (ids.length !== 1) throw new Error(`${ids.length} patients instead of one`);
      });
    }

    await ok(page, "signing out deletes every saved page copy", async () => {
      await page.goto(`${C}/patients`);
      if ((await store(page, "pages", "")).count === 0) throw new Error("expected copies before signing out");
      await page.locator("form button[type=submit][aria-label]:visible").filter({ has: page.locator("svg.lucide-log-out") }).first().click();
      await page.waitForURL(/\/login/);
      await until("no page copies", async () => (await store(page, "pages", "")).count === 0, 10_000);
    });

    await ok(page, "install page", async () => {
      await page.goto(`${BASE}/install`);
      await page.locator("h1").waitFor();
      if ((await page.locator("ol li").count()) < 3) throw new Error("no install steps");
    });

    const real = errors.filter((e) => !/Failed to fetch|NetworkError|offline|RSC payload/i.test(e));
    if (real.length) throw new Error(`page errors: ${real.join(" | ")}`);
    console.log(`\nOffline work checked (${step} steps).`);
  } finally {
    await browser.close();
    line.close();
    line.closeAllConnections();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
