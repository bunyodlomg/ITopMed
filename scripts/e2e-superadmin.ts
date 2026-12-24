/**
 * `npm run e2e:superadmin` — the SuperAdmin's whole work with one clinic, in the real app:
 * plan price → new clinic → owner signs in → longer trial → activate → invoice → payment →
 * the owner opens a cardiology department (seen by the SuperAdmin) → staff limit → module off/on → stop (owner is
 * told, cannot work) → reactivate (owner works again) → archive → delete for good.
 *
 * Creates a synthetic clinic and changes the "starter" plan: development databases only.
 * ITM_AUDIT_LOGIN / ITM_AUDIT_PASSWORD = a SuperAdmin; the new clinic's owner gets the login --owner
 * (default: random) and the same password.
 */
import "dotenv/config";
import { chromium, type Page } from "playwright-core";

const args = process.argv.slice(2);
const arg = (n: string, d: string) => (args.includes(`--${n}`) ? args[args.indexOf(`--${n}`) + 1]! : d);
const BASE = arg("base", "http://127.0.0.1:3000");
const LOGIN = process.env.ITM_AUDIT_LOGIN ?? "";
const PASSWORD = process.env.ITM_AUDIT_PASSWORD ?? "";
const stamp = Date.now().toString(36).slice(-6);
const SLUG = arg("slug", `e2e-${stamp}`);
const OWNER = arg("owner", `owner.${stamp}`);

let n = 0;
async function step(page: Page, label: string, run: () => Promise<unknown>) {
  n++;
  try {
    await run();
    console.log(`  ✓ ${n}. ${label}`);
  } catch (e) {
    console.error(`  ✗ ${n}. ${label}: ${e instanceof Error ? e.message.split("\n").slice(0, 3).join(" ") : e}\n     at ${page.url()}: ${(await page.locator('[role="alert"], [role="status"]').allTextContents()).join(" | ").slice(0, 300)}`);
    process.exit(1);
  }
}

async function signIn(page: Page, path: string, login: string) {
  await page.goto(`${BASE}${path}`);
  await page.fill('input[name="username"]', login);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/login")), page.press('input[name="password"]', "Enter")]);
}

