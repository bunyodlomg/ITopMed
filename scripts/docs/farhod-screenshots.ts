/**
 * Screenshots for the clinic manual (docs/pdf-src/farhod-qollanma.html). Synthetic data only,
 * LOCAL database only: opens a copy of the Farhod MedServis spec (scripts/deploy/clinics) under
 * --slug (default farhod-medservis) set up as the clinic works: the owner is doctor + admin, a
 * reception account (Qabulxona) and a cashier account (Kassa). Walks one working day: settings →
 * staff and the Registrator role → reception desk → cashier's checkout → doctor's visit with the
 * clinic's own templates → prints → shift closing → reports → test-patient removal.
 *
 *   npm run app   (in another window)
 *   npx tsx --conditions=react-server scripts/docs/farhod-screenshots.ts [--slug farhod-medservis]
 */
import "dotenv/config";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { chromium, type Browser, type Page } from "playwright-core";

const args = process.argv.slice(2);
const SLUG = args.includes("--slug") ? args[args.indexOf("--slug") + 1]! : "farhod-medservis";
const BASE = "http://127.0.0.1:3000";
const C = `${BASE}/c/${SLUG}`;
const OUT = path.join(process.cwd(), "docs", "pdf-src", "img");
const failures: string[] = [];

async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(1300); // page-entrance motion
}
async function shot(page: Page, name: string, opts: { full?: boolean; el?: string } = {}) {
  await settle(page);
  const file = path.join(OUT, `f-${name}.png`);
  if (opts.el) await page.locator(opts.el).first().screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: opts.full ?? false });
  console.log(`  ▸ f-${name}.png`);
}
async function step(page: Page, name: string, fn: () => Promise<void>) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`✗ ${name}: ${String(e).split("\n")[0]!.slice(0, 300)}`);
    await page.screenshot({ path: path.join(os.tmpdir(), `farhod-shot-fail-${failures.length}.png`) }).catch(() => undefined);
  }
}
async function signIn(browser: Browser, login: string, password: string, viewport = { width: 1366, height: 860 }) {
  const page = await (await browser.newContext({ viewport, deviceScaleFactor: 1.5, locale: "uz-UZ" })).newPage();
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="username"]', login);
  await page.fill('input[name="password"]', password);
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 90_000 }), page.press('input[name="password"]', "Enter")]);
  return page;
}

