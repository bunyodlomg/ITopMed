import { describe, expect, it } from "vitest";
import { reliefPerLine, reliefRoom, spread } from "@/lib/relief";
import { getInvoice, recordPayment } from "@/server/billing/billing";
import { giveRelief, reliefOffer } from "@/server/billing/relief";
import { followUpStatus } from "@/server/billing/rules";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { controlCenter } from "@/server/clinic/oversight";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { deskCheckIn, todayMoney } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// A patient who cannot pay: free, or a part of the price, and no debt is left (synthetic data).
const CARDIO = "Kardiolog ko'ruvi";

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: `${CARDIO} 100 ming\nEKG 30 ming\nEhoKG 120 ming` }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("r");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
  };
  const desk = (await person(["receptionist", "cashier"])).ctx;
  const doctor = await person(["doctor"]);
  const other = await person(["doctor"]);
  const profile = (membershipId: string) => saveDoctorProfile(o.ctx, membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const doctorProfileId = await profile(doctor.membershipId);
  await profile(other.membershipId);
  const db = <T>(fn: Parameters<typeof withAppContext<T>>[1]) => withAppContext({ tenantId: o.ctx.tenant.id, userId: o.ctx.principal.user.id }, fn);
  const r = await deskCheckIn(desk, { lastName: "Sintetik", firstName: uniq("Yengil"), birthDate: "1950", sex: "FEMALE", doctorProfileId, branchId: branch!.id, serviceIds: [CARDIO, "EKG", "EhoKG"].map(sid), payMode: "debt" }, META);
  if (!r.ok) throw new Error("duplicate");
  const patientId = r.patientId;
  const live = () => db((tx) => tx.invoice.findMany({ where: { patientId, status: { not: "VOID" } }, include: { lines: { orderBy: { createdAt: "asc" } }, payments: true } }));
  const line = async (n: string) => (await live()).flatMap((i) => i.lines).find((l) => l.serviceId === sid(n))!;
  const lineIds = async () => (await live()).flatMap((i) => i.lines.map((l) => l.id));
  const pay = async (amount: string) => recordPayment(desk, (await live())[0]!.id, { amount, method: "CARD", idempotencyKey: crypto.randomUUID() }, META);
  /** The doctor's login, given the permission by the owner. */
  const allowed = (ctx: typeof desk) => ({ ...ctx, permissions: new Set([...ctx.permissions, "billing.free_visit" as const]) }) as typeof desk;
  return { ...o, desk, doctor: doctor.ctx, other: other.ctx, allowed, sid, patientId, first: r, db, live, line, lineIds, pay };
}

describe("relief arithmetic", () => {
  it("spreads to the last tiyin, in whole so'm, never over a line or what is unpaid", () => {
    expect(spread(100n, [300n, 0n])).toEqual([100n, 0n]);
    const caps = [10_000_000n, 3_000_000n, 12_000_000n];
    for (const amount of [0n, 1n, 333n, 7_777_777n, 24_999_999n, 25_000_000n]) {
      const out = spread(amount, caps);
      expect(out.reduce((s, x) => s + x, 0n)).toBe(amount);
      out.forEach((x, i) => expect(x >= 0n && x <= caps[i]!).toBe(true));
    }
    const bills = [{ id: "a", openMinor: 500n, lines: [{ id: "1", totalMinor: 400n }, { id: "2", totalMinor: 600n }] }];
    expect(reliefRoom(bills, new Set(["1", "2"]))).toBe(500n);
    expect(reliefRoom(bills, new Set(["1"]))).toBe(400n);
    expect([...reliefPerLine(bills, new Set(["1", "2"]), 0n).values()].reduce((s, x) => s + x, 0n)).toBe(500n);
  });
});