async function main() {
  if (!LOGIN || !PASSWORD) throw new Error("Set ITM_AUDIT_LOGIN and ITM_AUDIT_PASSWORD");
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE)) throw new Error("e2e:superadmin runs only against this computer.");
  const browser = await chromium.launch({ channel: "msedge" }).catch(() => chromium.launch({ channel: "chrome" }));
  const admin = await (await browser.newContext()).newPage();
  const owner = await (await browser.newContext()).newPage();
  for (const p of [admin, owner]) p.setDefaultTimeout(15_000);
  let clinic = "";
  const form = (has: string) => admin.locator("form").filter({ has: admin.locator(has) });
  const openClinic = (tab?: string) => admin.goto(tab ? `${clinic}?tab=${tab}` : clinic, { waitUntil: "networkidle" });
  /** The clinic's status badge in the page header. */
  const lifecycle = async (action: string, reason?: string) => {
    await openClinic("access");
    const f = form('select[name="lifecycle"]');
    await f.locator("select").selectOption(action);
    if (reason) await f.locator('input[name="reason"]').fill(reason);
    await f.locator('button[type="submit"], button:not([type])').click();
    // The action is no longer offered once the status changed.
    await admin.waitForFunction((a) => !document.querySelector(`select[name="lifecycle"] option[value="${a}"]`), action);
  };

  await step(admin, "SuperAdmin signs in", () => signIn(admin, "/admin/login", LOGIN));
  await step(admin, "sets the plan's price and staff limit", async () => {
    await admin.goto(`${BASE}/admin/billing?tab=plans`, { waitUntil: "networkidle" });
    const f = form('input[name="code"][value="starter"]');
    await f.locator('input[name="price"]').fill("500 000");
    await f.locator('input[name="maxUsers"]').fill("2");
    if (await f.locator('input[name="confirm"]').count()) await f.locator('input[name="confirm"]').check();
    await f.locator("button").click();
    await f.locator('[role="status"]').waitFor();
    await admin.reload({ waitUntil: "networkidle" });
    if ((await f.locator('input[name="price"]').inputValue()) !== "500000") throw new Error("price not kept");
  });
  await step(admin, "opens a new clinic", async () => {
    await admin.goto(`${BASE}/admin/clinics/new`, { waitUntil: "networkidle" });
    await admin.fill('input[name="name"]', `Sinov klinikasi ${stamp}`);
    await admin.fill('input[name="slug"]', SLUG);
    await admin.fill('input[name="ownerFullName"]', "Synthetic Owner");
    await admin.fill('input[name="ownerUsername"]', OWNER);
    await admin.fill('input[name="ownerPassword"]', PASSWORD);
    await admin.selectOption('select[name="planCode"]', "starter");
    await Promise.all([admin.waitForURL(/created=ready/), form('input[name="slug"]').locator("button").last().click()]);
    clinic = admin.url().split("?")[0]!;
  });
  await step(owner, "the owner signs in and gets a ready clinic", async () => {
    await signIn(owner, "/login", OWNER);
    await owner.waitForURL((u) => u.pathname.startsWith(`/c/${SLUG}`));
  });
  await step(admin, "extends the trial", async () => {
    await openClinic("money");
    const f = form('input[name="days"]');
    await f.locator('input[name="days"]').fill("10");
    await f.locator("button").click();
    await f.locator('[role="status"]').waitFor();
  });
  await step(admin, "activates the clinic", () => lifecycle("activate"));
  await step(admin, "the month's invoice is issued", async () => {
    await admin.goto(`${BASE}/admin/billing?tab=rules`, { waitUntil: "networkidle" });
    const f = admin.locator("form").filter({ hasNot: admin.locator('input:not([type="hidden"]), select') }).filter({ has: admin.locator("button") });
    await admin.locator("main").locator(f).first().locator("button").click();
    await admin.locator('main [role="status"]').first().waitFor();
    await openClinic("money");
    await admin.locator("#billing").getByText(new RegExp(`ITM-\\d{6}-${SLUG}`)).waitFor();
  });
  await step(admin, "records the payment: no debt left", async () => {
    const f = form('input[name="receivedOn"]');
    await f.locator('input[name="amount"]').fill("500 000");
    await f.locator("button").click();
    await f.locator('[role="status"]').waitFor();
    await openClinic("money");
    if (await admin.locator("#billing .text-danger.font-semibold").count()) throw new Error("still in debt");
  });
  await step(owner, "the owner opens a cardiology department with everything in it", async () => {
    await owner.goto(`${BASE}/c/${SLUG}/structure?tab=departments`, { waitUntil: "networkidle" });
    const f = owner.locator("form").filter({ has: owner.locator('input[name="field"][value="cardiology"]') });
    await f.locator("button").click();
    await f.locator('[role="status"]').waitFor();
    await owner.goto(`${BASE}/c/${SLUG}/templates`, { waitUntil: "networkidle" });
    await owner.getByText(/Трансторакал|Transtorakal/).first().waitFor();
  });
  await step(admin, "the SuperAdmin sees what the owner made", async () => {
    await openClinic();
    await admin.locator("#inside").getByText("Kardiologiya").first().waitFor();
    await openClinic("people");
    await admin.locator("#logins").getByText(OWNER).first().waitFor();
  });
  await step(owner, "the clinic adds staff up to its plan's limit, not past it", async () => {
    for (const [i, expected] of [[1, true], [2, false]] as const) {
      await owner.goto(`${BASE}/c/${SLUG}/staff?panel=new`, { waitUntil: "networkidle" });
      const login = `nurse${i}.${stamp}`;
      const f = owner.locator("form").filter({ has: owner.locator('input[name="username"]') });
      await f.locator('input[name="fullName"]').fill("Synthetic Nurse");
      await f.locator('input[name="username"]').fill(login);
      await f.locator('input[name="password"]').fill(PASSWORD);
      await f.locator('input[value="nurse"]').check({ force: true });
      await f.locator('button[type="submit"], button:not([type])').last().click();
      if (!expected) await f.locator('[role="alert"]').filter({ hasText: /ITop Med/ }).waitFor();
      else await owner.waitForTimeout(1500);
      await owner.goto(`${BASE}/c/${SLUG}/staff`, { waitUntil: "networkidle" });
      if ((await owner.getByText(login).count()) > 0 !== expected) throw new Error(`${login}: expected ${expected ? "added" : "refused"}`);
    }
  });
  await step(admin, "switches a module off: the clinic loses it; on: it is back", async () => {
    for (const want of [404, 200]) {
      await openClinic("setup");
      const b = form('input[name="moduleKey"][value="billing"]').locator("button");
      const before = await b.getAttribute("aria-pressed");
      await b.click();
      await admin.waitForFunction((v) => document.querySelector('form:has(input[name="moduleKey"][value="billing"]) button')?.getAttribute("aria-pressed") !== v, before);
      await owner.goto(`${BASE}/c/${SLUG}/billing`, { waitUntil: "networkidle" });
      const open = new URL(owner.url()).pathname === `/c/${SLUG}/billing` && (await owner.locator('main a[href*="/billing"]').count()) > 0;
      if (open !== (want === 200)) throw new Error(`billing ${open ? "open" : "closed"}, expected ${want}`);
    }
  });
  await step(admin, "stops the clinic", () => lifecycle("suspend", "Synthetic reason for the walkthrough"));
  await step(owner, "the owner is told and cannot work", async () => {
    await owner.goto(`${BASE}/c/${SLUG}/patients`, { waitUntil: "networkidle" });
    if (new URL(owner.url()).pathname !== "/clinics") throw new Error("not sent to the clinic list");
    await owner.getByText(/ITop Med bilan/).waitFor();
  });
  await step(admin, "reactivates it", () => lifecycle("reactivate"));
  await step(owner, "the owner works again", async () => {
    const r = await owner.goto(`${BASE}/c/${SLUG}/patients`, { waitUntil: "networkidle" });
    if (r?.status() !== 200 || new URL(owner.url()).pathname !== `/c/${SLUG}/patients`) throw new Error("no access");
  });
  await step(admin, "archives and deletes the clinic: its page and sign-in are gone", async () => {
    await lifecycle("archive", "Synthetic reason for the walkthrough");
    await openClinic("access");
    const card = admin.locator("#delete");
    await card.locator("summary").click();
    await card.locator('input[name="confirm"]').fill("wrong");
    // The form always shows its own warning, so the refusal is one message more, not just any message.
    const messages = await card.locator('form [role="alert"]').count();
    await card.locator("form button").last().click();
    await card.locator('form [role="alert"]').nth(messages).waitFor();
    await card.locator('input[name="confirm"]').fill(SLUG);
    await Promise.all([admin.waitForURL(/deleted=1/, { timeout: 60_000 }), card.locator("form button").last().click()]);
    if (await admin.getByText(SLUG).count()) throw new Error("still listed");
    await owner.goto(`${BASE}/c/${SLUG}`, { waitUntil: "networkidle" });
    if (!new URL(owner.url()).pathname.startsWith("/login")) throw new Error("the owner is still signed in");
  });
  await browser.close();
  console.log(`\nSuperAdmin walkthrough: ${n} steps passed (clinic ${SLUG}).`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
