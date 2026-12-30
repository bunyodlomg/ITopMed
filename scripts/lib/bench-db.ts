/**
 * The synthetic database behind `npm run bench` and `npm run speed`: its own throw-away PostgreSQL
 * (never the development or a clinic's database) with one large clinic and eleven small ones.
 * Importing this file points the environment at it, so import it before anything from src/server.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { startEmbeddedDb } from "./embedded-db";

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
  // The first doctor's Word archive: 15,000 papers of ordinary length in the big clinic.
  `INSERT INTO "ImportedPaper"(id,"tenantId","patientId","paperDate",title,"sourceName",sha256,text,"createdById","createdAt")
   SELECT ${U("w", "ak")}, tid, ${U("p", "key")}, st - interval '700 days', 'Sintetik qog‘oz', 'sintetik.docx', md5('w' || ak) || md5('x' || ak), (SELECT string_agg(md5((ak * 40 + g)::text), ' ') FROM generate_series(1, 60) g),
     (SELECT m."userId" FROM "DoctorProfile" d JOIN "Membership" m ON m.id = d."membershipId" WHERE d.id = did), ${NOW} FROM bench_a WHERE v = 2 OR n % 4 = 0`,
];

async function fill() {
  const f = await import("../../tests/helpers/fixtures");
  const { importPriceList } = await import("../../src/server/clinic/price-list");
  const { addStaffMember, listStaff } = await import("../../src/server/clinic/admin");
  const { saveDoctorProfile } = await import("../../src/server/clinic/doctors");
  const actor = await f.platformActor();
  const clinics: { slug: string; tenantId: string; login: string; doctor: string; owner: string }[] = [];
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
    clinics.push({ slug: o.slug, tenantId: o.tenantId, login: desk, doctor, owner: o.ownerLogin });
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

export interface BenchClinic {
  slug: string;
  tenantId: string;
  /** Desk + cashier account. */
  login: string;
  doctor: string;
  owner: string;
}

/** Boots the database (filled once; BENCH_DIR keeps it for the next run). */
export async function openBenchDb(): Promise<{ big: BenchClinic; close: () => Promise<void> }> {
  const kept = process.env.BENCH_DIR;
  const dataDir = kept ?? fs.mkdtempSync(path.join(os.tmpdir(), "itopmed-bench-"));
  const info = path.join(dataDir, "bench.json");
  const db = await startEmbeddedDb({ dataDir, port: PORT, superuserPassword: "bench-super", ownerPassword: "bench-owner", appPassword: "bench-app", platformPassword: "bench-platform", portalPassword: "bench-portal", postgresFlags: ["-c", "io_method=sync", "-c", "max_wal_size=4GB"] });
  const { disconnectAll } = await import("../../src/server/db");
  const close = async () => {
    await disconnectAll();
    await db.stop();
    if (!kept) fs.rmSync(dataDir, { recursive: true, force: true });
  };
  try {
    const run = (...args: string[]) => execFileSync(process.execPath, args, { stdio: "pipe", env: process.env });
    run("node_modules/prisma/build/index.js", "migrate", "deploy");
    if (fs.existsSync(info)) return { big: JSON.parse(fs.readFileSync(info, "utf8")) as BenchClinic, close };
    run("node_modules/tsx/dist/cli.mjs", "prisma/seed.ts");
    const t = performance.now();
    const big = await fill();
    fs.writeFileSync(info, JSON.stringify(big));
    console.log(`Filled in ${((performance.now() - t) / 1000).toFixed(0)} s: ${PATIENTS} patients, ${PATIENTS * 4} visits in the big clinic.`);
    return { big, close };
  } catch (e) {
    await close();
    throw e;
  }
}
