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
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { startEmbeddedDb } from "./lib/embedded-db";

const PORT = Number(process.env.BENCH_PG_PORT ?? 54360);
const PATIENTS = Number(process.env.BENCH_PATIENTS ?? 15_000);
const url = (role: string) => `postgresql://itopmed_${role}:bench-${role}@localhost:${PORT}/itopmed`;

Object.assign(process.env, {
  NODE_ENV: "test",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: url("app"),
  PLATFORM_DATABASE_URL: url("platform"),
  PORTAL_DATABASE_URL: url("portal"),
  MIGRATION_DATABASE_URL: url("owner"),
  APP_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  AUDIT_HMAC_KEY: Buffer.alloc(32, 9).toString("base64"),
  SMS_TRANSPORT: "none",
});

// Every statement that reaches the database, whoever sends it.
let statements = 0;
const send = pg.Client.prototype.query as (...a: unknown[]) => unknown;
pg.Client.prototype.query = function (this: pg.Client, ...a: unknown[]) {
  statements++;
  return send.apply(this, a);
} as typeof pg.Client.prototype.query;

const U = (kind: string, n: string) => `md5('${kind}' || ${n})::uuid`;
const NOW = "(now() AT TIME ZONE 'UTC')";

/** One insert per table; independent of each other once the staging table exists, so they run side by side. */
const TABLES = [
  `INSERT INTO "Patient"(id,"tenantId",mrn,"lastName","firstName","middleName","birthDate",sex,phone,"createdById","createdAt","updatedAt")
   SELECT ${U("p", "key")}, tid, 'P-' || lpad(n::text, 6, '0'),
     (ARRAY['Karimov','Rahimov','Aliyev','Yusupov','Tursunov','Xolmatov','Nazarov','Qodirov','Ergashev','Mirzayev'])[1 + n % 10] || chr(97 + (n / 10) % 26) || chr(97 + (n / 260) % 26),
     (ARRAY['Alisher','Dilnoza','Bobur','Malika','Sardor','Gulnora','Jasur','Nodira','Otabek','Zilola','Timur'])[1 + n % 11], 'Sintetik',
     date '1940-01-01' + (n * 37 % 28000), (CASE WHEN n % 2 = 0 THEN 'MALE' ELSE 'FEMALE' END)::"Sex", '+9989' || lpad((n::bigint * 7919 % 100000000)::text, 8, '0'),
     uid, ${NOW} - (n % 900) * interval '1 day', ${NOW} FROM bench_a WHERE v = 1`,
  `INSERT INTO "Appointment"(id,"tenantId","patientId","doctorProfileId","branchId","serviceId","startsAt","endsAt",status,source,"queueNumber","checkedInAt","createdById","createdAt","updatedAt")
   SELECT ${U("a", "ak")}, tid, ${U("p", "key")}, did, bid, sid, st, st + interval '1 minute',
     (CASE WHEN now_ THEN (CASE n % 3 WHEN 0 THEN 'CHECKED_IN' WHEN 1 THEN 'COMPLETED' ELSE 'BOOKED' END) WHEN ak % 17 = 0 THEN 'NO_SHOW' WHEN ak % 19 = 0 THEN 'CANCELLED' ELSE 'COMPLETED' END)::"AppointmentStatus",
     'WALK_IN', 1 + n % 199, st, uid, st, st FROM bench_a`,
  `INSERT INTO "Encounter"(id,"tenantId","patientId","doctorProfileId","appointmentId","branchId",status,"startedAt","closedAt","createdAt")
   SELECT ${U("e", "ak")}, tid, ${U("p", "key")}, did, ${U("a", "ak")}, bid, 'CLOSED', st, st, st FROM bench_a WHERE NOT now_`,
  `INSERT INTO "ClinicalNote"(id,"tenantId","encounterId","patientId","authorId",status,complaints,"signedAt","signedById","createdAt","updatedAt")
   SELECT ${U("n", "ak")}, tid, ${U("e", "ak")}, ${U("p", "key")}, uid, 'SIGNED', 'Sintetik matn', st, uid, st, st FROM bench_a WHERE NOT now_`,
  `INSERT INTO "Invoice"(id,"tenantId",number,"patientId","branchId","appointmentId",status,currency,"subtotalMinor","totalMinor","paidMinor","issuedAt","createdById","createdAt","updatedAt")
   SELECT ${U("i", "ak")}, tid, 'INV-' || extract(year FROM st) || '-' || lpad((row_number() OVER (PARTITION BY tid, extract(year FROM st) ORDER BY ak))::text, 6, '0'), ${U("p", "key")}, bid, ${U("a", "ak")},
     (CASE WHEN ak % 23 = 0 THEN 'ISSUED' ELSE 'PAID' END)::"InvoiceStatus", 'UZS', 20000000, 20000000, CASE WHEN ak % 23 = 0 THEN 0 ELSE 20000000 END, st, uid, st, st FROM bench_a`,
  `INSERT INTO "InvoiceLine"(id,"tenantId","invoiceId","serviceId",description,quantity,"unitPriceMinor","totalMinor","createdById","createdAt")
   SELECT ${U("l", "(ak * 2 + x)")}, tid, ${U("i", "ak")}, sid, 'Sintetik xizmat ' || (n + v + x) % 12, 1, 10000000, 10000000, uid, st FROM bench_a, generate_series(0, 1) x`,
  `INSERT INTO "Payment"(id,"tenantId","invoiceId","branchId","amountMinor",currency,method,"idempotencyKey","receivedById","receivedAt")
   SELECT ${U("y", "ak")}, tid, ${U("i", "ak")}, bid, 20000000, 'UZS', (CASE WHEN ak % 3 = 0 THEN 'CARD' ELSE 'CASH' END)::"PaymentMethod", ${U("k", "ak")}::text, uid, st FROM bench_a WHERE ak % 23 <> 0`,
  `INSERT INTO "AuditEvent"(id,seq,"tenantId","actorType","actorId",action,"createdAt")
   SELECT ${U("u", "(ak * 2 + x)")}, nextval('"AuditEvent_seq_seq"'), tid, 'USER', uid, CASE x WHEN 0 THEN 'patient.viewed' ELSE 'invoice.issued' END, st FROM bench_a, generate_series(0, 1) x`,
  `INSERT INTO "Notification"(id,"tenantId","patientId",channel,kind,status,"dedupeKey","dueAt","createdAt","updatedAt")
   SELECT ${U("o", "ak")}, tid, ${U("p", "key")}, 'SMS', 'APPOINTMENT_REMINDER', 'SENT', 'b' || ak, st, st, st FROM bench_a WHERE v = 1`,
];

