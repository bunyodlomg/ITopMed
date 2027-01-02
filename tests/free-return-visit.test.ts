import pg from "pg";
import { describe, expect, it } from "vitest";
import { getInvoice, issueInvoice } from "@/server/billing/billing";
import { addBillLine, openBill, removeBillLine } from "@/server/billing/cashier-bill";
import { cancelService } from "@/server/billing/cancel-service";
import { followUpStatus, freeVisitsOf } from "@/server/billing/rules";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { saveFreeFollowUpDays, savePackage, saveReturnDays } from "@/server/clinic/pricing";
import { listPatients } from "@/server/patients/overview";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { listRoles, updateRole } from "@/server/clinic/roles";
import { withAppContext } from "@/server/db";
import { addExtraServices, deskCheckIn, todayMoney } from "@/server/reception/desk";
import { addDays, localToInstant, todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// The clinic's rule: the patient pays for a consultation, every return within 10 days is free;
// back after that (tests and treatment finished) they pay once more and the next 10 days are free.

const CARDIO = "Kardiolog ko'ruvi";
const NEURO = "Nevrolog ko'ruvi";
const PRICE = 10_000_000n;

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const tz = o.ctx.tenant.timezone;
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: `${CARDIO} 100 ming\n${NEURO} 100 ming\nEKG 30 ming` }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
  };
  const desk = (await person(["receptionist", "cashier"])).ctx;
  // Beside a separate cashier the owner lets the registrar put services on the bill (unpaid).
  const role = (await listRoles(o.ctx)).find((r) => r.key === "receptionist")!;
  await updateRole(o.ctx, role.id, { permissions: [...role.permissions.map((p) => p.permission), "billing.charge"] }, META);
  const registrar = (await person(["receptionist"])).ctx;
  const lab = (await person(["pharmacist"])).ctx;
  const doctor = await person(["doctor"]);
  const doctorProfileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);

  let patientId = "";
  /** The patient comes today; returns the bill with its lines. */
  const come = async (names: string[], ctx = desk) => {
    const who = patientId ? { patientId } : { lastName: "Sintetik", firstName: uniq("Qayta"), birthDate: "1960", sex: "MALE" };
    const r = await deskCheckIn(ctx, { ...who, doctorProfileId, branchId: branch!.id, serviceIds: names.map(sid), payMode: ctx === desk ? "full" : "debt", method: "CARD" }, META);
    if (!r.ok) throw new Error("duplicate");
    patientId = r.patientId;
    const inv = await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) => tx.invoice.findUniqueOrThrow({ where: { id: r.invoiceId! }, include: { lines: true } }));
    return { ...inv, line: (n: string) => inv.lines.find((l) => l.serviceId === sid(n))! };
  };
  /** Moves a bill to the given minute of the clinic's day, `daysAgo` days back. */
  const billedAt = async (invoiceId: string, daysAgo: number, minute: number) => {
    const at = localToInstant(addDays(todayIn(tz), -daysAgo), minute, tz).toISOString().slice(0, -1);
    const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await c.connect();
    await c.query("BEGIN");
    for (const [table, cols, key] of [["InvoiceLine", ["createdAt"], "invoiceId"], ["Invoice", ["createdAt", "issuedAt"], "id"]] as const) {
      await c.query(`ALTER TABLE "${table}" DISABLE TRIGGER USER`);
      await c.query(`UPDATE "${table}" SET ${cols.map((x) => `"${x}" = $2::timestamp`).join(", ")} WHERE "${key}" = $1`, [invoiceId, at]);
      await c.query(`ALTER TABLE "${table}" ENABLE TRIGGER USER`);
    }
    await c.query("COMMIT");
    await c.end();
  };
  /** The last free day the desk shows; null = nothing free. */
  const shown = async () => {
    const f = (await followUpStatus(desk, patientId)).free.find((x) => x.serviceId === sid(CARDIO));
    return f ? f.lastDay : null;
  };
  const inDays = (n: number) => addDays(todayIn(tz), n);
  return { come, billedAt, shown, inDays, sid, desk, owner: o.ctx, registrar, outsider: lab, doctor: doctor.ctx, branchId: branch!.id, patient: () => patientId };
}

