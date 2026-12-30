/**
 * `npm run i18n:screens` — opens every clinic screen in each language and lists
 * text written in the wrong alphabet for that language (Latin words on an
 * Uzbek-Cyrillic or Russian screen, Cyrillic words on an Uzbek-Latin or English
 * screen). Catalog checks (`npm run i18n:check`) cannot see hard-coded text,
 * text built on the server in a fixed language, or stale cached screens; this can.
 *
 * Needs a running app and a clinic account (the same ITM_AUDIT_* variables as ui:audit):
 *   ITM_AUDIT_LOGIN=… ITM_AUDIT_PASSWORD=… npm run i18n:screens -- --slug demo-klinika [--base http://127.0.0.1:3000] [--only lab] [--lang uz-Cyrl]
 *
 * Clinic data (patient, service and medicine names, clinical text) is shown as
 * the clinic wrote it and is never translated: findings inside such values are
 * expected — judge each line. Exit code 1 when anything is found.
 */
import "dotenv/config";
import { chromium, type Page } from "playwright-core";
import pg from "pg";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const BASE = arg("base", "http://127.0.0.1:3000");
const SLUG = arg("slug", "demo-klinika");
const ONLY = arg("only", "");
const LANGS = arg("lang", "uz-Cyrl,uz-Latn,ru,en").split(",");
const LOGIN = process.env.ITM_AUDIT_LOGIN ?? "";
const PASSWORD = process.env.ITM_AUDIT_PASSWORD ?? "";

/** Words that are the same in every language (names, units, standards). */
const ALLOW = new Set(
  [
    "ITop", "Med", "Farhod", "MedServis", "Telegram", "SMS", "PDF", "QR", "ID", "CSV", "ZIP", "HTTPS", "HTTP", "URL", "PIN", "IP", "PC", "USB", "OK", "API", "JSON", "Excel", "Word", "DOCX",
    "Click", "Payme", "Uzum", "Android", "iPhone", "iPad", "iOS", "Windows", "macOS", "Chrome", "Safari", "Edge", "Mini", "App", "ECG", "EKG", "ICD", "MKB", "INN", "STIR", "PINFL", "JSHSHIR",
    "kg", "cm", "mmHg", "BMI", "HL7", "FHIR", "SpO", "bpm", "DICOM", "ATC", "Rh", "ABO", "LOINC", "NYHA", "EF", "QT", "QTc", "QRS", "PQ", "ST", "INR", "CHA", "DS", "VASc", "HAS", "BLED",
    "CKD", "EPI", "KDIGO", "Bazett", "Fridericia", "Cockcroft", "Gault", "DMED", "OFD", "FDI", "SuperAdmin", "WebP", "PNG", "JPG", "JPEG", "KB", "MB", "SHA", "CA", "WiFi", "Wi", "Fi",
    "UZS", "USD", "Ctrl", "Enter", "Tab", "Esc", "Shift", "Alt", "Cmd", "BotFather", "Yandex", "Google", "Start", "LAB", "TSH", "FT", "HBsAg", "HCV", "HBV", "HIV", "RW", "TORCH", "IgG", "IgM",
    "IgA", "IgE", "CA", "CEA", "PSA", "HE", "ROMA", "NSE", "DHEA", "HDV", "HAV", "Anti", "COVID", "HLA", "pH", "ALT", "AST", "GGT", "LDH", "CK", "MB", "CRP", "ASO", "HbA1c", "MCV", "MCH",
    "MCHC", "RDW", "PLT", "WBC", "RBC", "HGB", "HCT", "ESR", "INN", "CRM", "Lorem",
  ].map((w) => w.toLowerCase()),
);

/** Runs in the page: visible text of the main area and the chrome, one entry per text node. */
function visibleText(): string[] {
  const out: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || !n.textContent?.trim()) continue;
    if (el.closest("script,style,noscript,[data-i18n-skip],[translate=no],input,textarea")) continue;
    if (!el.getClientRects().length) continue;
    out.push(n.textContent.trim());
  }
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[aria-label],[placeholder],[title]"))) {
    for (const a of ["aria-label", "placeholder", "title"]) {
      const v = el.getAttribute(a);
      if (v?.trim() && !el.closest("[data-i18n-skip],[translate=no]")) out.push(v.trim());
    }
  }
  return out;
}

