import pg from "pg";
import { describe, expect, it } from "vitest";
import { cancelService } from "@/server/billing/cancel-service";
import { getInvoice } from "@/server/billing/billing";
import { closeShift, myShifts } from "@/server/billing/cash";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { createService, listServices } from "@/server/clinic/resources";
import { withAppContext, type Tx } from "@/server/db";
import { addDiagnosticResult } from "@/server/emr/diagnostics";
import { startVisit } from "@/server/emr/record";
import { doctorQueueTasks } from "@/server/emr/visit-tasks";
import { addAnalyte, createLabOrder } from "@/server/lab/lab";
import { deskCheckIn, listDebtors, patientAccount, payPatientDebt, todayMoney } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// The × beside a service: off the bill and today's work everywhere (synthetic data).

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nEKG 30 ming\nEXO 120 ming" }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
  };
  const doctor = await person(["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const desk = (await person(["receptionist", "cashier"])).ctx;
  const all = [sid("Kardiolog ko'ruvi"), sid("EKG"), sid("EXO")];
  const come = async (pay: Record<string, unknown>, serviceIds = all) => {
    const r = await deskCheckIn(desk, { lastName: "Sintetik", firstName: uniq("B"), birthDate: "1960", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id, serviceIds, ...pay }, META);
    if (!r.ok) throw new Error("duplicate");
    return { ...r, invoiceId: r.invoiceId! };
  };
  const db = <T,>(fn: (tx: Tx) => Promise<T>) => withAppContext({ tenantId: o.ctx.tenant.id, userId: o.ctx.principal.user.id }, fn);
  const tasks = async (v: { appointmentId: string; patientId: string }) => {
    const a = await db((tx) => tx.appointment.findUniqueOrThrow({ where: { id: v.appointmentId }, select: { serviceId: true, status: true } }));
    return (await doctorQueueTasks(doctor.ctx, [{ ...v, sex: "MALE", ...a }])).get(v.appointmentId)!.map((x) => x.name).filter(Boolean);
  };
  const owed = async (p: string) => (await todayMoney(desk, [p])).debt.get(p) ?? 0n;
  return { o, sid, person, doctor: doctor.ctx, desk, come, db, tasks, owed };
}

describe("a service taken off", () => {
  it("by the doctor before the visit: gone from the queue, the bill and the debt; the rest unchanged", async () => {
    const s = await setup();
    const v = await s.come({ payMode: "debt" });
    expect(await s.owed(v.patientId)).toBe(25_000_000n);
    const number = (await getInvoice(s.desk, v.invoiceId))!.number;

    await cancelService(s.doctor, { patientId: v.patientId, serviceId: s.sid("EKG") }, META);
    expect(await s.owed(v.patientId)).toBe(22_000_000n);
    expect(await s.tasks(v)).not.toContain("EKG");
    expect((await patientAccount(s.desk, v.patientId))!.open.flatMap((i) => i.lines).map((l) => l.description)).toEqual(["Kardiolog ko'ruvi", "EXO"]);
    const inv = (await getInvoice(s.desk, v.invoiceId))!;
    expect(inv).toMatchObject({ number, status: "ISSUED", totalMinor: 22_000_000n });
    expect(inv.cancellations).toMatchObject([{ description: "EKG", totalMinor: 3_000_000n, refundedMinor: 0n, cancelledBy: "Synthetic doctor" }]);
    // A second click finds nothing to take off.
    await expect(cancelService(s.doctor, { patientId: v.patientId, serviceId: s.sid("EKG") }, META)).rejects.toThrow("errors.notFound");

    // The visit's own service too, then the last one: nothing owed, not a debtor, the bill is void.
    await cancelService(s.doctor, { patientId: v.patientId, serviceId: s.sid("Kardiolog ko'ruvi") }, META);
    expect(await s.tasks(v)).not.toContain("Kardiolog ko'ruvi");
    await cancelService(s.desk, { lineId: (await getInvoice(s.desk, v.invoiceId))!.lines[0]!.id }, META);
    expect(await s.tasks(v)).toEqual([]);
    expect(await s.owed(v.patientId)).toBe(0n);
    expect((await listDebtors(s.desk)).some((d) => d.patient.id === v.patientId)).toBe(false);
    expect((await getInvoice(s.desk, v.invoiceId))!.status).toBe("VOID");
    expect(await s.db((tx) => tx.auditEvent.count({ where: { tenantId: s.o.ctx.tenant.id, action: "invoice.service_cancelled" } }))).toBe(3);
  });

  it("from a partly paid bill: the payment stays, only the debt gets smaller", async () => {
    const s = await setup();
    const v = await s.come({ payMode: "partial", amount: "130000", method: "CASH" });
    await cancelService(s.doctor, { patientId: v.patientId, serviceId: s.sid("EKG") }, META);
    expect((await getInvoice(s.desk, v.invoiceId))!).toMatchObject({ status: "PARTIALLY_PAID", totalMinor: 22_000_000n, paidMinor: 13_000_000n });
    expect(await s.owed(v.patientId)).toBe(9_000_000n);
    // 130 000 paid, 100 000 left to pay for: the doctor cannot hand money back, nothing changes.
    await expect(cancelService(s.doctor, { patientId: v.patientId, serviceId: s.sid("EXO") }, META)).rejects.toThrow("errors.planServicePaid");
    expect(await s.owed(v.patientId)).toBe(9_000_000n);
    // The cashier can: 30 000 back from the drawer and the bill is settled.
    const line = (await getInvoice(s.desk, v.invoiceId))!.lines.find((l) => l.description === "EXO")!;
    expect((await cancelService(s.desk, { lineId: line.id }, META)).refundedMinor).toBe(3_000_000n);
    expect((await getInvoice(s.desk, v.invoiceId))!).toMatchObject({ status: "PAID", totalMinor: 10_000_000n, paidMinor: 10_000_000n });
    expect((await myShifts(s.desk))[0]!.live!.expected).toBe(10_000_000n);
  });

  it("from a fully paid bill: the cashier gives the money back, with an open shift only", async () => {
    const s = await setup();
    const v = await s.come({ payMode: "full", method: "CASH" }, [s.sid("EKG")]);
    const line = (await getInvoice(s.desk, v.invoiceId))!.lines[0]!;
    const shift = (await myShifts(s.desk))[0]!;
    await closeShift(s.desk, shift.id, "30000", META);
    await expect(cancelService(s.desk, { lineId: line.id }, META)).rejects.toThrow("errors.openShiftFirst");
    expect((await getInvoice(s.desk, v.invoiceId))!.status).toBe("PAID");
    const card = await s.come({ payMode: "full", method: "CARD" }, [s.sid("EKG")]);
    await cancelService(s.desk, { lineId: (await getInvoice(s.desk, card.invoiceId))!.lines[0]!.id }, META);
    const inv = (await getInvoice(s.desk, card.invoiceId))!;
    expect(inv).toMatchObject({ status: "VOID", paidMinor: 0n });
    expect(inv.payments[0]!.refunds).toMatchObject([{ amountMinor: 3_000_000n, reason: "SERVICE_NOT_PROVIDED" }]);
    expect((await patientAccount(s.desk, card.patientId))!).toMatchObject({ owedMinor: 0n, paidToday: [], paidTodayLines: [] });
  });

  it("is refused to people who may not, for a done study, and across clinics", async () => {
    const s = await setup();
    const v = await s.come({ payMode: "debt" });
    const target = { patientId: v.patientId, serviceId: s.sid("EKG") };
    for (const role of ["receptionist", "lab_staff", "accountant"]) await expect(cancelService((await s.person([role])).ctx, target, META)).rejects.toThrow("errors.forbidden");
    // Another doctor of the clinic, not this patient's.
    await expect(cancelService((await s.person(["doctor"])).ctx, target, META)).rejects.toThrow("errors.notYourPatient");
    const other = await setup();
    const line = (await getInvoice(s.desk, v.invoiceId))!.lines[0]!.id;
    await expect(cancelService(other.desk, { lineId: line }, META)).rejects.toThrow("errors.notFound");
    await expect(cancelService(s.desk, { lineId: "x" }, META)).rejects.toThrow("errors.notFound");

    // The ECG is done and saved: only the cashier may take it off.
    await startVisit(s.doctor, v.appointmentId, META);
    await addDiagnosticResult(s.doctor, v.patientId, { kind: "ECG", title: "EKG", conclusion: "Synthetic", values: {} } as never, META);
    await expect(cancelService(s.doctor, target, META)).rejects.toThrow("errors.serviceAlreadyDone");
    expect(await s.owed(v.patientId)).toBe(25_000_000n);
    await cancelService(s.desk, target, META);
    expect(await s.owed(v.patientId)).toBe(22_000_000n);
  });

  it("takes an uncollected lab test out of its order", async () => {
    const s = await setup();
    const lab = (await s.person(["lab_staff"])).ctx;
    const [a, b] = [uniq("T"), uniq("T")];
    const ids: string[] = [];
    for (const code of [a, b]) {
      const id = await createService(s.o.ctx, { code, name: `Tahlil ${code}`, kind: "LAB_TEST", durationMinutes: 10, price: "30000", currency: "UZS" }, META);
      await addAnalyte(lab, id, { name: "Synthetic", unit: "g/L", refLow: "1", refHigh: "2" }, META);
      ids.push(id);
    }
    const v = await s.come({ payMode: "debt" });
    const enc = await startVisit(s.doctor, v.appointmentId, META);
    const order = await createLabOrder(s.doctor, enc, { serviceIds: ids }, META);
    const state = () => s.db((tx) => tx.labOrder.findUniqueOrThrow({ where: { id: order.id }, select: { status: true, items: { select: { serviceId: true } } } }));
    await cancelService(s.doctor, { patientId: v.patientId, serviceId: ids[0]! }, META);
    expect(await state()).toEqual({ status: "ORDERED", items: [{ serviceId: ids[1] }] });
    await cancelService(s.doctor, { patientId: v.patientId, serviceId: ids[1]! }, META);
    expect((await state()).status).toBe("CANCELLED");
    expect(await s.owed(v.patientId)).toBe(25_000_000n);
  });

  it("the database keeps issued bills frozen without a recorded cancellation", async () => {
    const s = await setup();
    const v = await s.come({ payMode: "debt" });
    const line = (await getInvoice(s.desk, v.invoiceId))!.lines[0]!.id;
    await expect(s.db((tx) => tx.invoiceLine.delete({ where: { id: line } }))).rejects.toThrow();
    await expect(s.db((tx) => tx.invoice.update({ where: { id: v.invoiceId }, data: { subtotalMinor: 1n, totalMinor: 1n } }))).rejects.toThrow();
    await cancelService(s.desk, { lineId: line }, META);
    await expect(s.db((tx) => tx.$executeRaw`DELETE FROM "InvoiceLineCancellation" WHERE "invoiceId" = ${v.invoiceId}::uuid`)).rejects.toThrow();
    const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await c.connect();
    await expect(c.query(`UPDATE "Invoice" SET "totalMinor" = 1, "subtotalMinor" = 1 WHERE id = $1`, [v.invoiceId])).rejects.toThrow(/final/);
    await c.end();
  });
});