describe("free return visit within 10 days", () => {
  it("pays, returns free, finishes the treatment, pays once more, returns free again", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    expect(first).toMatchObject({ totalMinor: PRICE, paidMinor: PRICE, status: "PAID" });
    expect(await s.shown()).toBe(s.inDays(10));

    // Day 5 and day 10: free both times, the bill is closed with nothing to pay.
    await s.billedAt(first.id, 5, 9 * 60);
    const day5 = await s.come([CARDIO]);
    expect(day5).toMatchObject({ totalMinor: 0n, paidMinor: 0n, status: "PAID" });
    expect(day5.line(CARDIO).discountKind).toBe("FOLLOW_UP");
    await s.billedAt(first.id, 10, 9 * 60);
    await s.billedAt(day5.id, 5, 9 * 60);
    const day10 = await s.come([CARDIO]);
    expect(day10.totalMinor).toBe(0n);

    // Day 20: the free visits in between (10 days ago) did not prolong the period - one payment.
    await s.billedAt(first.id, 20, 9 * 60);
    await s.billedAt(day5.id, 15, 9 * 60);
    await s.billedAt(day10.id, 10, 9 * 60);
    expect(await s.shown()).toBeNull();
    const second = await s.come([CARDIO]);
    expect(second).toMatchObject({ totalMinor: PRICE, paidMinor: PRICE, status: "PAID" });
    expect(await s.shown()).toBe(s.inDays(10));

    // ... and ten new free days from it.
    await s.billedAt(second.id, 7, 9 * 60);
    expect((await s.come([CARDIO])).totalMinor).toBe(0n);
  });

  it("the whole tenth day is free whatever the hour; the eleventh is paid", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    // Paid in the first minute of the day: later than "10 x 24 hours" now, still the tenth day.
    await s.billedAt(first.id, 10, 0);
    expect(await s.shown()).toBe(s.inDays(0));
    const last = await s.come([CARDIO]);
    expect(last.totalMinor).toBe(0n);
    // Paid in the last minute of the day before: the period ended yesterday.
    await s.billedAt(first.id, 11, 24 * 60 - 1);
    expect(await s.shown()).toBeNull();
    expect((await s.come([CARDIO])).totalMinor).toBe(PRICE);
  });

  it("only the consultation is free: tests are paid, and so is another doctor's consultation", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 3, 9 * 60);
    const again = await s.come([CARDIO, "EKG"]);
    expect([again.line(CARDIO).totalMinor, again.line("EKG").totalMinor, again.paidMinor]).toEqual([0n, 3_000_000n, 3_000_000n]);
    expect((await s.come([NEURO])).totalMinor).toBe(PRICE);
  });

  it("the registrar beside a separate cashier gets the same rule", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 4, 9 * 60);
    expect(await s.come([CARDIO], s.registrar)).toMatchObject({ totalMinor: 0n, status: "PAID" });
    await s.billedAt(first.id, 11, 9 * 60);
    expect(await s.come([CARDIO], s.registrar)).toMatchObject({ totalMinor: PRICE, status: "ISSUED" });
  });

  it("the cashier's own bill follows the rule too, and shows the right sum before it is issued", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 6, 9 * 60);
    const id = await openBill(s.desk, { patientId: s.patient(), branchId: s.branchId, appointmentId: "" }, META);
    await addBillLine(s.desk, id, { serviceId: s.sid(CARDIO), quantity: "1" }, META);
    await addBillLine(s.desk, id, { serviceId: s.sid("EKG"), quantity: "1" }, META);
    const draft = (await getInvoice(s.desk, id))!;
    expect([draft.status, draft.totalMinor, draft.discountMinor]).toEqual(["DRAFT", 3_000_000n, PRICE]);
    await removeBillLine(s.desk, id, draft.lines.find((l) => l.serviceId === s.sid("EKG"))!.id, META);
    await issueInvoice(s.desk, id, META);
    expect(await getInvoice(s.desk, id)).toMatchObject({ status: "PAID", totalMinor: 0n });
  });

  it("a package broken up on the cashier's draft gives the full price back", async () => {
    const s = await setup();
    await savePackage(s.owner, { name: "Synthetic pair", discountPercent: 10, serviceIds: [s.sid(NEURO), s.sid("EKG")] }, META);
    await s.come([CARDIO]);
    const id = await openBill(s.desk, { patientId: s.patient(), branchId: s.branchId, appointmentId: "" }, META);
    await addBillLine(s.desk, id, { serviceId: s.sid(NEURO), quantity: "1" }, META);
    await addBillLine(s.desk, id, { serviceId: s.sid("EKG"), quantity: "1" }, META);
    const draft = (await getInvoice(s.desk, id))!;
    expect(draft.totalMinor).toBe(11_700_000n);
    await removeBillLine(s.desk, id, draft.lines.find((l) => l.serviceId === s.sid("EKG"))!.id, META);
    expect(await getInvoice(s.desk, id)).toMatchObject({ totalMinor: PRICE, discountMinor: 0n });
  });

  it("the doctor sees and adds the repeat consultation as free; the screens name only what is free", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 2, 9 * 60);
    expect((await followUpStatus(s.doctor, s.patient())).free.map((f) => f.name)).toEqual([CARDIO]);
    expect((await followUpStatus(s.registrar, s.patient())).free.map((f) => f.serviceId)).toEqual([s.sid(CARDIO)]);
    const id = await addExtraServices(s.doctor, { patientId: s.patient(), branchId: s.branchId, serviceIds: [s.sid(CARDIO)], payMode: "debt" }, META);
    expect(await getInvoice(s.desk, id)).toMatchObject({ status: "PAID", totalMinor: 0n });
  });

  it("says where the patient stands: never paid, free with days left, last day, over", async () => {
    const s = await setup();
    const ekg = await s.come(["EKG"]);
    expect(ekg.totalMinor).toBe(3_000_000n);
    expect(await followUpStatus(s.desk, s.patient())).toEqual({ days: 10, free: [], ended: null });
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 3, 9 * 60);
    const on = { serviceId: s.sid(CARDIO), name: CARDIO, consultation: true, paidOn: s.inDays(-3), lastDay: s.inDays(7), daysLeft: 7 };
    expect(await followUpStatus(s.desk, s.patient())).toEqual({ days: 10, free: [on], ended: null });
    await s.billedAt(first.id, 10, 9 * 60);
    expect((await followUpStatus(s.desk, s.patient())).free[0]).toMatchObject({ lastDay: s.inDays(0), daysLeft: 0 });
    await s.billedAt(first.id, 15, 9 * 60);
    expect(await followUpStatus(s.desk, s.patient())).toMatchObject({ free: [], ended: { paidOn: s.inDays(-15), lastDay: s.inDays(-5), daysLeft: -5 } });
    await saveFreeFollowUpDays(s.owner, { freeFollowUpDays: 0 }, META);
    expect(await followUpStatus(s.desk, s.patient())).toEqual({ days: 0, free: [], ended: null });
  });

  it("a desk without any access to bills sees the free days; other staff do not", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    await s.billedAt(first.id, 4, 9 * 60);
    const role = (await listRoles(s.owner)).find((r) => r.key === "receptionist")!;
    await updateRole(s.owner, role.id, { permissions: role.permissions.map((p) => p.permission).filter((p) => p !== "billing.charge") }, META);
    const bare = { ...s.registrar, permissions: new Set([...s.registrar.permissions].filter((p) => !p.startsWith("billing."))) };
    expect((await followUpStatus(bare, s.patient())).free[0]?.daysLeft).toBe(6);
    expect((await freeVisitsOf(bare, [s.patient()])).get(s.patient())?.[0]?.daysLeft).toBe(6);
    await expect(followUpStatus(s.outsider, s.patient())).rejects.toThrow("errors.forbidden");
    expect((await freeVisitsOf(s.outsider, [s.patient()])).size).toBe(0);
  });

  it("the queue and the patient list tell a free return from a paid visit", async () => {
    const s = await setup();
    const first = await s.come([CARDIO]);
    expect((await todayMoney(s.desk, [s.patient()])).today.get(s.patient())?.freeVisit).toBe(false);
    await s.billedAt(first.id, 2, 9 * 60);
    expect((await listPatients(s.desk, "free")).map((p) => p.id)).toEqual([s.patient()]);
    await s.come([CARDIO]);
    expect((await todayMoney(s.desk, [s.patient()])).today.get(s.patient())).toMatchObject({ freeVisit: true, totalMinor: 0n });
    await s.billedAt(first.id, 11, 9 * 60);
    expect(await listPatients(s.desk, "free")).toEqual([]);
  });

  it("the owner decides for each service: a repeat ECG free within its own days, a visit longer or always paid", async () => {
    const s = await setup();
    await expect(saveReturnDays(s.desk, { [s.sid("EKG")]: "5" }, META)).rejects.toThrow("errors.forbidden");
    await expect(saveReturnDays(s.owner, { [s.sid("EKG")]: "91" }, META)).rejects.toThrow();
    await saveReturnDays(s.owner, { [s.sid("EKG")]: "5", [s.sid(NEURO)]: "0" }, META);
    const first = await s.come([CARDIO, NEURO, "EKG"]);
    await s.billedAt(first.id, 5, 9 * 60);
    expect((await followUpStatus(s.desk, s.patient())).free.map((f) => [f.name, f.daysLeft, f.consultation])).toEqual([[CARDIO, 5, true], ["EKG", 0, false]]);
    // Lists and queues speak of visits only.
    expect((await freeVisitsOf(s.desk, [s.patient()])).get(s.patient())?.map((f) => f.name)).toEqual([CARDIO]);
    const again = await s.come(["EKG", NEURO]);
    expect([again.line("EKG").totalMinor, again.line("EKG").discountKind, again.line(NEURO).totalMinor]).toEqual([0n, "FOLLOW_UP", PRICE]);
    expect((await todayMoney(s.desk, [s.patient()])).today.get(s.patient())?.freeVisit).toBe(false);
    await s.billedAt(first.id, 6, 9 * 60);
    await s.billedAt(again.id, 1, 9 * 60);
    expect((await s.come(["EKG"])).totalMinor).toBe(3_000_000n);
    // A visit with a longer period of its own, even with the clinic's rule off; "" gives the general rule back.
    await saveFreeFollowUpDays(s.owner, { freeFollowUpDays: 0 }, META);
    await saveReturnDays(s.owner, { [s.sid(CARDIO)]: "30", [s.sid("EKG")]: "" }, META);
    await s.billedAt(first.id, 25, 9 * 60);
    expect((await listPatients(s.desk, "free")).map((p) => p.id)).toEqual([s.patient()]);
    expect((await s.come([CARDIO])).totalMinor).toBe(0n);
    expect((await listServices(s.owner)).find((x) => x.name === "EKG")).toMatchObject({ followUpDays: null });
  });

  it("another clinic never sees or uses the free period", async () => {
    const [a, b] = [await setup(), await setup()];
    await a.come([CARDIO]);
    expect((await freeVisitsOf(b.desk, [a.patient()])).size).toBe(0);
    expect(await followUpStatus(b.desk, a.patient())).toMatchObject({ free: [], ended: null });
    expect(await listPatients(b.desk, "free")).toEqual([]);
  });

  it("a consultation discounted to nothing by hand opens no free period", async () => {
    const s = await setup();
    await s.come(["EKG"]);
    const id = await openBill(s.desk, { patientId: s.patient(), branchId: s.branchId, appointmentId: "" }, META);
    await addBillLine(s.desk, id, { serviceId: s.sid(CARDIO), quantity: "1", discount: "100000", discountReason: "Synthetic" }, META);
    await issueInvoice(s.desk, id, META);
    expect(await getInvoice(s.desk, id)).toMatchObject({ totalMinor: 0n });
    expect(await s.shown()).toBeNull();
    expect((await s.come([CARDIO])).totalMinor).toBe(PRICE);
  });

  it("a consultation taken off the bill opens no free period", async () => {
    const s = await setup();
    await s.come([CARDIO]);
    await cancelService(s.doctor, { patientId: s.patient(), serviceId: s.sid(CARDIO) }, META);
    expect(await s.shown()).toBeNull();
    expect((await s.come([CARDIO])).totalMinor).toBe(PRICE);
  });
});