function wrongWords(text: string, lang: string): string[] {
  const latin = text.match(/[A-Za-zʻʼ‘’'`]{3,}/g) ?? [];
  const cyr = text.match(/[Ѐ-ӿ]{3,}/g) ?? [];
  if (lang === "uz-Cyrl" || lang === "ru") return latin.map((w) => w.replace(/[ʻʼ‘’'`]/g, "")).filter((w) => w.length >= 3 && !ALLOW.has(w.toLowerCase()));
  return cyr;
}

async function ids() {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  try {
    const t = (await c.query(`SELECT id FROM "Tenant" WHERE slug = $1`, [SLUG])).rows[0]?.id as string | undefined;
    if (!t) throw new Error(`clinic ${SLUG} not found`);
    const one = async (sql: string) => (await c.query(sql, [t])).rows[0]?.id as string | undefined;
    return {
      invoice: await one(`SELECT id FROM "Invoice" WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 1`),
      patient: await one(`SELECT id FROM "Patient" WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 1`),
      encounter: await one(`SELECT id FROM "Encounter" WHERE "tenantId" = $1 ORDER BY "createdAt" DESC LIMIT 1`),
      appointment: await one(`SELECT id FROM "Appointment" WHERE "tenantId" = $1 ORDER BY "startsAt" DESC LIMIT 1`),
      lab: await one(`SELECT id FROM "LabOrder" WHERE "tenantId" = $1 LIMIT 1`),
      service: await one(`SELECT id FROM "Service" WHERE "tenantId" = $1 LIMIT 1`),
      admission: await one(`SELECT id FROM "Admission" WHERE "tenantId" = $1 ORDER BY "admittedAt" DESC LIMIT 1`),
      // An open visit of the signed-in doctor: only its own doctor may send the patient on.
      ownVisit: (await c.query(`SELECT e.id FROM "Encounter" e JOIN "DoctorProfile" d ON d.id = e."doctorProfileId" JOIN "Membership" m ON m.id = d."membershipId" JOIN "User" u ON u.id = m."userId" WHERE e."tenantId" = $1 AND e.status = 'OPEN' AND u.username = $2 LIMIT 1`, [t, LOGIN])).rows[0]?.id as string | undefined,
      member: await one(`SELECT id FROM "Membership" WHERE "tenantId" = $1 LIMIT 1`),
    };
  } finally {
    await c.end();
  }
}

async function main() {
  if (!LOGIN || !PASSWORD) throw new Error("Set ITM_AUDIT_LOGIN and ITM_AUDIT_PASSWORD");
  const x = await ids();
  const c = `/c/${SLUG}`;
  const routes = [
    "/clinics", "/account/security", c, `${c}/control`, `${c}/setup`, `${c}/patients`, `${c}/patients/new`, `${c}/patients/import`, `${c}/appointments`, `${c}/queue`, `${c}/desk`, `${c}/my-queue`, `${c}/my-schedule`,
    `${c}/nurse`, `${c}/lab`, `${c}/lab/tests`, `${c}/billing`, `${c}/cash`, `${c}/checkout`, `${c}/reports`, `${c}/expenses`, `${c}/payment-plans`, `${c}/payouts`, `${c}/my-earnings`, `${c}/recall?list=no_visit`, `${c}/recall`, `${c}/recall?list=debt`, `${c}/feedback`, `${c}/inpatient`, `${c}/inpatient/wards`, `${c}/inventory`, `${c}/hr`, `${c}/doctors`, `${c}/services`,
    `${c}/staff`, `${c}/roles`, `${c}/facilities`, `${c}/structure`, `${c}/structure?add=doctor`, `${c}/structure?tab=departments`, `${c}/structure?tab=parts`, `${c}/branches`, `${c}/integrations`, `${c}/settings`, `${c}/settings?tab=paper`, `${c}/settings?tab=rules`, `${c}/settings?tab=screen`, `${c}/settings?tab=data`, `${c}/audit`, `${c}/support-access`, `${c}/templates`, `${c}/medicines`,
    ...(x.patient ? [`${c}/patients/${x.patient}`, `${c}/patients/${x.patient}/record`, `${c}/patients/${x.patient}/record?tab=visits`, `${c}/patients/${x.patient}/record?tab=results`] : []),
    ...(x.encounter ? [`${c}/encounters/${x.encounter}`] : []),
    ...(x.appointment ? [`${c}/desk/print/${x.appointment}`] : []),
    ...(x.invoice ? [`${c}/billing/${x.invoice}`] : []),
    ...(x.lab ? [`${c}/lab/${x.lab}`] : []),
    ...(x.admission ? [`${c}/inpatient/${x.admission}`] : []),
    ...(x.ownVisit ? [`${c}/encounters/${x.ownVisit}/refer`] : []),
    ...(x.service ? [`${c}/services/${x.service}`] : []),
    ...(x.member ? [`${c}/staff/${x.member}`] : []),
  ].filter((u) => !ONLY || u.includes(ONLY));

  const browser = await chromium.launch({ channel: process.env.ITM_BROWSER ?? "msedge" }).catch(() => chromium.launch({ channel: "chrome" }));
  const ctx = await browser.newContext({ serviceWorkers: "block" });
  const page: Page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill('input[name="username"]', LOGIN);
  await page.fill('input[name="password"]', PASSWORD);
  await Promise.all([page.waitForURL((u) => !u.pathname.endsWith("/login"), { timeout: 60_000 }), page.press('input[name="password"]', "Enter")]);

  let problems = 0;
  for (const lang of LANGS) {
    await ctx.addCookies([{ name: "itm_locale", value: lang, url: BASE }]);
    console.log(`\n══════ ${lang}`);
    for (const r of routes) {
      const res = await page.goto(`${BASE}${r}`, { waitUntil: "networkidle", timeout: 120_000 }).catch(() => null);
      if (!res || res.status() >= 400) {
        console.log(`  ${r}: HTTP ${res?.status() ?? "error"}`);
        continue;
      }
      const texts = [...new Set(await page.evaluate(visibleText))];
      const bad = texts.map((t) => ({ t, w: wrongWords(t, lang) })).filter((b) => b.w.length);
      if (!bad.length) continue;
      console.log(`  ${r}`);
      for (const b of bad) {
        problems++;
        console.log(`    [${b.w.slice(0, 4).join(", ")}] ${b.t.slice(0, 140).replace(/\s+/g, " ")}`);
      }
    }
  }
  await browser.close();
  console.log(problems ? `\n${problems} text(s) in the wrong alphabet (clinic data may be among them).` : "\nNo wrong-alphabet text found.");
  process.exitCode = problems ? 1 : 0;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