describe("relief for a patient who cannot pay", () => {
  it("everything free: no debt, the old bill stays as voided, the visit and the free return period stay", async () => {
    const s = await setup();
    const r = await giveRelief(s.desk, { patientId: s.patientId, lineIds: await s.lineIds(), pays: "", reason: "HARDSHIP", note: "" }, META);
    expect(r).toMatchObject({ waivedMinor: 25_000_000n, leftMinor: 0n });
    const [bill, ...more] = await s.live();
    expect(more).toEqual([]);
    expect(bill).toMatchObject({ status: "PAID", totalMinor: 0n, paidMinor: 0n, subtotalMinor: 25_000_000n, appointmentId: s.first.ok ? s.first.appointmentId : "" });
    expect(bill!.lines.every((l) => l.discountKind === "RELIEF" && l.discountApprovedById === s.desk.principal.user.id)).toBe(true);
    const old = (await getInvoice(s.desk, s.first.ok ? s.first.invoiceId! : ""))!;
    expect(old).toMatchObject({ status: "VOID", voidReason: "REISSUED", totalMinor: 25_000_000n });
    expect(bill!.number).not.toBe(old.number);
    const m = await todayMoney(s.desk, [s.patientId]);
    expect(m.today.get(s.patientId)).toMatchObject({ relief: true, totalMinor: 0n });
    expect(m.debt.get(s.patientId) ?? 0n).toBe(0n);
    // Whoever could not pay is not asked for the same visit again within the 10 days.
    expect((await followUpStatus(s.desk, s.patientId)).free.map((f) => f.name)).toEqual([CARDIO]);
    expect(await reliefOffer(s.desk, s.patientId)).toBeNull();
    await expect(giveRelief(s.desk, { patientId: s.patientId, lineIds: bill!.lines.map((l) => l.id), pays: "", reason: "HARDSHIP" }, META)).rejects.toThrow("errors.noDebt");
  });

  it("a part: exactly that is left to pay, and paying it closes the bill", async () => {
    const s = await setup();
    const r = await giveRelief(s.desk, { patientId: s.patientId, lineIds: await s.lineIds(), pays: "70 000", reason: "SHORT_OF_MONEY" }, META);
    expect(r).toMatchObject({ waivedMinor: 18_000_000n, leftMinor: 7_000_000n });
    expect((await s.live())[0]).toMatchObject({ status: "ISSUED", totalMinor: 7_000_000n });
    await s.pay("70000");
    expect((await s.live())[0]).toMatchObject({ status: "PAID", paidMinor: 7_000_000n });
  });

  it("only the chosen test; money already paid stays paid and is counted once", async () => {
    const s = await setup();
    await s.pay("100000");
    const r = await giveRelief(s.desk, { patientId: s.patientId, lineIds: [(await s.line("EhoKG")).id], pays: "", reason: "HARDSHIP" }, META);
    expect(r).toMatchObject({ waivedMinor: 12_000_000n, leftMinor: 3_000_000n });
    const [bill] = await s.live();
    expect(bill).toMatchObject({ status: "PARTIALLY_PAID", totalMinor: 13_000_000n, paidMinor: 10_000_000n });
    expect(bill!.payments).toHaveLength(1);
    expect([(await s.line(CARDIO)).totalMinor, (await s.line(CARDIO)).discountKind]).toEqual([10_000_000n, null]);
    const kept = await s.db(async (tx) => {
      const p = await tx.payment.aggregate({ where: { invoice: { patientId: s.patientId } }, _sum: { amountMinor: true, refundedMinor: true } });
      return p._sum.amountMinor! - p._sum.refundedMinor!;
    });
    expect(kept).toBe(10_000_000n);
    // The rest waived: what was paid covers the bill, nothing is handed back.
    await giveRelief(s.desk, { patientId: s.patientId, lineIds: await s.lineIds(), pays: "", reason: "OTHER" }, META);
    expect((await s.live())[0]).toMatchObject({ status: "PAID", totalMinor: 10_000_000n, paidMinor: 10_000_000n });
  });

  it("refuses a sum that waives nothing, lines of an old screen, and no reason", async () => {
    const s = await setup();
    const lineIds = await s.lineIds();
    const give = (more: object) => giveRelief(s.desk, { patientId: s.patientId, lineIds, pays: "", reason: "HARDSHIP", ...more }, META);
    await expect(give({ pays: "250000" })).rejects.toThrow("errors.reliefNothing");
    await expect(give({ pays: "abc" })).rejects.toThrow("errors.invalidAmount");
    await expect(give({ reason: undefined })).rejects.toThrow();
    await give({ pays: "10000" });
    await expect(give({})).rejects.toThrow("errors.reliefChanged");
  });

  it("who may: the permission decides, a doctor only for their own patient, another clinic never; the discount limit holds", async () => {
    const s = await setup();
    const input = { patientId: s.patientId, lineIds: await s.lineIds(), pays: "", reason: "HARDSHIP" as const };
    await expect(giveRelief(s.doctor, input, META)).rejects.toThrow("errors.forbidden");
    expect(await reliefOffer(s.doctor, s.patientId)).toBeNull();
    await expect(giveRelief(s.allowed(s.other), input, META)).rejects.toThrow("errors.notYourPatient");
    expect(await reliefOffer(s.allowed(s.other), s.patientId)).toBeNull();
    const stranger = await setup();
    expect(await reliefOffer(stranger.desk, s.patientId)).toBeNull();
    await expect(giveRelief(stranger.desk, input, META)).rejects.toThrow("errors.noDebt");
    await s.db((tx) => tx.clinicPolicy.upsert({ where: { tenantId: s.ctx.tenant.id }, update: { maxDiscountPercent: 50 }, create: { tenantId: s.ctx.tenant.id, maxDiscountPercent: 50 } }));
    await expect(giveRelief(s.desk, input, META)).rejects.toThrow("errors.discountOverLimit");
    await s.db((tx) => tx.clinicPolicy.update({ where: { tenantId: s.ctx.tenant.id }, data: { maxDiscountPercent: 100 } }));
    expect((await reliefOffer(s.allowed(s.doctor), s.patientId))?.owedMinor).toBe(25_000_000n);
    expect((await giveRelief(s.allowed(s.doctor), input, META)).leftMinor).toBe(0n);
  });

  it("the owner sees who waived how much, apart from ordinary discounts; the audit holds no note", async () => {
    const s = await setup();
    await giveRelief(s.desk, { patientId: s.patientId, lineIds: await s.lineIds(), pays: "50000", reason: "HARDSHIP", note: "Synthetic note" }, META);
    const c = await controlCenter(s.ctx);
    expect(c.reliefs.map((x) => [x.userId, x.amountMinor])).toEqual([[s.desk.principal.user.id, 20_000_000n]]);
    expect(c.discounts).toEqual([]);
    const log = await s.db((tx) => tx.auditEvent.findMany({ where: { action: "invoice.relief_given" } }));
    expect(log).toHaveLength(1);
    expect(log[0]!.metadata).toMatchObject({ waivedMinor: "20000000", leftMinor: "5000000", reason: "HARDSHIP" });
    expect(JSON.stringify(log[0]!.metadata)).not.toContain("Synthetic note");
  });
});
