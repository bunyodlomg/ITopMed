import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { approveDebt, getInvoice, refundPayment, voidInvoice } from "@/server/billing/billing";
import { cancelService, returnCredit } from "@/server/billing/cancel-service";
import { myShifts, shiftTakings } from "@/server/billing/cash";
import { dayReport } from "@/server/billing/day-report";
import { replaceService, replacementOptions } from "@/server/billing/replace-service";
import { financialReport } from "@/server/billing/reports";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { createService, listServices } from "@/server/clinic/resources";
import { withAppContext, type Tx } from "@/server/db";
import { addDiagnosticResult, diagnosticForPrint } from "@/server/emr/diagnostics";
import { deskPrintables, visitSummaryForPrint } from "@/server/emr/documents";
import { addDiagnosis, finishEncounter, getEncounter, saveDraft, signNote, startVisit } from "@/server/emr/record";
import { addAnalyte, collectSpecimen, createLabOrder, enterResults, getLabOrder, labOrderForPrint, verifyResults } from "@/server/lab/lab";
import { addExtraServices, deskCheckIn, listCreditors, listDebtors, patientAccount, payPatientDebt, todayMoney } from "@/server/reception/desk";
import { todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// A paid service taken off or replaced by the doctor, the money handed back at the cash desk,
// and the printed papers that go with the money (synthetic data).

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nEKG 80 ming\nEXO 100 ming\nMassaj 50 ming" }, META);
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
  const come = async (names: string[], pay: Record<string, unknown> = { payMode: "full", method: "CASH" }) => {
    const r = await deskCheckIn(desk, { lastName: "Sintetik", firstName: uniq("B"), birthDate: "1960", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id, serviceIds: names.map(sid), ...pay }, META);
    if (!r.ok) throw new Error("duplicate");
    return { ...r, invoiceId: r.invoiceId! };
  };
  const db = <T,>(fn: (tx: Tx) => Promise<T>) => withAppContext({ tenantId: o.ctx.tenant.id, userId: o.ctx.principal.user.id }, fn);
  const money = async (p: string) => {
    const m = await todayMoney(desk, [p]);
    return { owes: m.debt.get(p) ?? 0n, credit: m.credit.get(p) ?? 0n };
  };
  const study = (patientId: string, kind: "ECG" | "ECHO", title: string) => addDiagnosticResult(doctor.ctx, patientId, { kind, title, conclusion: "Synthetic", values: {} } as never, META);
  const finish = async (encounterId: string) => {
    const note = (await getEncounter(doctor.ctx, encounterId, META)).encounter.notes[0]!;
    const text = { complaints: "Synthetic", history: "", examination: "", assessment: "Synthetic", plan: "" };
    await saveDraft(doctor.ctx, note.id, text, META);
    await signNote(doctor.ctx, note.id, text, META);
    await addDiagnosis(doctor.ctx, encounterId, { icd10Code: "I10", description: "Synthetic", kind: "PRIMARY" }, META);
    await finishEncounter(doctor.ctx, encounterId, META);
  };
  const drawer = async () => (await myShifts(desk))[0]!.live!.expected;
  return { o, branchId: branch!.id, sid, person, doctor: doctor.ctx, desk, come, db, money, study, finish, drawer, today: todayIn(o.ctx.tenant.timezone) };
}
const target = (patientId: string, serviceId: string) => ({ patientId, serviceId });

