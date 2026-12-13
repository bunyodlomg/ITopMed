/**
 * DEV ONLY: a synthetic cardiology clinic on the doctor's own Word blanks
 * ("Кардиолог кўруви" and the study reports from farhod-medservis.json, under a
 * made-up name, phone and the ITop Med logo), with one invented patient seen
 * monthly for half a year: blood pressure, pulse and weight readings for the
 * trend charts, today's visit with measurements, medicines, the next visit and
 * its plan - everything the visit paper prints.
 *
 *   npm run db:start   (keep running)
 *   npx tsx --conditions=react-server scripts/dev-cardio-demo.ts
 *
 * Refuses to run unless APP_URL points at this computer. The password goes to
 * .dev-mailbox/KARDIO-DEMO-LOGIN.txt (git-ignored). Synthetic data only.
 */
import "dotenv/config";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { registerWalkIn } from "../src/server/appointments/appointments";
import { loginClinicUser, resolveClinic, validateClinicSession } from "../src/server/auth/clinic-auth";
import { createPlatformUser } from "../src/server/auth/platform-auth";
import { saveLetterhead } from "../src/server/clinic/branding";
import { listOperationalBranches } from "../src/server/clinic/context";
import { addScheduleBlock, getMyDoctorProfileId } from "../src/server/clinic/doctors";
import { listServices } from "../src/server/clinic/resources";
import { platformDb } from "../src/server/db";
import { addPrescription } from "../src/server/emr/prescriptions";
import { recordVitals, startVisit } from "../src/server/emr/record";
import { saveVisitSheet } from "../src/server/emr/visit-sheet";
import { registerPatient } from "../src/server/patients/patients";
import { suggestPassword } from "../src/server/security/password";
import { addDays, todayIn } from "../src/server/scheduling/time";
import { createClinicFromSpec } from "./lib/create-clinic";

const META = { ip: "127.0.0.1", userAgent: "dev-cardio-demo" };
// A new clinic each run (a run that failed half-way leaves its clinic behind, harmless in development).
const SUFFIX = Math.random().toString(36).slice(2, 6);
const SLUG = `kardio-namuna-${SUFFIX}`;
const LOGIN = `kardio.${SUFFIX}`;

