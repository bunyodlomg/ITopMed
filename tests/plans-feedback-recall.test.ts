import { describe, expect, it } from "vitest";
import { eachLimited } from "@/lib/each-limited";
import { withAppContext } from "@/server/db";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { liveFingerprint } from "@/server/clinic/live";
import { lastNumber } from "@/server/clinic/numbering";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { closePaymentPlan, createPaymentPlan, listPaymentPlans } from "@/server/billing/payment-plans";
import { addMonths, splitDebt } from "@/server/billing/split-debt";
import { addFeedback, closeFeedback, listFeedback } from "@/server/patients/feedback";
import { patientByMrn, registerPatient, searchPatients, updatePatient } from "@/server/patients/patients";
import { recallList } from "@/server/patients/recall";
import { deskCheckIn, incomeSummary, listDebtors, payPatientDebt, todayMoney } from "@/server/reception/desk";
import { addDays, todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

const today = todayIn("Asia/Tashkent");

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nEKG 50 ming" }, META);
  const [branch] = await listBranches(o.ctx);
  const services = await listServices(o.ctx);
  const add = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: "Synthetic Staff", username: login, roleKeys, password: PASSWORD }, META);
    return { id: (await listStaff(o.ctx)).members.find((m) => m.user.username === login)!.id, ctx: await clinicContext(login, o.slug) };
  };
  const doctor = await add(["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, doctor.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const desk = (await add(["receptionist", "cashier"])).ctx;
  const come = async (serviceIds: string[], payMode: "debt" | "full" = "debt", birthDate = "1980") => {
    const r = await deskCheckIn(desk, { lastName: uniq("Sintetik"), firstName: uniq("Bemor"), birthDate, sex: "FEMALE", phone: "", doctorProfileId: profileId, branchId: branch!.id, serviceIds, payMode, method: "CARD", confirmNotDuplicate: "on" }, META);
    if (!r.ok) throw new Error("duplicate");
    return r;
  };
  const inTx = <T>(fn: Parameters<typeof withAppContext<T>>[1]) => withAppContext({ tenantId: o.tenantId, userId: o.ctx.principal.user.id }, fn);
  const mrn = (id: string) => inTx(async (tx) => (await tx.patient.findUniqueOrThrow({ where: { id } })).mrn);
  return { o, desk, doctor: doctor.ctx, services, come, inTx, mrn, all: services.map((s) => s.id), profileId };
}

describe("payment plans", () => {
  it("split exactly, month by month", () => {
    const parts = splitDebt(10_000_000n, 3, "2026-01-31", "UZS")!;
    expect(parts.map((p) => p.amountMinor)).toEqual([3_333_300n, 3_333_300n, 3_333_400n]);
    expect(parts.map((p) => p.dueOn)).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
    expect(splitDebt(100n, 3, "2026-01-31", "UZS")).toBeNull();
    expect(addMonths("2027-11-30", 3)).toBe("2028-02-29");
  });

  it("follows the money on the bills, one open plan per patient", async () => {
    const s = await setup();
    const { patientId } = await s.come(s.all); // 150 000
    const mrn = await s.mrn(patientId);
    await expect(createPaymentPlan(s.desk, { mrn, parts: "3", firstDue: addDays(today, -1) }, META)).rejects.toThrow("errors.planFirstDate");
    await expect(createPaymentPlan(s.doctor, { mrn, parts: "3", firstDue: today }, META)).rejects.toThrow("errors.forbidden");
    await createPaymentPlan(s.desk, { mrn, parts: "2", firstDue: addMonths(today, 1), downPayment: "50000" }, META);
    await expect(createPaymentPlan(s.desk, { mrn, parts: "2", firstDue: today }, META)).rejects.toThrow("errors.planExists");

    let [plan] = await listPaymentPlans(s.desk);
    expect(plan).toMatchObject({ totalMinor: 15_000_000n, leftMinor: 15_000_000n, overdueMinor: 0n });
    expect(plan!.parts.map((p) => [p.amountMinor, p.status])).toEqual([[5_000_000n, "DUE_TODAY"], [5_000_000n, "WAITING"], [5_000_000n, "WAITING"]]);
    await payPatientDebt(s.desk, { patientId, payMode: "partial", amount: "70000", method: "CARD" }, META);
    [plan] = await listPaymentPlans(s.desk);
    expect(plan!.parts.map((p) => p.status)).toEqual(["PAID", "PARTLY", "WAITING"]);
    await payPatientDebt(s.desk, { patientId, payMode: "all", method: "CARD" }, META);
    [plan] = await listPaymentPlans(s.o.ctx);
    expect(plan).toMatchObject({ leftMinor: 0n, next: null });
    await closePaymentPlan(s.desk, plan!.id, META);
    expect(await listPaymentPlans(s.desk)).toEqual([]);
    await expect(createPaymentPlan(s.desk, { mrn, parts: "2", firstDue: today }, META)).rejects.toThrow("errors.noDebt");
  });
});

describe("patients' feedback", () => {
  it("3 or less waits for the management; the clinic next door sees nothing", async () => {
    const s = await setup();
    const other = await setup();
    await addFeedback(s.desk, { mrn: "", rating: "5", text: "" }, META);
    await expect(addFeedback(s.desk, { mrn: "", rating: "2", text: "" }, META)).rejects.toThrow();
    const id = await addFeedback(s.desk, { mrn: "", rating: "2", text: "Sintetik shikoyat" }, META);
    const list = await listFeedback(s.desk);
    expect(list).toMatchObject({ average: 3.5, count: 2, canClose: false });
    expect(list.open.map((f) => f.id)).toEqual([id]);
    await expect(closeFeedback(s.desk, id, "Javob", META)).rejects.toThrow("errors.forbidden");
    await expect(closeFeedback(other.o.ctx, id, "Javob", META)).rejects.toThrow("errors.notFound");
    await closeFeedback(s.o.ctx, id, "Javob berildi", META);
    expect((await listFeedback(s.o.ctx)).open).toEqual([]);
    expect((await listFeedback(other.o.ctx)).count).toBe(0);
    await expect(listFeedback(s.doctor)).rejects.toThrow("errors.forbidden");
    const audit = await s.inTx((tx) => tx.auditEvent.findMany({ where: { tenantId: s.o.tenantId, action: { startsWith: "feedback." } } }));
    expect(JSON.stringify(audit.map((e) => e.metadata))).not.toContain("shikoyat");
  });
});

describe("call-back lists", () => {
  it("each list holds whom it says, and only them", async () => {
    const s = await setup();
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000);
    const visit = (id: string, d: number, status: "COMPLETED" | "NO_SHOW") => s.inTx((tx) => tx.appointment.update({ where: { id }, data: { startsAt: ago(d), endsAt: new Date(+ago(d) + 60_000), status }, select: { id: true } }));
    const month = today.slice(5, 7);
    const old = await s.come(s.all, "full", `1980-${month}-15`);
    await visit(old.appointmentId, 200, "COMPLETED");
    const fresh = await s.come(s.all, "debt", `1980-${month === "01" ? "02" : "01"}-15`);
    await visit(fresh.appointmentId, 20, "COMPLETED");
    const never = await registerPatient(s.desk, { lastName: uniq("Yangi"), firstName: uniq("B"), birthDate: "1990", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!never.ok) throw new Error();
    const ids = async (l: Parameters<typeof recallList>[1]) => (await recallList(s.desk, l)).rows.map((r) => r.id);
    expect(await ids("absent")).toEqual([old.patientId]);
    expect(await ids("no_visit")).toEqual([never.id]);
    expect(await ids("birthday")).toEqual([old.patientId]); // "1990" alone is not a birthday in January
    expect(await ids("debt")).toEqual([fresh.patientId]);
    expect(await ids("no_show")).toEqual([]);
    // With a booking ahead nobody needs to call.
    await s.inTx((tx) => tx.appointment.update({ where: { id: fresh.appointmentId }, data: { patientId: old.patientId, status: "BOOKED", startsAt: ago(-5), endsAt: new Date(+ago(-5) + 60_000), queueNumber: null }, select: { id: true } }));
    expect(await ids("absent")).toEqual([]);
    await expect(recallList(s.doctor, "absent")).rejects.toThrow("errors.forbidden");
  });
});

describe("faster lists keep their meaning", () => {
  it("debtors, today's money and income add up in the database", async () => {
    const s = await setup();
    const debt = await s.come(s.all);
    const paid = await s.come([s.all[0]!], "full");
    const rows = await listDebtors(s.desk);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ owedMinor: 15_000_000n, currency: "UZS", lines: 2, today: true, approved: false });
    expect(rows[0]!.patient.id).toBe(debt.patientId);
    expect(rows[0]!.lastAt).toBeInstanceOf(Date);
    const mrn = await s.mrn(debt.patientId);
    expect(await listDebtors(s.desk, { q: mrn })).toHaveLength(1);
    expect(await listDebtors(s.desk, { q: "%" })).toHaveLength(0);
    const m = await todayMoney(s.desk, [debt.patientId, paid.patientId]);
    expect(m.debt.get(debt.patientId)).toBe(15_000_000n);
    expect(m.today.get(debt.patientId)!.lines).toHaveLength(2);
    expect(m.today.get(paid.patientId)!.lines).toHaveLength(1);
    const income = (await incomeSummary(s.desk))!;
    const first = s.services.find((x) => x.id === s.all[0])!.priceMinor;
    expect(income).toMatchObject({ todayMinor: first, weekMinor: first, debtMinor: 15_000_000n });
  });

  it("the search key follows a change of name, in either alphabet", async () => {
    const s = await setup();
    const r = await registerPatient(s.desk, { lastName: "Qoʻldoshev", firstName: "Alisher", birthDate: "1990", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!r.ok) throw new Error();
    expect((await searchPatients(s.desk, "Алишер")).map((p) => p.id)).toContain(r.id);
    await updatePatient(s.desk, r.id, { lastName: "Qoʻldoshev", firstName: "Bahodir", birthDate: "1990", sex: "MALE" }, META);
    expect((await searchPatients(s.desk, "Баҳодир")).map((p) => p.id)).toContain(r.id);
    expect((await s.inTx((tx) => patientByMrn(tx, s.desk, r.mrn.replace(/^P-0*/, "")))).id).toBe(r.id);
  });

  it("numbers go on past 999 999", async () => {
    const s = await setup();
    const r = await s.come([s.all[0]!]);
    const n = (prefix = "P-") => s.inTx((tx) => lastNumber(tx, "Patient", s.o.tenantId, prefix));
    expect(await n()).toBe(1);
    await s.inTx((tx) => tx.patient.update({ where: { id: r.patientId }, data: { mrn: "P-999999" } }));
    expect((await s.mrn((await s.come([s.all[0]!])).patientId))).toBe("P-1000000");
    expect((await s.mrn((await s.come([s.all[0]!])).patientId))).toBe("P-1000001");
  });

  it("the live fingerprint moves exactly when something happened", async () => {
    const s = await setup();
    const before = await liveFingerprint(s.desk);
    expect(await liveFingerprint(s.desk)).toBe(before);
    await s.come([s.all[0]!]);
    expect(await liveFingerprint(s.desk)).not.toBe(before);
  });

  it("eachLimited never runs more than its limit", async () => {
    let now = 0;
    let most = 0;
    const seen: number[] = [];
    await eachLimited([1, 2, 3, 4, 5, 6, 7], 3, async (x) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      seen.push(x);
    });
    expect(most).toBe(3);
    expect(seen.sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    await eachLimited([], 3, async () => {});
  });
});
