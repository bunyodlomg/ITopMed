/**
 * Speed check on a large synthetic clinic: `npm run bench`.
 *
 * Boots its own throw-away PostgreSQL (never the development or a clinic's
 * database), fills one big clinic and several small ones with synthetic
 * records, then times the services behind the busiest screens: milliseconds
 * (median) and the number of statements sent to the database.
 *
 *   BENCH_PATIENTS=15000   patients of the big clinic (4 visits each)
 *   BENCH_DIR=<folder>     keep the filled database there and reuse it next time
 */
import pg from "pg";
import { openBenchDb } from "./lib/bench-db";

// Every statement that reaches the database, whoever sends it.
let statements = 0;
const send = pg.Client.prototype.query as (...a: unknown[]) => unknown;
pg.Client.prototype.query = function (this: pg.Client, ...a: unknown[]) {
  statements++;
  return send.apply(this, a);
} as typeof pg.Client.prototype.query;

async function measure(name: string, run: () => Promise<unknown>, times = 7) {
  await run();
  const ms: number[] = [];
  const before = statements;
  for (let i = 0; i < times; i++) {
    const t = performance.now();
    await run();
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  console.log(`${name.padEnd(34)} ${ms[times >> 1]!.toFixed(1).padStart(8)} ms  ${String(Math.round((statements - before) / times)).padStart(4)} statements`);
}

async function main() {
  const { big, close } = await openBenchDb();
  try {
    await cases(big);
  } finally {
    await close();
  }
}

async function cases(big: { slug: string; login: string; doctor: string }) {
  const f = await import("../tests/helpers/fixtures");
  const auth = await import("../src/server/auth/clinic-auth");
  const { listDay } = await import("../src/server/appointments/appointments");
  const desk = await import("../src/server/reception/desk");
  const { followUpStatus, freeVisitsOf } = await import("../src/server/billing/rules");
  const patients = await import("../src/server/patients/patients");
  const { listPatients, patientVisitSummaries } = await import("../src/server/patients/overview");
  const { getMyDoctorProfileId, listDoctors } = await import("../src/server/clinic/doctors");
  const { doctorQueueTasks } = await import("../src/server/emr/visit-tasks");
  const { controlCenter } = await import("../src/server/clinic/oversight");
  const { financialReport } = await import("../src/server/billing/reports");
  const { billingOverview, recentPlatformActivity } = await import("../src/server/platform/billing");
  const { getTenantDetail, listTenants } = await import("../src/server/tenancy/provisioning");
  const { liveFingerprint } = (await import("../src/server/clinic/live").catch(() => ({ liveFingerprint: null }))) as { liveFingerprint: null | ((c: unknown) => Promise<unknown>) };
  const { listBranches } = await import("../src/server/clinic/admin");
  const { listServices } = await import("../src/server/clinic/resources");
  const { baseFilter, listPatientBase, patientBaseFigures } = await import("../src/server/patients/base");
  const { recallList } = await import("../src/server/patients/recall");
  const { addDays, todayIn } = await import("../src/server/scheduling/time");

  const actor = await f.platformActor();
  const token = async (login: string) => {
    const r = await auth.loginClinicUser(login, f.PASSWORD, f.META);
    if (!r.ok) throw new Error(r.reason);
    return r.token;
  };
  const context = async (t: string) => (await auth.resolveClinic((await auth.validateClinicSession(t))!, big.slug))!;
  const deskToken = await token(big.login);
  const reception = await context(deskToken);
  const doctor = await context(await token(big.doctor));
  // The owner's figures: the desk's context with the owner's permissions (read only).
  const { PERMISSIONS } = await import("../src/server/authz/permissions");
  const owner = { ...reception, roleKeys: ["clinic_owner"], permissions: new Set(PERMISSIONS) };
  const today = todayIn("Asia/Tashkent");
  const profile = (await getMyDoctorProfileId(doctor))!;

  await measure("every request: session + clinic", () => context(deskToken), 21);
  if (liveFingerprint) await measure("live screens' poll", () => liveFingerprint(reception), 21);
  const rows = await listDay(doctor, today, { doctorProfileId: profile });
  const ids = rows.map((r) => r.patientId);
  await measure("doctor: day list", () => listDay(doctor, today, { doctorProfileId: profile }));
  await measure("doctor: money of the queue", () => desk.todayMoney(doctor, ids));
  await measure("doctor: visit history", () => patientVisitSummaries(doctor, ids));
  await measure("doctor: tasks", () => doctorQueueTasks(doctor, rows.map((a) => ({ appointmentId: a.id, patientId: a.patientId, sex: a.patient.sex, serviceId: a.serviceId, status: a.status }))));
  const all = (await listDay(reception, today)).map((r) => r.patientId);
  await measure("desk: day list", () => listDay(reception, today));
  await measure("desk: money of the day", () => desk.todayMoney(reception, all));
  await measure("desk: free return visits of the day", () => freeVisitsOf(reception, all));
  await measure("desk: one patient's free visit", () => followUpStatus(reception, all[0]!));
  await measure("patients: free return visit now", () => listPatients(reception, "free"));
  await measure("cashier: debtors", () => desk.listDebtors(reception));
  await measure("cashier: money to give back", () => desk.listCreditors(reception));
  await measure("search: name", () => patients.searchPatients(reception, "karimovab ali"));
  await measure("search: phone", () => patients.searchPatients(reception, "9989007919"));
  await measure("search: name + year", () => patients.searchPatients(reception, "Karimov 1958"));
  await measure("patients: everybody, page 1", () => listPatientBase(reception, baseFilter({})));
  await measure("patients: everybody, page 200", () => listPatientBase(reception, baseFilter({ page: "200", sort: "name" })));
  await measure("patients: base in figures", () => patientBaseFigures(reception));
  await measure("desk: known while typing", () => patients.knownPatients(reception, { lastName: "karimovab", firstName: "ali" }));
  await measure("desk: known, all typed", () => patients.knownPatients(reception, { lastName: "karimovab", firstName: "alisher", birthDate: "1958" }));
  await measure("patients: recent", () => listPatients(reception, "recent"));
  await measure("patients: new this month", () => listPatients(reception, "new"));
  await measure("patients: the doctor's own", () => listPatients(doctor, "mine"));
  await measure("call back: never came", () => recallList(reception, "no_visit"));
  await measure("call back: long absent", () => recallList(reception, "absent"));
  await measure("patients: with debt", () => listPatients(reception, "debt"));
  await measure("owner: income of 14 days", () => desk.incomeSummary(owner));
  await measure("owner: control centre", () => controlCenter(owner));
  await measure("owner: financial report, 30 days", () => financialReport(owner, addDays(today, -29), today));
  const [branch] = await listBranches(owner);
  const services = await listServices(owner);
  const docs = await listDoctors(owner);
  let n = 0;
  await measure("desk: register + bill + pay", async () => {
    const r = await desk.deskCheckIn(reception, { lastName: f.uniq("Sintetik"), firstName: f.uniq("B"), birthDate: String(1950 + (n++ % 50)), sex: "MALE", doctorProfileId: docs.find((d) => d.profile)!.profile!.id, branchId: branch!.id, serviceIds: services.slice(0, 2).map((s) => s.id), payMode: "full", method: "CARD", confirmNotDuplicate: "on" }, f.META);
    if (!r.ok) throw new Error("duplicate");
  });
  await measure("console: overview", () => billingOverview(actor));
  await measure("console: activity feed", () => recentPlatformActivity(actor));
  await measure("console: clinics", () => listTenants(actor));
  await measure("console: one clinic", () => getTenantDetail(actor, reception.tenant.id));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
