/**
 * `npm run e2e:offline` — proves offline saving in a real browser (Edge):
 *
 *   1. sign in, open "new patient", cut the network
 *   2. submit the form → it is kept on the device, encrypted (no readable text in IndexedDB)
 *   3. a page opened while offline shows the offline page, not a browser error
 *   4. bring the network back → the record is sent by itself and deleted from the device
 *   5. the patient exists on the server
 *   6. /install renders
 *
 * Run against a production build (`npm run build && npm start`, or `npm run app`):
 * the service worker only registers in production. Account: ITM_AUDIT_LOGIN /
 * ITM_AUDIT_PASSWORD (any user who may register patients in --slug). Creates
 * one synthetic patient: development or demo databases only.
 */
import "dotenv/config";
import { chromium, type Page } from "playwright-core";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1]! : d);
const BASE = arg("base", "http://127.0.0.1:3000");
const SLUG = arg("slug", "shifo-med");
const C = `${BASE}/c/${SLUG}`;
const stamp = Date.now().toString(36).slice(-5).toUpperCase();
let step = 0;

async function ok(page: Page, label: string, check: () => Promise<unknown>) {
  step++;
  try {
    await check();
    console.log(`  ✓ ${step}. ${label}`);
  } catch (e) {
    console.error(`  ✗ ${step}. ${label}: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
    await page.screenshot({ path: `.data/e2e-offline-fail-${step}.png`, fullPage: true }).catch(() => {});
    throw new Error(`offline check stopped at step ${step}`);
  }
}

/** Records in the device outbox, and whether any of them contains the given text unencrypted. */
function outbox(page: Page, needle: string) {
  return page.evaluate(
    (needle) =>
      new Promise<{ count: number; leaked: boolean }>((resolve, reject) => {
        const req = indexedDB.open("itm-offline");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("outbox")) return resolve({ count: 0, leaked: false });
          const get = db.transaction("outbox", "readonly").objectStore("outbox").getAll();
          get.onsuccess = () => {
            const rows = get.result as { data: ArrayBuffer }[];
            const leaked = rows.some((r) => new TextDecoder().decode(r.data).includes(needle) || JSON.stringify(r).includes(needle));
            resolve({ count: rows.length, leaked });
          };
          get.onerror = () => reject(get.error);
        };
      }),
    needle,
  );
}

async function until(what: string, test: () => Promise<boolean>, ms = 45_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

async function main() {
  const login = process.env.ITM_AUDIT_LOGIN ?? process.env.ITM_AUDIT_EMAIL;
  const password = process.env.ITM_AUDIT_PASSWORD;
  if (!login || !password) throw new Error("set ITM_AUDIT_LOGIN and ITM_AUDIT_PASSWORD");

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

    const lastName = `Oflaynov${stamp}`;
    await ok(page, "open the new-patient form and wait for the service worker", async () => {
      await page.goto(`${C}/patients/new`);
      await page.waitForFunction(() => navigator.serviceWorker?.controller != null || navigator.serviceWorker?.ready.then(() => true), null, { timeout: 15_000 });
      await page.locator('input[name="lastName"]').waitFor();
    });

    await ok(page, "network down: the form is saved on the device", async () => {
      await context.setOffline(true);
      await page.fill('input[name="lastName"]', lastName);
      await page.fill('input[name="firstName"]', "Sinov");
      const n = Math.floor(Date.now() / 1000);
      const two = (x: number) => String(x).padStart(2, "0");
      await page.fill('input[name="birthDate"]', `${1940 + (n % 60)}-${two(1 + (Math.floor(n / 60) % 12))}-${two(1 + (Math.floor(n / 720) % 28))}`);
      await page.selectOption('select[name="sex"]', "MALE");
      await page.locator('form button[type="submit"]').last().click();
      await until("record in the outbox", async () => (await outbox(page, lastName)).count === 1, 15_000);
      // The form says it was saved; the pill shows the offline state.
      await page.locator("main [role=status]").filter({ hasText: /./ }).first().waitFor();
      await page.locator("div[role=status][aria-live=polite]").filter({ hasText: /./ }).waitFor();
    });

    await ok(page, "the saved record is encrypted (no readable name on the device)", async () => {
      const r = await outbox(page, lastName);
      if (r.leaked) throw new Error("plain text found in IndexedDB");
    });

    await ok(page, "a page opened while offline shows the offline page", async () => {
      const other = await context.newPage();
      await other.goto(`${C}/patients`).catch(() => {});
      await other.locator("h1").filter({ hasText: /aloqa/i }).waitFor({ timeout: 10_000 });
      await other.close();
    });

    await ok(page, "network back: the record is sent and removed from the device", async () => {
      await context.setOffline(false);
      await until("outbox empty", async () => (await outbox(page, lastName)).count === 0);
    });

    await ok(page, "the patient exists on the server", async () => {
      await page.goto(`${C}/patients?q=${encodeURIComponent(lastName)}`);
      await page.locator("main").getByText(lastName).first().waitFor();
    });

    await ok(page, "install page", async () => {
      await page.goto(`${BASE}/install`);
      await page.locator("h1").waitFor();
      if ((await page.locator("ol li").count()) < 3) throw new Error("no install steps");
    });

    const real = errors.filter((e) => !/Failed to fetch|NetworkError|offline/i.test(e));
    if (real.length) throw new Error(`page errors: ${real.join(" | ")}`);
    console.log(`\nOffline saving works (${step} checks).`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