async function main() {
  const { createClinicFromSpec } = await import("../lib/create-clinic");
  const { runClinicAdmin } = await import("../lib/clinic-admin");
  const { platformDb } = await import("../../src/server/db");
  if (await platformDb().tenant.findUnique({ where: { slug: SLUG } })) throw new Error(`Local clinic ${SLUG} exists already: pass another --slug (the clinic NAME on the screens stays "Farhod MedServis")`);
  const ownerLogin = `farhod.${randomBytes(2).toString("hex")}`;
  const deskLogin = `qabul.${randomBytes(2).toString("hex")}`;
  const cashLogin = `kassa.${randomBytes(2).toString("hex")}`;
  const password = `Demo-${randomBytes(6).toString("hex")}-26`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "itm-doc-"));
  const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8"));
  fs.writeFileSync(path.join(dir, "spec.json"), JSON.stringify({ ...spec, slug: SLUG }));
  fs.copyFileSync(path.join("scripts/deploy/clinics", spec.logoFile), path.join(dir, spec.logoFile));
  await createClinicFromSpec(path.join(dir, "spec.json"), ownerLogin, "Farhod Qoraboyev", password);
  // As on the live clinic: the owner is doctor + admin; the money is taken at the cashier.
  await runClinicAdmin(SLUG, [{ op: "owner-roles", add: [], remove: ["cashier"] }]);
  console.log(`local clinic /c/${SLUG}, owner ${ownerLogin}`);

  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: "msedge" });

  // ---------- Sign-in page ----------
  const anon = await (await browser.newContext({ viewport: { width: 1366, height: 860 }, deviceScaleFactor: 1.5 })).newPage();
  await step(anon, "login page", async () => {
    await anon.goto(`${BASE}/login`);
    await shot(anon, "01-login");
  });

  const owner = await signIn(browser, ownerLogin, password);

  // ---------- Owner: first settings ----------
  await step(owner, "home", async () => {
    await owner.goto(C);
    await shot(owner, "02-home");
  });
  await step(owner, "settings", async () => {
    await owner.goto(`${C}/settings`);
    await shot(owner, "03-settings");
  });
  const addStaff = async (fullName: string, role: string, login: string, name?: string) => {
    await owner.goto(`${C}/staff?panel=new`);
    await settle(owner);
    await owner.fill('input[name="fullName"]', fullName);
    await owner.locator(`input[name="roleKeys"][value="${role}"]`).check();
    await owner.fill('input[name="username"]', login);
    await owner.fill('input[name="password"]', password);
    if (name) await shot(owner, name);
    await owner.locator('form:has(input[name="username"]) button[type="submit"]').last().click();
    await settle(owner);
  };
  await step(owner, "staff: Qabulxona + Kassa", async () => {
    await addStaff("Dilnoza Aliyeva", "receptionist", deskLogin, "04-staff-add");
    await addStaff("Nodira Karimova", "cashier", cashLogin);
    await owner.goto(`${C}/staff`);
    await owner.getByText("Nodira Karimova").first().waitFor({ timeout: 20_000 });
    await shot(owner, "05-staff");
  });
  await step(owner, "Registrator role: services on the bill + measurements", async () => {
    await owner.goto(`${C}/roles`);
    await settle(owner);
    await owner.locator("main tr").filter({ hasText: "Registrator" }).first().locator("a").first().click();
    await owner.waitForURL(/\/roles\/[0-9a-f-]{36}/);
    for (const p of ["billing.charge", "vitals.write"]) {
      const box = owner.locator(`input[type="checkbox"][value="${p}"]`);
      if (!(await box.isChecked())) await box.check();
    }
    await owner.locator('input[value="billing.charge"]').scrollIntoViewIfNeeded();
    await shot(owner, "05b-role");
    await owner.locator('main button[type="submit"]').last().click();
    await settle(owner);
  });
  await step(owner, "services (price list)", async () => {
    await owner.goto(`${C}/services`);
    await shot(owner, "06-services", { full: true });
  });
  await step(owner, "templates", async () => {
    await owner.goto(`${C}/templates`);
    await shot(owner, "07-templates", { full: true });
    await owner.locator('main a[href*="/templates/"]').filter({ hasText: /qalqonsimon/i }).first().click();
    await owner.waitForURL(/\/templates\/[0-9a-f-]{36}/);
    await shot(owner, "08-template-edit");
  });
  await step(owner, "doctors and schedule", async () => {
    await owner.goto(`${C}/doctors`);
    await shot(owner, "09-doctors");
  });

  // ---------- Cashier: shift ----------
  const cash = await signIn(browser, cashLogin, password);
  await step(cash, "cashier: open the shift", async () => {
    await cash.goto(`${C}/cash`);
    await settle(cash);
    const f = cash.locator('input[name="openingFloat"]');
    if (await f.count()) await f.fill("100000");
    await shot(cash, "31-cash-open");
    await cash.locator('form:has(input[name="openingFloat"]) button[type="submit"]').first().click();
    await settle(cash);
  });

  // ---------- Reception ----------
  const desk = await signIn(browser, deskLogin, password);
  await step(desk, "desk: empty", async () => {
    await desk.goto(`${C}/desk`);
    await shot(desk, "10-desk");
  });
  const register = async (p: { last: string; first: string; year: string; sex: string; address: string; services: RegExp[]; pay: "full" | "debt"; bp: [string, string]; pulse: string; w: string; h: string }, name?: string) => {
    await desk.goto(`${C}/desk`);
    await settle(desk);
    await desk.fill('input[name="lastName"]', p.last);
    await desk.fill('input[name="firstName"]', p.first);
    await desk.fill('input[name="birthDate"]', p.year);
    // Sex: two big buttons (radios behind them).
    await desk.locator(`label:has(input[name="sex"][value="${p.sex}"])`).first().click();
    await desk.fill('input[name="address"]', p.address).catch(() => undefined);
    // The desk is a four-step wizard: patient → services → measurements → doctor.
    const next = async () => {
      const b = desk.locator("main button:visible").filter({ hasText: /Keyingi/ });
      if (await b.count()) {
        await b.first().click();
        await desk.waitForTimeout(400);
      }
    };
    await next();
    for (const sv of p.services) await desk.locator("label:visible").filter({ hasText: sv }).first().click();
    // Only where this account may take money (a radio); a reception account just sends the services.
    const mode = desk.locator(`label:visible:has(input[type="radio"][name="payMode"][value="${p.pay}"])`);
    if (await mode.count()) await mode.first().click();
    await next();
    // Measurements only where this account may record them.
    for (const [n, v] of [["HEIGHT", p.h], ["WEIGHT", p.w], ["SYSTOLIC_BP", p.bp[0]], ["DIASTOLIC_BP", p.bp[1]], ["HEART_RATE", p.pulse]] as const) {
      const f = desk.locator(`input[name="${n}"]:visible`);
      if (await f.count()) await f.fill(v);
    }
    if (name) await shot(desk, name, { full: true });
    await next();
    await desk.locator('form:has(input[name="lastName"]) button[type="submit"]:visible').last().click();
    await desk.waitForURL(/done=/, { timeout: 30_000 });
  };
  await step(desk, "desk: first patient", async () => {
    await register({ last: "Aliyev", first: "Botir", year: "1962", sex: "MALE", address: "Qo'rg'ontepa tumani (namuna)", services: [/Kardiolog ko'ruvi/, /^EKG/], pay: "full", bp: ["150", "95"], pulse: "84", w: "86", h: "172" }, "11-desk-filled");
    await shot(desk, "12-desk-done", { full: true });
  });
  await step(desk, "ticket", async () => {
    const href = await desk.locator('a[href*="/desk/ticket/"]').first().getAttribute("href");
    if (!href) throw new Error("no ticket link");
    await desk.goto(`${BASE}${href}`);
    await shot(desk, "13-ticket");
  });
  await step(desk, "desk: second and third patient", async () => {
    await register({ last: "Karimova", first: "Nodira", year: "1990", sex: "FEMALE", address: "Andijon (namuna)", services: [/Bachadon va ortiqlari/], pay: "debt", bp: ["110", "70"], pulse: "76", w: "62", h: "163" });
    await register({ last: "Rahimov", first: "Sardor", year: "1975", sex: "MALE", address: "Qo'rg'ontepa (namuna)", services: [/Qalqonsimon bez/], pay: "full", bp: ["130", "85"], pulse: "70", w: "80", h: "178" });
    await desk.goto(`${C}/desk`);
    await shot(desk, "14-desk-queue", { full: true });
  });
  await step(desk, "queue page", async () => {
    await desk.goto(`${C}/queue`);
    await shot(desk, "15-queue", { full: true });
  });

  // ---------- Cashier: checkout ----------
  const payAt = async (name: string, mode: RegExp, fill?: () => Promise<void>, shotName?: string) => {
    await cash.goto(`${C}/checkout`);
    await settle(cash);
    await cash.locator("main a, main button").filter({ hasText: name }).first().click();
    await cash.waitForURL(/patient=/);
    await settle(cash);
    await cash.locator("main label, main button").filter({ hasText: mode }).first().click();
    if (fill) await fill();
    if (shotName) await shot(cash, shotName, { full: true });
    await cash.locator('main form:has(input[name="payMode"]) button[type="submit"]').last().click();
    await settle(cash);
  };
  await step(cash, "checkout list", async () => {
    await cash.goto(`${C}/checkout`);
    await shot(cash, "32-checkout");
  });
  await step(cash, "checkout: Aliyev pays all in cash, receipt", async () => {
    await payAt("Aliyev", /^\s*Hammasi\s*$/, undefined, "33-checkout-pay");
    await shot(cash, "34-checkout-paid", { full: true });
    const r = cash.locator('a[href*="/receipt"]').first();
    if (await r.count()) {
      await cash.goto(new URL((await r.getAttribute("href"))!, cash.url()).toString().replace(/[?&]print=1/, ""));
      await shot(cash, "35-receipt");
    }
  });
  await step(cash, "checkout: Rahimov mixed cash + card; Karimova part", async () => {
    await payAt("Rahimov", /^\s*Aralash\s*$/, async () => {
      const inputs = cash.locator('main form:has(input[name="payMode"]) input[inputmode="decimal"]');
      await inputs.nth(0).fill("40000");
      await inputs.nth(1).fill("30000");
    }, "36-checkout-mixed");
    await payAt("Karimova", /^\s*Bir qismi\s*$/, async () => {
      await cash.locator('main form:has(input[name="payMode"]) input[name="amount"]').first().fill("20000");
    });
  });

  // ---------- Doctor (the owner is the doctor): the visit sheet ----------
  let encounterUrl = "";
  const railTab = async (page: Page, name: RegExp) => {
    await page.getByRole("tab", { name }).first().click();
    await page.waitForTimeout(400);
  };
  await step(owner, "my patients today, the visit sheet", async () => {
    await owner.goto(`${C}/my-queue`);
    await shot(owner, "16-my-queue", { full: true });
    await owner.locator("main li").filter({ hasText: "Aliyev" }).locator('form:has(input[name="appointmentId"]) button').last().click();
    await owner.waitForURL(/\/encounters\/[0-9a-f-]{36}/);
    encounterUrl = owner.url();
    await shot(owner, "17-visit-top");
  });
  await step(owner, "the clinic's template on the sheet", async () => {
    await railTab(owner, /Shablon/);
    await owner.locator("#rail-templates-slot").getByText(/Kardiolog|Кардиолог/).first().click();
    await owner.waitForTimeout(800);
    await owner.locator('[name="dxPrimary"]').first().fill("Gipertoniya kasalligi II bosqich (namuna)");
    await shot(owner, "18-sheet-template");
  });
  await step(owner, "medicines as on paper", async () => {
    await railTab(owner, /Dori/);
    const area = owner.locator("textarea[aria-describedby$='-hint']").first();
    await area.fill("Bisoprolol 5 mg 1 tab ertalab 1 oy\nLizinopril 10 mg 1 tab kechqurun 1 oy");
    await owner.waitForTimeout(600);
    await shot(owner, "19-sheet-rx");
    await owner.getByRole("button", { name: /qo.shish/ }).filter({ hasText: /\d/ }).first().click();
    await settle(owner);
    await shot(owner, "19a-sheet-rx-done");
  });
  await step(owner, "add a service during the visit (EhoKG)", async () => {
    await owner.getByRole("button", { name: /Xizmat qo.shish/ }).first().click();
    await owner.waitForTimeout(700);
    const form = owner.locator("#add-service form");
    await form.locator("label").filter({ hasText: /EhoKG|Exo|EXO/ }).locator('input[name="serviceIds"]').first().check();
    await shot(owner, "19b-add-service");
    await form.locator('button[type="submit"]').last().click();
    await settle(owner);
    await railTab(owner, /Bugun/);
    await shot(owner, "19c-today-tab");
  });
  await step(owner, "next visit: booked in the desk's queue", async () => {
    await owner.goto(encounterUrl);
    await settle(owner);
    await owner.getByRole("button", { name: /^2 hafta$/ }).first().click();
    await owner.keyboard.press("Control+s");
    await settle(owner);
    await owner.locator('[name="nextVisitDate"]').first().scrollIntoViewIfNeeded();
    await shot(owner, "19d-return-booked");
  });
  await step(owner, "the visit paper, edit before printing", async () => {
    // The toolbar's print menu: the visit paper first (the sheet is saved, then the paper opens).
    const first = owner.locator("button[name='op'][value^='paper:']").first();
    if (!(await first.isVisible())) await owner.locator("summary[title='Chop etish']").first().click().catch(() => undefined);
    await first.click();
    await owner.waitForURL(/\/(document|summary)/, { timeout: 30_000 });
    await shot(owner, "20-visit-paper", { full: true });
    const edit = owner.getByRole("button", { name: /Matnni o.zgartirish/ });
    if (await edit.count()) {
      await edit.first().click();
      await owner.waitForTimeout(500);
      await shot(owner, "20b-paper-edit");
    }
  });
  await step(owner, "finish the visit", async () => {
    await owner.goto(encounterUrl);
    await settle(owner);
    await owner.locator('[name="examination"]').first().fill("Umumiy ahvoli qoniqarli. AQB 150/95 (namuna).").catch(() => undefined);
    await owner.locator("button[name='op'][value='finish']").first().click();
    await owner.waitForURL(/my-queue/, { timeout: 30_000 });
    await shot(owner, "21-finished", { full: true });
  });
  await step(owner, "UTT with the clinic template (today's work button)", async () => {
    const openRahimov = async () => {
      await owner.goto(`${C}/my-queue`);
      await settle(owner);
      await owner.locator("main li").filter({ hasText: "Rahimov" }).locator('form:has(input[name="appointmentId"]) button').last().click();
      await owner.waitForURL(/\/encounters\/[0-9a-f-]{36}/);
      await settle(owner);
      await railTab(owner, /Bugun/);
    };
    await openRahimov();
    await owner.locator("form:has(input[name='target']) button").filter({ hasText: /Qalqonsimon/ }).first().click();
    await owner.waitForURL(/\/study/);
    await settle(owner);
    const boxes = owner.locator("main input:visible:not([type=hidden]):not([type=checkbox]):not([name=title])");
    const vals = ["0,5", "6,8", "1,7", "1,6", "5,2", "1,7", "1,5", "19", "112"];
    for (let i = 0; i < Math.min(vals.length, await boxes.count()); i++) await boxes.nth(i).fill(vals[i]!, { timeout: 2000 }).catch(() => undefined);
    const c = owner.locator('textarea[name="conclusion"]');
    if (await c.count()) await c.fill(`Exobelgilar bo'yicha qalqonsimon bez I darajali giperplaziyasi (namuna).\n${await c.inputValue()} endokrinolog ko'rigi.`);
    await shot(owner, "22-utt-form", { full: true });
    await owner.locator('input[name="reviewed"]').check(); // the doctor confirms the blank
    await owner.locator('main form button[type="submit"]').first().click();
    await owner.waitForURL(/my-queue/, { timeout: 30_000 });
    await settle(owner);
    await shot(owner, "22b-utt-done");
    // The study again from the queue: the saved result with its print button.
    await owner.locator("main li").filter({ hasText: "Rahimov" }).first().locator("a, button").filter({ hasText: /UTT/ }).first().click();
    await settle(owner);
    const href = await owner.locator('a[href*="/diagnostics/"][href$="/print"]').first().getAttribute("href");
    const back = owner.url();
    await owner.goto(`${BASE}${href}`);
    await shot(owner, "23-utt-print", { full: true });
    await owner.goto(back);
    await settle(owner);
    await owner.locator("main a").filter({ hasText: /Ko.rikni ochish/ }).first().click();
    await owner.waitForURL(/\/encounters\/[0-9a-f-]{36}$/);
    await settle(owner);
    await owner.locator('[name="examination"]').first().fill("Qalqonsimon bez UTT bajarildi (namuna).", { timeout: 3000 }).catch(() => undefined);
    await owner.locator('[name="dxPrimary"]').first().fill("Qalqonsimon bez giperplaziyasi (namuna)", { timeout: 3000 }).catch(() => undefined);
    await owner.locator("button[name='op'][value='finish']").first().click();
    await owner.waitForURL(/my-queue/, { timeout: 30_000 });
  });
  await step(desk, "desk: print the doctor's papers", async () => {
    await desk.goto(`${C}/desk`);
    await settle(desk);
    // Rahimov: paid, seen by the doctor (visit paper, medicines, UTT).
    const row = desk.locator("main li, main tr, main article").filter({ hasText: "Rahimov" }).locator('a[href*="/desk/print/"]');
    const href = (await row.count()) ? await row.first().getAttribute("href") : await desk.locator('a[href*="/desk/print/"]').first().getAttribute("href");
    await desk.goto(`${BASE}${href}`);
    await shot(desk, "25b-desk-print", { full: true });
    const more = desk.locator("details summary").filter({ hasText: /Yana/ });
    if (await more.count()) {
      await more.first().click();
      await shot(desk, "25c-desk-print-more", { full: true });
    }
  });
  await step(desk, "desk: the return visit on its day", async () => {
    const d = new Date(Date.now() + 14 * 864e5 + 5 * 36e5).toISOString().slice(0, 10);
    await desk.goto(`${C}/queue?date=${d}`);
    await shot(desk, "15b-queue-return", { full: true });
  });
  // ---------- The doctor's own sheets: drop-downs, children's norms, tables, 17 segments, FIGO ----------
  const studyFrom = async (who: string, svc: RegExp) => {
    await owner.goto(`${C}/my-queue`);
    await settle(owner);
    await owner.locator("main li").filter({ hasText: who }).first().locator("form button, a").filter({ hasText: svc }).first().click();
    await owner.waitForURL(/\/study/);
    await settle(owner);
  };
  const blank = async (key: string, v: string) => {
    await owner.locator(`[data-blank="${key}"]`).click();
    await owner.keyboard.press("Control+A");
    await owner.keyboard.type(v);
  };
  const studyDone = async (conclusion: string) => {
    await owner.locator('textarea[name="conclusion"]').first().fill(conclusion);
    await owner.locator('input[name="reviewed"]').check(); // the doctor confirms the blank
    await owner.getByRole("button", { name: /^Tayyor$/ }).click();
    await owner.waitForURL((u) => !u.pathname.endsWith("/study"), { timeout: 30_000 });
    await settle(owner);
  };
  const printStudy = async (who: string, svc: RegExp, name: string) => {
    await studyFrom(who, svc);
    const href = await owner.locator('a[href*="/diagnostics/"][href$="/print"]').first().getAttribute("href");
    await owner.goto(`${BASE}${href}`);
    await shot(owner, name, { full: true });
  };
  await step(desk, "desk: a child, an echo, a uterus", async () => {
    await register({ last: "Sobirov", first: "Jasur", year: "15.03.2020", sex: "MALE", address: "Andijon (namuna)", services: [/Buyrak/], pay: "full", bp: ["", ""], pulse: "", w: "", h: "" });
    await register({ last: "Toshmatov", first: "Ilhom", year: "1958", sex: "MALE", address: "Andijon (namuna)", services: [/EhoKG/], pay: "full", bp: ["160", "100"], pulse: "76", w: "90", h: "172" });
    await register({ last: "Yusupova", first: "Malika", year: "1980", sex: "FEMALE", address: "Andijon (namuna)", services: [/Bachadon va ortiqlari/], pay: "full", bp: ["", ""], pulse: "", w: "", h: "" });
    for (const n of ["Sobirov Jasur", "Toshmatov Ilhom", "Yusupova Malika"]) await payAt(n, /^\s*Hammasi\s*$/);
  });
  await step(owner, "child's kidneys: norm for his age, drop-down, the doctor's tables", async () => {
    await studyFrom("Sobirov", /Buyrak/);
    await blank("rkLength", "70");
    await blank("rkWidth", "30");
    await blank("rkParenchyma", "9");
    await blank("lkLength", "64");
    await owner.locator('[role="combobox"][data-blank="rkContour"]').click();
    await owner.waitForTimeout(400);
    await shot(owner, "42-choice-list");
    await owner.keyboard.press("Escape");
    await owner.locator("main").getByText(/jadvallari/).first().scrollIntoViewIfNeeded();
    await shot(owner, "43-ref-tables");
    await studyDone("Buyraklar exobelgilari yoshiga mos (namuna).");
    await printStudy("Sobirov", /Buyrak/, "44-child-print");
  });
  await step(owner, "echo: the 17-segment map", async () => {
    await studyFrom("Toshmatov", /EhoKG/);
    const segs = owner.locator('svg [role="button"]');
    await segs.nth(6).click();
    await segs.nth(12).click();
    await segs.nth(12).click();
    await owner.locator("#wall-motion-title").scrollIntoViewIfNeeded();
    await owner.waitForTimeout(400);
    await shot(owner, "45-wall-motion");
    await studyDone("Chap qorincha oldingi devorida mahalliy qisqaruvchanlik buzilgan (namuna).");
    await printStudy("Toshmatov", /EhoKG/, "46-echo-print");
  });
  await step(owner, "uterus: FIGO type of a fibroid", async () => {
    await studyFrom("Yusupova", /Bachadon/);
    await owner.locator('[data-blank="myoma"]').click();
    await owner.waitForTimeout(400);
    await shot(owner, "47-figo");
    await owner.locator('[role="listbox"] [role="option"]').nth(4).click();
    await blank("myomaSize", "18");
    await studyDone("Bachadon miomasi, FIGO 4 tip (namuna).");
  });
  await step(owner, "templates: import a newer version", async () => {
    await owner.goto(`${C}/templates?panel=import`);
    await settle(owner);
    await owner.setInputFiles('input[name="file"]', path.join(process.cwd(), "docs", "klinikalar", "farhod-medservis-shablonlar.json"));
    await owner.locator('input[name="replace"]').check();
    await shot(owner, "48-template-import");
    await owner.goto(`${C}/templates`);
  });

  await step(owner, "patient card", async () => {
    await owner.goto(`${C}/patients?q=Aliyev`);
    await settle(owner);
    await owner.getByRole("link", { name: /Aliyev/ }).first().click();
    await owner.waitForURL(/\/patients\/[0-9a-f-]{36}/);
    await shot(owner, "24-patient-card");
  });

  // ---------- Money ----------
  await step(desk, "desk: today's queue at the end", async () => {
    await desk.goto(`${C}/desk`);
    await shot(desk, "25-desk-end", { full: true });
  });
  await step(cash, "checkout: still unpaid (the doctor's extra EhoKG, the part left)", async () => {
    await cash.goto(`${C}/checkout`);
    await shot(cash, "37-checkout-end");
  });
  await step(cash, "close the shift", async () => {
    await cash.goto(`${C}/cash`);
    await settle(cash);
    await cash.locator('main form input:not([type="hidden"])').last().fill("140000");
    await shot(cash, "38-cash-close");
    await cash.locator('main form button[type="submit"]').last().click();
    await settle(cash);
  });
  await step(owner, "billing list", async () => {
    await owner.goto(`${C}/billing`);
    await shot(owner, "26-billing");
  });
  await step(owner, "cash", async () => {
    await owner.goto(`${C}/cash`);
    await shot(owner, "27-cash");
  });
  await step(owner, "reports", async () => {
    await owner.goto(`${C}/reports`);
    await shot(owner, "28-reports");
  });
  await step(owner, "control centre", async () => {
    await owner.goto(`${C}/control`);
    await shot(owner, "39-control");
  });

  // ---------- Phone ----------
  await step(owner, "phone view", async () => {
    const phone = await signIn(browser, deskLogin, password, { width: 390, height: 844 });
    await phone.goto(`${C}/desk`);
    await shot(phone, "29-phone-desk");
  });

  // ---------- Test-patient removal (last: it empties the demo) ----------
  // ---------- Next week: a returning patient ----------
  // LOCAL demo database only: today's visits are moved one week back, as if a week had passed.
  await step(owner, "a week later", async () => {
    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    await db.query(
      `UPDATE "Appointment" SET "startsAt" = "startsAt" - interval '7 days', "endsAt" = "endsAt" - interval '7 days', "queueNumber" = NULL
        WHERE "tenantId" = (SELECT id FROM "Tenant" WHERE slug = $1)`,
      [SLUG],
    );
    await db.end();
  });
  await step(desk, "returning patient: search by surname + year", async () => {
    await desk.goto(`${C}/desk?q=${encodeURIComponent("Aliyev 1962")}`);
    await shot(desk, "40-desk-search-year");
    await desk.locator("main a, main button").filter({ hasText: /Tanlash|Tanla|Aliyev/ }).first().click();
    await desk.waitForTimeout(1000);
    await shot(desk, "41-desk-returning");
    const next = async () => {
      const b = desk.locator("main button:visible").filter({ hasText: /Keyingi/ });
      if (await b.count()) {
        await b.first().click();
        await desk.waitForTimeout(400);
      }
    };
    if (!(await desk.locator("label:visible").filter({ hasText: /^\s*EKG/ }).count())) await next();
    await desk.locator("label:visible").filter({ hasText: /^\s*EKG/ }).first().click();
    await next();
    for (const [n, v] of [["SYSTOLIC_BP", "140"], ["DIASTOLIC_BP", "90"], ["HEART_RATE", "78"]] as const) {
      const fld = desk.locator(`input[name="${n}"]:visible`);
      if (await fld.count()) await fld.fill(v);
    }
    await next();
    await desk.locator('main form button[type="submit"]:visible').last().click();
    await desk.waitForURL(/done=/, { timeout: 30_000 });
  });
  await step(desk, "returning patient: new patient for comparison", async () => {
    await register({ last: "Tursunova", first: "Malika", year: "1988", sex: "FEMALE", address: "Qo'rg'ontepa (namuna)", services: [/Kardiolog ko'ruvi/], pay: "debt", bp: ["120", "80"], pulse: "72", w: "64", h: "160" });
  });
  await step(owner, "doctor: first visit vs returning", async () => {
    await owner.goto(`${C}/my-queue`);
    await shot(owner, "42-my-queue-returning");
  });
  await step(owner, "returning patient: last time's paper in one click", async () => {
    await owner.locator("main li").filter({ hasText: "Aliyev" }).locator('form:has(input[name="appointmentId"]) button').last().click();
    await owner.waitForURL(/\/encounters\/[0-9a-f-]{36}/);
    await shot(owner, "42b-prev-offer");
    await owner.getByRole("button", { name: /O.tgan qog.ozni olish/ }).first().click();
    await owner.waitForTimeout(600);
    await shot(owner, "42c-prev-taken");
  });
  await step(desk, "patients list and quick filters", async () => {
    await desk.goto(`${C}/patients`);
    await shot(desk, "43-patients");
    await desk.goto(`${C}/patients?f=today`);
    await shot(desk, "44-patients-today");
  });
  await step(desk, "patient card with visits", async () => {
    await desk.goto(`${C}/patients?q=${encodeURIComponent("Aliyev")}`);
    await settle(desk);
    await desk.locator("main a").filter({ hasText: "Aliyev" }).first().click();
    await desk.waitForURL(/\/patients\/[0-9a-f-]{36}/);
    await shot(desk, "45-patient-card-desk", { full: true });
  });

  // ---------- Every section, one picture each (owner) ----------
  await step(owner, "tour of every section", async () => {
    await owner.goto(C);
    await settle(owner);
    const links = [...new Set(await owner.locator("nav a[href^='/c/'], aside a[href^='/c/'], header a[href^='/c/']").evaluateAll((as) => as.map((a) => (a as HTMLAnchorElement).getAttribute("href")!)))]
      .filter((h) => !h.includes("?"));
    for (const href of links) {
      const name = href.replace(`/c/${SLUG}`, "").replace(/^\//, "") || "home";
      await owner.goto(`${BASE}${href}`);
      await shot(owner, `t-${name.replace(/\//g, "-")}`);
    }
  });
  await step(cash, "tour: cashier pages", async () => {
    for (const p of ["checkout", "cash"]) {
      await cash.goto(`${C}/${p}`);
      await shot(cash, `t-${p}`);
    }
  });

  await step(owner, "purge card", async () => {
    await owner.goto(`${C}/settings?tab=data`);
    await settle(owner);
    const form = owner.locator('form:has(input[name="confirm"])');
    await form.scrollIntoViewIfNeeded();
    await form.locator('input[name="confirm"]').fill(SLUG);
    await settle(owner);
    // The card around the form: the nearest ancestor that also holds the card title.
    const box = await form.evaluate((f) => {
      let el: HTMLElement | null = f as HTMLElement;
      while (el && !(el.textContent ?? "").includes("Sinov bemorlarini tozalash")) el = el.parentElement;
      const r = el!.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    await owner.screenshot({ path: path.join(OUT, "f-30-purge.png"), clip: box });
    console.log("  ▸ f-30-purge.png (not submitted)");
  });

  await browser.close();
  console.log(failures.length ? `\n${failures.length} step(s) failed: ${failures.join("; ")}` : "\nall screenshots taken");
  process.exit(failures.length ? 1 : 0);
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