/** Moves everything of the patient one day back, so that "today" is the next day. */
async function nextDay(patientId: string) {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  // One transaction: the guards are off for nobody else.
  await c.query("BEGIN");
  const bills = `IN (SELECT id FROM "Invoice" WHERE "patientId" = $1)`;
  for (const [table, cols, where] of [
    ["InvoiceLineCancellation", ["cancelledAt"], `"invoiceId" ${bills}`],
    ["InvoiceLine", ["createdAt"], `"invoiceId" ${bills}`],
    ["Payment", ["receivedAt"], `"invoiceId" ${bills}`],
    ["Invoice", ["createdAt", "issuedAt"], `"patientId" = $1`],
    ["DiagnosticResult", ["performedAt"], `"patientId" = $1`],
    ["Encounter", ["startedAt"], `"patientId" = $1`],
    ["Appointment", ["startsAt", "endsAt"], `"patientId" = $1`],
  ] as const) {
    await c.query(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
    await c.query(`UPDATE "${table}" SET ${cols.map((x) => `"${x}" = "${x}" - interval '1 day'`).join(", ")} WHERE ${where}`, [patientId]);
    await c.query(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
  }
  await c.query("COMMIT");
  await c.end();
}

describe("a paid service taken off by the doctor", () => {
  it("waits at the cash desk as money to return; the cashier confirms and the drawer goes down", async () => {
    const s = await setup();
    const v = await s.come(["Kardiolog ko'ruvi", "EKG"]);
    expect(await s.drawer()).toBe(18_000_000n);
    expect(await cancelService(s.doctor, target(v.patientId, s.sid("EKG")), META)).toEqual({ refundedMinor: 0n, creditMinor: 8_000_000n });
    expect(await s.money(v.patientId)).toEqual({ owes: 0n, credit: 8_000_000n });
    expect(await listCreditors(s.desk)).toMatchObject([{ patient: { id: v.patientId }, creditMinor: 8_000_000n }]);
    expect((await listDebtors(s.desk)).length).toBe(0);
    expect(await s.drawer()).toBe(18_000_000n);
    expect((await patientAccount(s.desk, v.patientId))!).toMatchObject({ creditMinor: 8_000_000n, creditLines: [{ description: "EKG", cancelledBy: "Synthetic doctor" }] });

    await expect(returnCredit(s.doctor, v.patientId, META)).rejects.toThrow("errors.forbidden");
    const other = await setup();
    await expect(returnCredit(other.desk, v.patientId, META)).rejects.toThrow("errors.nothingToReturn");
    expect((await returnCredit(s.desk, v.patientId, META)).refundedMinor).toBe(8_000_000n);
    await expect(returnCredit(s.desk, v.patientId, META)).rejects.toThrow("errors.nothingToReturn");
    expect(await s.drawer()).toBe(10_000_000n);
    expect(await s.money(v.patientId)).toEqual({ owes: 0n, credit: 0n });
    expect(await getInvoice(s.desk, v.invoiceId)).toMatchObject({ status: "PAID", totalMinor: 10_000_000n, paidMinor: 10_000_000n });
  });

  it("the only service of the bill: the emptied bill is void once the money is back", async () => {
    const s = await setup();
    const v = await s.come(["EKG"], { payMode: "full", method: "CARD" });
    await cancelService(s.doctor, target(v.patientId, s.sid("EKG")), META);
    expect(await getInvoice(s.desk, v.invoiceId)).toMatchObject({ status: "PAID", totalMinor: 0n, paidMinor: 8_000_000n, lines: [] });
    await returnCredit(s.desk, v.patientId, META);
    expect(await getInvoice(s.desk, v.invoiceId)).toMatchObject({ status: "VOID", paidMinor: 0n });
  });

  it("nobody can pay more than a bill costs, whatever the program does", async () => {
    const s = await setup();
    const v = await s.come(["EKG"]);
    await expect(s.db((tx) => tx.invoice.update({ where: { id: v.invoiceId }, data: { paidMinor: 9_000_000n }, select: { id: true } }))).rejects.toThrow();
  });
});

describe("a service replaced by another one", () => {
  it("cheaper: 20 000 goes back to the patient; only the real money counts in the reports", async () => {
    const s = await setup();
    const v = await s.come(["EXO"]);
    expect(await replaceService(s.doctor, target(v.patientId, s.sid("EXO")), s.sid("EKG"), META)).toMatchObject({ owedMinor: 0n, creditMinor: 2_000_000n });
    expect(await s.money(v.patientId)).toEqual({ owes: 0n, credit: 2_000_000n });
    expect((await patientAccount(s.desk, v.patientId))!).toMatchObject({ creditLines: [{ description: "EXO", replacedBy: "EKG" }], returned: [] });
    expect(await s.db((tx) => tx.appointment.findUniqueOrThrow({ where: { id: v.appointmentId }, select: { serviceId: true } }))).toEqual({ serviceId: s.sid("EKG") });
    await returnCredit(s.desk, v.patientId, META);
    expect(await s.drawer()).toBe(8_000_000n);

    const takings = await shiftTakings(s.desk, (await myShifts(s.desk))[0]!);
    expect(takings).toMatchObject({ payments: 1, refunds: 1 });
    const day = await dayReport(s.o.ctx, s.today);
    expect(day.cash).toMatchObject({ patients: 1, payments: 1, receivedMinor: 10_000_000n, refundedMinor: 2_000_000n, received: { cash: 10_000_000n, card: 0n } });
    const fin = await financialReport(s.o.ctx, s.today, s.today);
    expect(fin.totals).toMatchObject([{ received: 10_000_000n, refunded: 2_000_000n, invoiced: 8_000_000n, outstanding: 0n }]);
    expect(fin.byMethod).toMatchObject([{ method: "CASH", net: 8_000_000n, count: 1 }]);
  });

  it("dearer: 20 000 is owed and paid like any debt", async () => {
    const s = await setup();
    const v = await s.come(["EKG"], { payMode: "full", method: "CARD" });
    expect(await replaceService(s.doctor, target(v.patientId, s.sid("EKG")), s.sid("EXO"), META)).toMatchObject({ owedMinor: 2_000_000n, creditMinor: 0n });
    expect(await listDebtors(s.desk)).toMatchObject([{ patient: { id: v.patientId }, owedMinor: 2_000_000n }]);
    expect((await getInvoice(s.desk, v.invoiceId))!.status).toBe("VOID");
    await payPatientDebt(s.desk, { patientId: v.patientId, method: "CASH" }, META);
    expect(await s.money(v.patientId)).toEqual({ owes: 0n, credit: 0n });
    const day = await dayReport(s.o.ctx, s.today);
    expect(day.cash).toMatchObject({ received: { cash: 2_000_000n, card: 8_000_000n, other: 0n }, refundedMinor: 0n });
  });

  it("an unpaid one just changes the debt; a service already on the bill or unknown is refused before anything moves", async () => {
    const s = await setup();
    const v = await s.come(["EKG", "EXO"], { payMode: "debt" });
    await expect(replaceService(s.doctor, target(v.patientId, s.sid("EKG")), s.sid("EXO"), META)).rejects.toThrow("errors.serviceAlreadyOnBill");
    await expect(replaceService(s.doctor, target(v.patientId, s.sid("EKG")), randomUUID(), META)).rejects.toThrow("errors.notFound");
    expect((await s.money(v.patientId)).owes).toBe(18_000_000n);
    await replaceService(s.doctor, target(v.patientId, s.sid("EKG")), s.sid("Massaj"), META);
    expect((await s.money(v.patientId)).owes).toBe(15_000_000n);
    const lab = (await s.person(["lab_staff"])).ctx;
    await expect(replaceService(lab, target(v.patientId, s.sid("EXO")), s.sid("EKG"), META)).rejects.toThrow("errors.forbidden");
    await expect(replacementOptions(lab)).rejects.toThrow("errors.forbidden");
    expect((await replacementOptions(s.doctor)).length).toBe(4);
  });

  it("the money of a cancelled service covers one added afterwards", async () => {
    const s = await setup();
    const v = await s.come(["Kardiolog ko'ruvi", "EXO"]);
    await cancelService(s.doctor, target(v.patientId, s.sid("EXO")), META);
    await addExtraServices(s.doctor, { patientId: v.patientId, branchId: s.branchId, appointmentId: v.appointmentId, serviceIds: [s.sid("EKG")] }, META);
    expect(await s.money(v.patientId)).toEqual({ owes: 0n, credit: 2_000_000n });
  });
});

describe("papers and money", () => {
  it("a printed study is not refunded: not by the doctor, the cashier, a payment refund or a voided bill", async () => {
    const s = await setup();
    const v = await s.come(["EKG", "EXO"]);
    await startVisit(s.doctor, v.appointmentId, META);
    const ecg = await s.study(v.patientId, "ECG", "EKG");
    await s.study(v.patientId, "ECHO", "EXO");
    await diagnosticForPrint(s.desk, ecg, META);
    const inv = (await getInvoice(s.desk, v.invoiceId))!;
    const line = (n: string) => inv.lines.find((l) => l.description === n)!.id;
    expect((await patientAccount(s.desk, v.patientId))!.paidTodayLines.map((l) => [l.description, l.printed])).toEqual([["EKG", true], ["EXO", false]]);
    await expect(cancelService(s.desk, { lineId: line("EKG") }, META)).rejects.toThrow("errors.servicePrinted");
    await expect(replaceService(s.desk, { lineId: line("EKG") }, s.sid("Massaj"), META)).rejects.toThrow("errors.servicePrinted");
    const refund = (amount: string) => refundPayment(s.desk, inv.payments[0]!.id, { amount, reason: "PATIENT_REQUEST", idempotencyKey: randomUUID() }, META);
    await expect(refund("180000")).rejects.toThrow("errors.servicePrinted");
    // The one not printed still can go.
    expect((await cancelService(s.desk, { lineId: line("EXO") }, META)).refundedMinor).toBe(10_000_000n);
    await expect(refund("1000")).rejects.toThrow("errors.servicePrinted");

    const owing = await s.come(["EKG"], { payMode: "debt" });
    await startVisit(s.doctor, owing.appointmentId, META);
    const e2 = await s.study(owing.patientId, "ECG", "EKG");
    await approveDebt(s.desk, owing.invoiceId, META);
    await diagnosticForPrint(s.desk, e2, META);
    await expect(voidInvoice(s.desk, owing.invoiceId, "CREATED_IN_ERROR", META)).rejects.toThrow("errors.servicePrinted");
  });

  it("a refunded study does not print for anyone, and prints once it is paid again - the next day too", async () => {
    const s = await setup();
    for (const wait of [false, true]) {
      const v = await s.come(["Kardiolog ko'ruvi", "EKG"]);
      await startVisit(s.doctor, v.appointmentId, META);
      const ecg = await s.study(v.patientId, "ECG", "EKG");
      const line = (await getInvoice(s.desk, v.invoiceId))!.lines.find((l) => l.description === "EKG")!;
      await cancelService(s.desk, { lineId: line.id }, META);
      if (wait) await nextDay(v.patientId);
      for (const who of [s.desk, s.doctor]) await expect(diagnosticForPrint(who, ecg, META)).rejects.toThrow("errors.deskPrint.refunded");
      expect((await deskPrintables(s.desk, v.appointmentId)).diagnostics).toMatchObject([{ withheld: "refunded" }]);
      const [again] = (await patientAccount(s.desk, v.patientId))!.returned;
      expect(again).toMatchObject({ description: "EKG", serviceId: s.sid("EKG") });
      await addExtraServices(s.desk, { patientId: v.patientId, branchId: s.branchId, serviceIds: [again!.serviceId], payMode: "debt" }, META);
      await expect(diagnosticForPrint(s.desk, ecg, META)).rejects.toThrow("errors.deskPrint.unpaid");
      expect((await patientAccount(s.desk, v.patientId))!.returned).toEqual([]);
      await payPatientDebt(s.desk, { patientId: v.patientId, method: "CASH" }, META);
      expect((await diagnosticForPrint(s.desk, ecg, META)).result.title).toBe("EKG");
      // Printed now: this time the money stays.
      const paid = (await patientAccount(s.desk, v.patientId))!.paidTodayLines.find((l) => l.description === "EKG")!;
      expect(paid.printed).toBe(true);
      await expect(cancelService(s.desk, { lineId: paid.id }, META)).rejects.toThrow("errors.servicePrinted");
    }
  });

  it("the visit's paper: without the refunded study, closed when the consultation itself is refunded", async () => {
    const s = await setup();
    const v = await s.come(["Kardiolog ko'ruvi", "EKG", "EXO"]);
    const enc = await startVisit(s.doctor, v.appointmentId, META);
    await s.study(v.patientId, "ECG", "EKG");
    await s.study(v.patientId, "ECHO", "EXO");
    await s.finish(enc);
    const line = async (n: string) => ({ lineId: (await getInvoice(s.desk, v.invoiceId))!.lines.find((l) => l.description === n)!.id });
    await cancelService(s.desk, await line("EKG"), META);
    expect((await visitSummaryForPrint(s.desk, enc, META)).studies.map((x) => x.title)).toEqual(["EXO"]);
    // The summary carried both the consultation and the echo.
    for (const n of ["EXO", "Kardiolog ko'ruvi"]) await expect(cancelService(s.desk, await line(n), META)).rejects.toThrow("errors.servicePrinted");

    const w = await s.come(["Kardiolog ko'ruvi", "EKG"]);
    const enc2 = await startVisit(s.doctor, w.appointmentId, META);
    await s.finish(enc2);
    await cancelService(s.desk, { lineId: (await getInvoice(s.desk, w.invoiceId))!.lines.find((l) => l.description !== "EKG")!.id }, META);
    expect((await deskPrintables(s.desk, w.appointmentId)).gate).toBe("refunded");
    await expect(visitSummaryForPrint(s.desk, enc2, META)).rejects.toThrow("errors.deskPrint.refunded");
  });

  it("a lab report keeps only the tests that are paid", async () => {
    const s = await setup();
    const lab = (await s.person(["lab_staff"])).ctx;
    const ids: string[] = [];
    const values: Record<string, string> = {};
    const analytes = new Map<string, string>();
    for (const code of [uniq("T"), uniq("T")]) {
      const id = await createService(s.o.ctx, { code, name: `Tahlil ${code}`, kind: "LAB_TEST", durationMinutes: 10, price: "30000", currency: "UZS" }, META);
      analytes.set(id, await addAnalyte(lab, id, { name: "Synthetic", unit: "g/L", refLow: "1", refHigh: "2" }, META));
      ids.push(id);
    }
    const v = await s.come(["Kardiolog ko'ruvi"]);
    const enc = await startVisit(s.doctor, v.appointmentId, META);
    const { id } = await createLabOrder(s.doctor, enc, { serviceIds: ids }, META);
    // Ordered = on the bill.
    await payPatientDebt(s.desk, { patientId: v.patientId, method: "CASH" }, META);
    await collectSpecimen(lab, id, META);
    for (const i of (await getLabOrder(lab, id, META)).items) values[`${i.id}:${analytes.get(i.serviceId)}`] = "1.5";
    await enterResults(lab, id, values, META);
    await verifyResults((await s.person(["lab_staff"])).ctx, id, META);
    const off = await s.db((tx) => tx.invoiceLine.findMany({ where: { serviceId: ids[0]!, invoice: { patientId: v.patientId } }, select: { id: true } }));
    for (const l of off) await cancelService(s.desk, { lineId: l.id }, META);
    expect((await labOrderForPrint(s.desk, id, META)).order.items.map((i) => i.serviceId)).toEqual([ids[1]]);
    const kept = await s.db((tx) => tx.invoiceLine.findFirstOrThrow({ where: { serviceId: ids[1]!, invoice: { patientId: v.patientId } }, select: { id: true } }));
    await expect(cancelService(s.desk, { lineId: kept.id }, META)).rejects.toThrow("errors.servicePrinted");
  });
});

describe("the daily report", () => {
  it("compares the reception, the doctors and the cash desk and names what does not match", async () => {
    const s = await setup();
    // Paid and done.
    const a = await s.come(["Kardiolog ko'ruvi"], { payMode: "full", method: "CARD" });
    await s.finish(await startVisit(s.doctor, a.appointmentId, META));
    // Paid, not done.
    const b = await s.come(["EKG"]);
    // Done and left owing; the echo was done but nobody billed it.
    const c = await s.come(["EKG"], { payMode: "debt" });
    await startVisit(s.doctor, c.appointmentId, META);
    await s.study(c.patientId, "ECG", "EKG");
    await s.study(c.patientId, "ECHO", "EXO");

    const r = await dayReport(s.o.ctx, s.today);
    expect(r.cash).toMatchObject({ patients: 2, receivedMinor: 18_000_000n, received: { cash: 8_000_000n, card: 10_000_000n, other: 0n }, refundedMinor: 0n });
    expect(r.desk).toEqual({ patients: 3, returning: 0, paying: 2, owing: 1, free: 0, billedMinor: 26_000_000n, paidMinor: 18_000_000n });
    expect(r.compare).toMatchObject({
      desk: { patients: 3, services: 3, minor: 26_000_000n },
      doctor: { patients: 2, services: 2, minor: 18_000_000n },
      cash: { patients: 2, services: 2, minor: 18_000_000n },
      debtMinor: 8_000_000n,
      notDoneMinor: 8_000_000n,
    });
    const kinds = new Map(r.compare!.issues.map((x) => [x.patientId, x.kinds.map((k) => k.kind)]));
    expect(kinds.get(a.patientId)).toBeUndefined();
    expect(kinds.get(b.patientId)).toEqual(["paidNotDone"]);
    expect(kinds.get(c.patientId)).toEqual(["doneNotBilled", "unpaid"]);
  });

  it("shows each person their own part only, and other clinics nothing", async () => {
    const s = await setup();
    await s.come(["EKG"]);
    const cashier = (await s.person(["cashier"])).ctx;
    const reception = (await s.person(["receptionist"])).ctx;
    expect(await dayReport(cashier, s.today)).toMatchObject({ cash: { patients: 1 }, compare: null });
    expect(await dayReport(reception, s.today)).toMatchObject({ cash: null, desk: { patients: 1, billedMinor: 8_000_000n, paidMinor: 8_000_000n }, compare: null });
    for (const who of [s.doctor, (await s.person(["lab_staff"])).ctx]) await expect(dayReport(who, s.today)).rejects.toThrow("errors.forbidden");
    const other = await setup();
    expect(await dayReport(other.o.ctx, s.today)).toMatchObject({ cash: { patients: 0 }, desk: { patients: 0 }, compare: { issues: [] } });
  });
});
