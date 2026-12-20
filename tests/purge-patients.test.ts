import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addInvoiceLine, createInvoice, issueInvoice, recordPayment, refundPayment } from "@/server/billing/billing";
import { openShift } from "@/server/billing/cash";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { deletePatient, purgeTestPatients } from "@/server/clinic/purge";
import { createService, listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { addDiagnosticResult } from "@/server/emr/diagnostics";
import { saveLabReferral } from "@/server/emr/lab-referral";
import { addPrescription } from "@/server/emr/prescriptions";
import { addAllergy, addDiagnosis, recordVitals, signNote, startVisit } from "@/server/emr/record";
import { diagnosticForPrint } from "@/server/emr/diagnostics";
import { createItem, issueStock, receiveStock } from "@/server/inventory/inventory";
import { createLabOrder } from "@/server/lab/lab";
import { addPatientFile } from "@/server/patients/files";
import { registerPatient } from "@/server/patients/patients";
import { deskCheckIn } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Clinic = Awaited<ReturnType<typeof clinicWithOwner>>;

async function staff(o: Clinic, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join("+")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { login, membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

/** One complete synthetic visit: queue, encounter, signed note, diagnosis, vitals, allergy, Rx, ECG, paid (and partly refunded) invoice. */
async function fullVisit(o: Clinic) {
  const [branch] = await listBranches(o.ctx);
  const reception = await staff(o, ["receptionist", "cashier"]);
  const doctor = await staff(o, ["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const service = await createService(o.ctx, { code: uniq("S").toUpperCase(), name: "Synthetic consultation", kind: "CONSULTATION", durationMinutes: 20, price: "100000", currency: "UZS" }, META);
  const p = await registerPatient(reception.ctx, { lastName: "Sintetik", firstName: "Sinov", birthDate: "1970", sex: "MALE" }, { confirmNotDuplicate: true }, META);
  if (!p.ok) throw new Error("patient");
  const appt = await registerWalkIn(reception.ctx, { patientId: p.id, doctorProfileId: profileId, branchId: branch!.id, serviceId: service }, META);
  const enc = await startVisit(doctor.ctx, appt, META);
  await saveLabReferral(doctor.ctx, enc, { items: ["cbc", "toxo.igm"], note: "" }, META);
  const note = await withAppContext({ tenantId: o.ctx.tenant.id }, (tx) => tx.clinicalNote.findFirstOrThrow({ where: { encounterId: enc }, select: { id: true } }));
  await signNote(doctor.ctx, note.id, { complaints: "Synthetic", history: "", examination: "", assessment: "Synthetic", plan: "" }, META);
  await addDiagnosis(doctor.ctx, enc, { icd10Code: "I10", description: "Synthetic", kind: "PRIMARY" }, META);
  await recordVitals(doctor.ctx, p.id, { SYSTOLIC_BP: "150", DIASTOLIC_BP: "95" }, META, { encounterId: enc });
  await addAllergy(doctor.ctx, p.id, { substance: "Synthetic", reaction: "", severity: "MILD" }, META).catch(() => undefined);
  await addPrescription(doctor.ctx, enc, { drug: "Bisoprolol 5 mg", dose: "1 tablet", frequency: "once daily" }, META);
  await addDiagnosticResult(doctor.ctx, p.id, { encounterId: enc, kind: "ECG", title: "EKG", conclusion: "Synthetic", rhythm: "sinus", heartRate: "72" }, META);
  await openShift(reception.ctx, { branchId: branch!.id, openingFloat: "0", currency: "UZS" }, META);
  const inv = await createInvoice(reception.ctx, { patientId: p.id, branchId: branch!.id, appointmentId: appt }, META);
  await addInvoiceLine(reception.ctx, inv, { serviceId: service, quantity: 1 }, META);
  await issueInvoice(reception.ctx, inv, META);
  const { paymentId } = await recordPayment(reception.ctx, inv, { amount: "100000", method: "CASH", idempotencyKey: randomUUID() }, META);
  await refundPayment(reception.ctx, paymentId, { amount: "10000", reason: "SERVICE_NOT_PROVIDED", idempotencyKey: randomUUID() }, META);
  return { reception, doctor, patientId: p.id };
}

const count = (tenantId: string) =>
  withAppContext({ tenantId }, async (tx) => ({
    patients: await tx.patient.count({ where: { tenantId } }),
    appointments: await tx.appointment.count({ where: { tenantId } }),
    encounters: await tx.encounter.count({ where: { tenantId } }),
    notes: await tx.clinicalNote.count({ where: { tenantId } }),
    prescriptions: await tx.prescription.count({ where: { tenantId } }),
    diagnostics: await tx.diagnosticResult.count({ where: { tenantId } }),
    invoices: await tx.invoice.count({ where: { tenantId } }),
    payments: await tx.payment.count({ where: { tenantId } }),
    shifts: await tx.cashShift.count({ where: { tenantId } }),
    labReferrals: await tx.labReferral.count({ where: { tenantId } }),
  }));

describe("removing test patients before real work", () => {
  it("owner only, typed confirmation; removes every patient with all their data in this clinic only; guards stay on", async () => {
    const actor = await platformActor();
    const a = await clinicWithOwner(actor);
    const b = await clinicWithOwner(actor);
    const sa = await fullVisit(a);
    await fullVisit(b);
    const before = await count(a.ctx.tenant.id);
    expect(before).toMatchObject({ patients: 1, appointments: 1, encounters: 1, notes: 1, prescriptions: 1, diagnostics: 1, invoices: 1, payments: 1, shifts: 1, labReferrals: 1 });
    const servicesBefore = (await listServices(a.ctx)).length;

    // Not the owner (even with every desk permission), or a wrong address: nothing happens.
    await expect(purgeTestPatients(sa.reception.ctx, { confirm: a.slug }, META)).rejects.toThrow();
    await expect(purgeTestPatients(sa.doctor.ctx, { confirm: a.slug }, META)).rejects.toThrow();
    await expect(purgeTestPatients(a.ctx, { confirm: "wrong" }, META)).rejects.toThrow("errors.purgeConfirm");
    // The database function itself refuses a non-owner, whatever the app sends.
    await expect(
      withAppContext({ tenantId: a.ctx.tenant.id, userId: sa.reception.ctx.principal.user.id }, (tx) => tx.$queryRaw`SELECT app_purge_patients()`),
    ).rejects.toThrow();
    expect(await count(a.ctx.tenant.id)).toEqual(before);

    const r = await purgeTestPatients(a.ctx, { confirm: ` ${a.slug.toUpperCase()} ` }, META);
    expect(r).toEqual({ patients: 1, appointments: 1, encounters: 1, invoices: 1 });
    expect(Object.values(await count(a.ctx.tenant.id)).every((n) => n === 0)).toBe(true);
    // Settings, services and staff stay; the other clinic is untouched.
    expect((await listServices(a.ctx)).length).toBe(servicesBefore);
    expect((await listStaff(a.ctx)).members.length).toBeGreaterThanOrEqual(3);
    expect(await count(b.ctx.tenant.id)).toEqual(before);
    // Audited, counts only.
    const audit = await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.auditEvent.findFirst({ where: { tenantId: a.ctx.tenant.id, action: "clinic.patients_purged" }, select: { metadata: true } }));
    expect(audit?.metadata).toEqual({ patients: 1, appointments: 1, encounters: 1, invoices: 1 });

    // Clinical guards are back on: a signed note in the other clinic still cannot be deleted, even by the table owner path.
    await expect(withAppContext({ tenantId: b.ctx.tenant.id }, (tx) => tx.clinicalNote.deleteMany({ where: { tenantId: b.ctx.tenant.id } }))).rejects.toThrow();
    const guards = await withAppContext({}, (tx) =>
      tx.$queryRaw<{ tgname: string; tgenabled: string }[]>`SELECT tgname::text AS tgname, tgenabled::text AS tgenabled FROM pg_trigger WHERE tgname IN ('clinical_note_guard','invoice_guard','invoice_line_guard','lab_order_guard','lab_result_guard','prescription_guard','dental_chart_no_change','stock_movement_no_change')`,
    );
    expect(guards).toHaveLength(8);
    expect(guards.every((g) => g.tgenabled === "O")).toBe(true);

    // The clinic works again from a clean start: queue number 1 for the next patient.
    const again = await fullVisit(a);
    const appt = await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.appointment.findFirstOrThrow({ where: { patientId: again.patientId }, select: { queueNumber: true } }));
    expect(appt.queueNumber).toBe(1);
    // Running it twice is harmless.
    await purgeTestPatients(a.ctx, { confirm: a.slug }, META);
    expect(await purgeTestPatients(a.ctx, { confirm: a.slug }, META)).toEqual({ patients: 0, appointments: 0, encounters: 0, invoices: 0 });
  });
});

async function owner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

/** Every table (the audit trail aside) whose rows still mention one of the texts. */
const mentions = (texts: string[]) =>
  owner(async (c) => {
    const { rows } = await c.query<{ t: string }>(`SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relname <> 'AuditEvent'`);
    const found: string[] = [];
    for (const { t } of rows) {
      const r = await c.query(`SELECT 1 FROM "${t}" x WHERE EXISTS (SELECT 1 FROM unnest($1::text[]) m WHERE x::text LIKE '%' || m || '%') LIMIT 1`, [texts]);
      if (r.rowCount) found.push(t);
    }
    return found.sort();
  });

describe("a doctor deletes a patient", () => {
  it("any patient of the clinic, whoever entered them, with medicine, files, lab orders and payments: no trace is left", async () => {
    const admin = await platformActor();
    const a = await clinicWithOwner(admin);
    const b = await clinicWithOwner(admin);
    const one = await fullVisit(a);
    const two = await fullVisit(a);
    const other = await fullVisit(b);
    const [branch] = await listBranches(a.ctx);
    const tenantId = a.ctx.tenant.id;
    const db = { tenantId, userId: a.ctx.principal.user.id };

    // Everything else that may hang on a patient.
    const pharmacist = (await staff(a, ["pharmacist"])).ctx;
    const item = await createItem(pharmacist, { code: "PARA", name: "Synthetic tablet", category: "MEDICINE", unit: "tablet" }, META);
    await receiveStock(pharmacist, item, { branchId: branch!.id, lotNumber: "L1", quantity: "10" }, META);
    const { mrn } = await withAppContext(db, (tx) => tx.patient.findUniqueOrThrow({ where: { id: one.patientId }, select: { mrn: true } }));
    await issueStock(pharmacist, item, { branchId: branch!.id, kind: "DISPENSE", patientMrn: mrn, quantity: "4" }, META);
    await addPatientFile(one.reception.ctx, one.patientId, { kind: "LAB", title: "Synthetic", name: "a.pdf", bytes: new TextEncoder().encode("%PDF-1.4 synthetic") }, META);
    const test = await createService(a.ctx, { code: "HB", name: "Synthetic test", kind: "LAB_TEST", durationMinutes: 10, price: "40000", currency: "UZS" }, META);
    const enc = await withAppContext(db, (tx) => tx.encounter.findFirstOrThrow({ where: { patientId: one.patientId }, select: { id: true } }));
    await createLabOrder(one.doctor.ctx, enc.id, { serviceIds: [test] }, META);
    const ecg = await withAppContext(db, (tx) => tx.diagnosticResult.findFirstOrThrow({ where: { patientId: one.patientId }, select: { id: true } }));
    await diagnosticForPrint(one.doctor.ctx, ecg.id, META);
    const ids = [one.patientId, enc.id, ecg.id];
    const before = await mentions(ids);
    for (const t of ["Patient", "Appointment", "Encounter", "Invoice", "LabOrder", "PatientFile", "PaperHandover", "Prescription", "StockMovement"]) expect(before).toContain(t);

    // Reception, pharmacy, another clinic's doctor, no confirmation: nothing happens, in the service and in PostgreSQL.
    for (const who of [one.reception.ctx, pharmacist]) {
      await expect(deletePatient(who, one.patientId, { confirm: "on" }, META)).rejects.toThrow("errors.forbidden");
      await expect(withAppContext({ tenantId, userId: who.principal.user.id }, (tx) => tx.$queryRaw`SELECT app_delete_patient(${one.patientId}::uuid)`)).rejects.toThrow();
    }
    await expect(deletePatient(other.doctor.ctx, one.patientId, { confirm: "on" }, META)).rejects.toThrow("errors.notFound");
    await expect(deletePatient(two.doctor.ctx, one.patientId, {}, META)).rejects.toThrow("validation.confirmRequired");
    expect(await mentions(ids)).toEqual(before);

    // A doctor who never saw this patient deletes them.
    expect(await deletePatient(two.doctor.ctx, one.patientId, { confirm: "on" }, META)).toMatchObject({ appointments: 1, encounters: 1 });
    expect(await mentions(ids)).toEqual([]);
    expect((await mentions([two.patientId])).length).toBeGreaterThan(5);
    expect((await mentions([other.patientId])).length).toBeGreaterThan(5);
    // The stock log keeps the quantity, without the patient; new dispensing still needs one.
    const moves = await withAppContext(db, (tx) => tx.stockMovement.findMany({ where: { kind: "DISPENSE" }, select: { quantity: true, patientId: true, batchId: true } }));
    expect(moves).toMatchObject([{ quantity: -4, patientId: null }]);
    await expect(
      withAppContext(db, (tx) => tx.stockMovement.create({ data: { id: randomUUID(), tenantId, batchId: moves[0]!.batchId, itemId: item, branchId: branch!.id, kind: "DISPENSE", quantity: -1, createdById: db.userId } })),
    ).rejects.toThrow();
    // Who, when, how much money: in the audit trail, without a name.
    const ev = await withAppContext(db, (tx) => tx.auditEvent.findFirstOrThrow({ where: { action: "patient.deleted", entityId: one.patientId }, select: { actorId: true, metadata: true } }));
    expect(ev.actorId).toBe(two.doctor.ctx.principal.user.id);
    expect(ev.metadata).toMatchObject({ encounters: 1, paidMinor: "9000000" });
  });

  it("a patient just entered at the desk, with nothing done yet, goes too", async () => {
    const a = await clinicWithOwner(await platformActor());
    const v = await fullVisit(a);
    const [branch] = await listBranches(a.ctx);
    const doctorProfileId = await withAppContext({ tenantId: a.ctx.tenant.id }, async (tx) => (await tx.doctorProfile.findFirstOrThrow({ where: { tenantId: a.ctx.tenant.id }, select: { id: true } })).id);
    const r = await deskCheckIn(v.reception.ctx, { lastName: "Yangi", firstName: "Sintetik", birthDate: "1990", sex: "FEMALE", doctorProfileId, branchId: branch!.id, serviceIds: [(await listServices(a.ctx))[0]!.id], payMode: "debt" }, META);
    if (!r.ok) throw new Error("duplicate");
    await deletePatient(v.doctor.ctx, r.patientId, { confirm: "on" }, META);
    expect(await mentions([r.patientId, r.appointmentId])).toEqual([]);
  });

  it("no table can stop it: every foreign key to the patient's data is handled by both delete functions", async () => {
    await owner(async (c) => {
      const { rows } = await c.query<{ child: string; parent: string; action: string }>(
        `SELECT k.conrelid::regclass::text AS child, k.confrelid::regclass::text AS parent, k.confdeltype AS action FROM pg_constraint k WHERE k.contype = 'f'`,
      );
      const reached = new Set(['"Patient"']);
      for (let grew = true; grew; ) {
        grew = false;
        for (const r of rows) if (reached.has(r.parent) && r.action !== "n" && !reached.has(r.child)) grew = Boolean(reached.add(r.child));
      }
      const blocking = [...new Set(rows.filter((r) => reached.has(r.parent) && (r.action === "a" || r.action === "r")).map((r) => r.child))];
      expect(blocking.length).toBeGreaterThan(20);
      for (const fn of ["app_delete_patient", "app_purge_patients"]) {
        const src = (await c.query<{ s: string }>("SELECT prosrc AS s FROM pg_proc WHERE proname = $1", [fn])).rows[0]!.s;
        expect(blocking.filter((t) => !src.includes(`DELETE FROM ${t}`) && !src.includes(`UPDATE ${t}`)), fn).toEqual([]);
      }
    });
  });
});

describe("removing one patient", () => {
  it("the owner too, confirmed; removes that patient with all their data, nothing else; guards stay on", async () => {
    const admin = await platformActor();
    const a = await clinicWithOwner(admin);
    const b = await clinicWithOwner(admin);
    const one = await fullVisit(a);
    const two = await fullVisit(a);
    const other = await fullVisit(b);
    const before = await count(a.ctx.tenant.id);

    // The front desk, no confirmation, another clinic's patient: refused, nothing removed.
    await expect(deletePatient(one.reception.ctx, one.patientId, { confirm: "on" }, META)).rejects.toThrow();
    await expect(deletePatient(a.ctx, one.patientId, {}, META)).rejects.toThrow("validation.confirmRequired");
    await expect(deletePatient(a.ctx, other.patientId, { confirm: "on" }, META)).rejects.toThrow("errors.notFound");
    expect(await count(a.ctx.tenant.id)).toEqual(before);

    const r = await deletePatient(a.ctx, one.patientId, { confirm: "on" }, META);
    expect(r).toEqual({ appointments: 1, encounters: 1, invoices: 1 });
    const after = await count(a.ctx.tenant.id);
    expect(after).toEqual({ ...before, patients: before.patients - 1, appointments: before.appointments - 1, encounters: before.encounters - 1, notes: before.notes - 1, prescriptions: before.prescriptions - 1, diagnostics: before.diagnostics - 1, invoices: before.invoices - 1, payments: before.payments - 1, labReferrals: before.labReferrals - 1 });
    // The other patient of this clinic and the other clinic are untouched.
    const still = await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.patient.count({ where: { id: two.patientId } }));
    expect(still).toBe(1);
    expect((await count(b.ctx.tenant.id)).patients).toBe(1);
    // Audited with the id only.
    const ev = await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.auditEvent.findFirst({ where: { action: "patient.deleted", entityId: one.patientId } }));
    expect(ev).not.toBeNull();
    // The guards are back on: the app still cannot delete clinical rows itself.
    await expect(withAppContext({ tenantId: a.ctx.tenant.id, userId: a.ctx.principal.user.id }, (tx) => tx.invoice.deleteMany({ where: { patientId: two.patientId } }))).rejects.toThrow();
    // Twice: the patient is gone.
    await expect(deletePatient(a.ctx, one.patientId, { confirm: "on" }, META)).rejects.toThrow("errors.notFound");
  });
});