async function main() {
  const appUrl = process.env.APP_URL ?? "";
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(appUrl)) throw new Error(`Runs only against a local APP_URL (got "${appUrl}").`);
  if (await platformDb().tenant.findUnique({ where: { slug: SLUG } })) {
    console.log(`"${SLUG}" already exists. Login: .dev-mailbox/KARDIO-DEMO-LOGIN.txt`);
    return;
  }
  const password = `${suggestPassword()}-${suggestPassword()}`;
  const dir = path.join(process.cwd(), ".dev-mailbox");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "KARDIO-DEMO-LOGIN.txt"), [`Synthetic cardiology demo: ${appUrl.replace(/\/$/, "")}/login`, `  login:    ${LOGIN}`, `  password: ${password}`, `  clinic:   /c/${SLUG}`, ""].join("\n"), "utf8");
  if (!(await platformDb().platformUser.findFirst({ where: { role: "SUPER_ADMIN", status: "ACTIVE" } }))) {
    await createPlatformUser({ username: "demo-admin", fullName: "Demo SuperAdmin", password: `${suggestPassword()}-${suggestPassword()}`, role: "SUPER_ADMIN" });
  }

  // The doctor's blanks under made-up clinic details.
  const real = JSON.parse(fs.readFileSync(path.join(process.cwd(), "scripts/deploy/clinics/farhod-medservis.json"), "utf8")) as Record<string, unknown>;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "itm-kardio-"));
  fs.copyFileSync(path.join(process.cwd(), "public/brand/mark.png"), path.join(tmp, "logo.png"));
  const spec = { ...real, name: "Namuna Kardio (sintetik)", slug: SLUG, legalName: "\"NAMUNA KARDIO\" MChJ", licenseText: "Litsenziya № 0000 (namuna)", address: "Toshkent, Namuna ko'chasi 1", contactPhone: "+998 90 000 00 00", ownerDoctorPhone: "+998 90 000 00 01", logoFile: "logo.png" };
  const specFile = path.join(tmp, "spec.json");
  fs.writeFileSync(specFile, JSON.stringify(spec));
  await createClinicFromSpec(specFile, LOGIN, "Namunov Doktor", password);
  fs.rmSync(tmp, { recursive: true, force: true });

  const login = await loginClinicUser(LOGIN, password, META);
  if (!login.ok) throw new Error(`sign-in failed: ${login.reason}`);
  const principal = (await validateClinicSession(login.token))!;
  const ctx = (await resolveClinic(principal, SLUG))!;
  await saveLetterhead(ctx, { licenseText: spec.licenseText, locationUrl: "", channelUrl: "https://t.me/namuna_kardio_demo" }, META);
  const branch = (await listOperationalBranches(ctx))[0]!;
  const doctor = (await getMyDoctorProfileId(ctx))!;
  const today = todayIn(ctx.tenant.timezone);
  for (let w = 1; w <= 7; w++) await addScheduleBlock(ctx, doctor, { weekday: w, start: "08:00", end: "17:00", branchId: branch.id }, META).catch(() => undefined);
  const services = await listServices(ctx);
  const sid = (re: RegExp) => services.find((s) => re.test(s.name) && s.priceMinor > 0n)?.id;

  const reg = await registerPatient(ctx, { lastName: "Sinovov", firstName: "Birinchi", middleName: "Namunovich", birthDate: "1962", sex: "MALE", phone: "", address: "Toshkent sh., Namuna mahallasi" }, { confirmNotDuplicate: true }, META);
  if (!reg.ok) throw new Error("patient");
  const patientId = reg.id;
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();

  // Half a year of monthly visits: the pressure comes down on treatment, the weight too.
  const history = [
    { months: 6, sys: 172, dia: 104, hr: 96, w: 98, spo2: 94 },
    { months: 5, sys: 165, dia: 100, hr: 92, w: 97, spo2: 95 },
    { months: 4, sys: 158, dia: 96, hr: 90, w: 96, spo2: 95 },
    { months: 3, sys: 150, dia: 94, hr: 86, w: 95, spo2: 96 },
    { months: 2, sys: 146, dia: 90, hr: 84, w: 94, spo2: 96 },
    { months: 1, sys: 140, dia: 88, hr: 80, w: 93, spo2: 97 },
  ];
  for (const h of history) {
    const appt = await registerWalkIn(ctx, { patientId, doctorProfileId: doctor, branchId: branch.id, serviceId: "", adminNote: "" }, META);
    const enc = await startVisit(ctx, appt, META);
    await recordVitals(ctx, patientId, { SYSTOLIC_BP: String(h.sys), DIASTOLIC_BP: String(h.dia), HEART_RATE: String(h.hr), WEIGHT: String(h.w), HEIGHT: "170", SPO2: String(h.spo2), PULSE_RHYTHM: h.months > 3 ? "1" : "0" }, META, { encounterId: enc });
    await saveVisitSheet(ctx, enc, { complaints: "Bosh ogʻrigʻi, holsizlik", history: "", examination: "Umumiy ahvoli qoniqarli.", plan: "Tuzsiz parhez.", dxPrimary: "Gipertoniya kasalligi II bosqich", dxSecondary: "", dxComplication: "", nextVisitDate: "" }, true, META);
    const at = new Date(Date.now() - h.months * 30 * 86_400_000).toISOString().replace("Z", "");
    await owner.query(`UPDATE "VitalSign" SET "measuredAt" = $2 WHERE "encounterId" = $1`, [enc, at]);
    await owner.query(`UPDATE "Encounter" SET "startedAt" = $2, "closedAt" = $2, "createdAt" = $2 WHERE "id" = $1`, [enc, at]);
    await owner.query(`UPDATE "Appointment" SET "startsAt" = $2, "endsAt" = $2::timestamp + interval '20 minutes' WHERE "id" = $1`, [appt, at]);
  }
  await owner.end();

  // Today's visit, left open for the doctor: measurements, medicines, next visit and its plan.
  const appt = await registerWalkIn(ctx, { patientId, doctorProfileId: doctor, branchId: branch.id, serviceId: sid(/kardiolog/i) ?? "", adminNote: "" }, META);
  const enc = await startVisit(ctx, appt, META);
  await recordVitals(ctx, patientId, { SYSTOLIC_BP: "152", DIASTOLIC_BP: "94", HEART_RATE: "88", PULSE_RHYTHM: "1", SPO2: "95", WEIGHT: "92", HEIGHT: "170", TEMPERATURE: "36.6" }, META, { encounterId: enc });
  await addPrescription(ctx, enc, { drug: "Bisoprolol 5 mg", dose: "1/2 tabletka", frequency: "kuniga 1 mahal", times: "08:00", durationDays: "30" }, META);
  await addPrescription(ctx, enc, { drug: "Lozartan 50 mg", dose: "1 tabletka", frequency: "kuniga 2 mahal", times: "08:00,20:00", durationDays: "30" }, META);
  const nextServices = [sid(/kardiolog/i), sid(/exo|эхо|эхокг/i)].filter(Boolean).join(",");
  await saveVisitSheet(
    ctx,
    enc,
    {
      complaints: "Yurak sohasida vaqti-vaqti bilan sanchiq, hansirash",
      history: "",
      examination: "Умумий аҳволи қониқарли, ҳушида. Юрак тонлари аритмик. А/Б __/__ мм.сим.уст. Қорни юмшоқ оғриқсиз.",
      plan: "Tuzsiz parhez.\nKuniga 5–7 ming qadam yurish.",
      dxPrimary: "Gipertoniya kasalligi II bosqich, 2-daraja",
      dxSecondary: "Yurak ritmining buzilishi",
      dxComplication: "",
      nextVisitDate: addDays(today, 30),
      nextPlan: { nextServices, nextLabs: "", nextNote: "Och qoringa keling" },
    },
    false,
    META,
  );
  console.log(`Ready: /c/${SLUG}/encounters/${enc} — login in .dev-mailbox/KARDIO-DEMO-LOGIN.txt`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