async function fill() {
  const f = await import("../tests/helpers/fixtures");
  const { importPriceList } = await import("../src/server/clinic/price-list");
  const { addStaffMember, listStaff } = await import("../src/server/clinic/admin");
  const { saveDoctorProfile } = await import("../src/server/clinic/doctors");
  const actor = await f.platformActor();
  const clinics: { slug: string; tenantId: string; login: string; doctor: string }[] = [];
  for (let i = 0; i < 12; i++) {
    const o = await f.clinicWithOwner(actor);
    await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nEKG 100 ming\nEXO 100 ming" }, f.META);
    let doctor = "";
    for (let d = 0; d < (i === 0 ? 5 : 1); d++) {
      doctor = f.uniq("doctor");
      await addStaffMember(o.ctx, { fullName: "Synthetic Doctor", username: doctor, roleKeys: ["doctor"], password: f.PASSWORD }, f.META);
      const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === doctor)!;
      await saveDoctorProfile(o.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, f.META);
    }
    const desk = f.uniq("desk");
    await addStaffMember(o.ctx, { fullName: "Synthetic Desk", username: desk, roleKeys: ["receptionist", "cashier"], password: f.PASSWORD }, f.META);
    clinics.push({ slug: o.slug, tenantId: o.tenantId, login: desk, doctor });
  }

  const pool = new pg.Pool({ host: "localhost", port: PORT, user: "postgres", password: "bench-super", database: "itopmed", max: 5, options: "-c session_replication_role=replica -c synchronous_commit=off -c work_mem=64MB" });
  await pool.query(`CREATE UNLOGGED TABLE bench_a AS
    WITH c AS (SELECT t.id AS tid, (t.id = $1::uuid) AS big, row_number() OVER (ORDER BY t.id) AS k,
        (SELECT id FROM "Branch" b WHERE b."tenantId" = t.id LIMIT 1) AS bid,
        (SELECT "userId" FROM "Membership" m WHERE m."tenantId" = t.id LIMIT 1) AS uid,
        (SELECT array_agg(id) FROM "DoctorProfile" d WHERE d."tenantId" = t.id) AS docs,
        (SELECT array_agg(id) FROM "Service" s WHERE s."tenantId" = t.id) AS svcs FROM "Tenant" t)
    SELECT tid, bid, uid, n, v, k * 10000000 + n AS key, (k * 10000000 + n) * 10 + v AS ak, (n <= 80 AND v = 1) AS now_,
      docs[1 + (n + v) % array_length(docs, 1)] AS did, svcs[1 + (n + v) % array_length(svcs, 1)] AS sid,
      date_trunc('day', ${NOW} + interval '5 hours') - interval '5 hours' + CASE WHEN n <= 80 AND v = 1 THEN interval '9 hours' + n * interval '4 minutes'
        ELSE interval '9 hours' + ((n * 7) % 480) * interval '1 minute' - (1 + (n * 13 + v * 191) % 730) * interval '1 day' END AS st
    FROM c, LATERAL generate_series(1, CASE WHEN big THEN ${PATIENTS} ELSE 1000 END) n, generate_series(1, 4) v`.replace("$1", `'${clinics[0]!.tenantId}'`));
  await Promise.all(TABLES.map((sql) => pool.query(sql)));
  await pool.query("DROP TABLE bench_a");
  await pool.query("VACUUM ANALYZE");
  await pool.end();
  return clinics[0]!;
}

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
  const kept = process.env.BENCH_DIR;
  const dataDir = kept ?? fs.mkdtempSync(path.join(os.tmpdir(), "itopmed-bench-"));
  const info = path.join(dataDir, "bench.json");
  const db = await startEmbeddedDb({ dataDir, port: PORT, superuserPassword: "bench-super", ownerPassword: "bench-owner", appPassword: "bench-app", platformPassword: "bench-platform", portalPassword: "bench-portal", postgresFlags: ["-c", "io_method=sync", "-c", "max_wal_size=4GB"] });
  const { disconnectAll } = await import("../src/server/db");
  try {
    const run = (...args: string[]) => execFileSync(process.execPath, args, { stdio: "pipe", env: process.env });
    run("node_modules/prisma/build/index.js", "migrate", "deploy");
    let big: { slug: string; tenantId: string; login: string; doctor: string };
    if (fs.existsSync(info)) big = JSON.parse(fs.readFileSync(info, "utf8"));
    else {
      run("node_modules/tsx/dist/cli.mjs", "prisma/seed.ts");
      const t = performance.now();
      big = await fill();
      fs.writeFileSync(info, JSON.stringify(big));
      console.log(`Filled in ${((performance.now() - t) / 1000).toFixed(0)} s: ${PATIENTS} patients, ${PATIENTS * 4} visits in the big clinic.`);
    }
    await cases(big);
  } finally {
    await disconnectAll();
    await db.stop();
    if (!kept) fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

async function cases(big: { slug: string; login: string; doctor: string }) {
  const f = await import("../tests/helpers/fixtures");
  const auth = await import("../src/server/auth/clinic-auth");
  const { listDay } = await import("../src/server/appointments/appointments");
  const desk = await import("../src/server/reception/desk");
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
  await measure("cashier: debtors", () => desk.listDebtors(reception));
  await measure("cashier: money to give back", () => desk.listCreditors(reception));
  await measure("search: name", () => patients.searchPatients(reception, "karimovab ali"));
  await measure("search: phone", () => patients.searchPatients(reception, "9989007919"));
  await measure("search: name + year", () => patients.searchPatients(reception, "Karimov 1958"));
  await measure("patients: recent", () => listPatients(reception, "recent"));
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
