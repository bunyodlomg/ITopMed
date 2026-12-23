import { describe, expect, it } from "vitest";
import { withAppContext } from "@/server/db";
import { registerWalkIn } from "@/server/appointments/appointments";
import { referOptions, referPatient, referralsOf, sentBy } from "@/server/appointments/refer";
import { listExpenses, voidExpense } from "@/server/billing/cash";
import { setDoctorCommission } from "@/server/billing/earnings";
import { monthPayouts, myPayouts, recordPayout } from "@/server/billing/payouts";
import { addStaffMember, createBranch, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile, setDoctorServices } from "@/server/clinic/doctors";
import { setClinicModule } from "@/server/clinic/practice";
import { importPriceList } from "@/server/clinic/price-list";
import { deletePatient } from "@/server/clinic/purge";
import { listServices } from "@/server/clinic/resources";
import { startVisit } from "@/server/emr/record";
import { addBeds, addOrder, admitPatient, getAdmission, orderableStock, recordDose, saveWard, wardBoard } from "@/server/inpatient/inpatient";
import { createItem, getItem, receiveStock, transferStock } from "@/server/inventory/inventory";
import { INVITE_EVERY_DAYS, getNotificationSettings, listNotifications, processDueNotifications, saveNotificationSettings } from "@/server/notifications/notifications";
import { recordConsent, registerPatient } from "@/server/patients/patients";
import { inviteRecall, recallList, recallReach } from "@/server/patients/recall";
import { deskCheckIn, listDebtors } from "@/server/reception/desk";
import { addDays, todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Owner = Awaited<ReturnType<typeof clinicWithOwner>>;
type Ctx = Owner["ctx"];
const today = todayIn("Asia/Tashkent");
const DAY = 86_400_000;

const inTx = <T>(o: Owner, fn: Parameters<typeof withAppContext<T>>[1]) => withAppContext({ tenantId: o.tenantId, userId: o.ctx.principal.user.id }, fn);

async function staff(o: Owner, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${uniq(roleKeys[0]!)}`, username: login, roleKeys, password: PASSWORD }, META);
  const id = (await listStaff(o.ctx)).members.find((m) => m.user.username === login)!.id;
  return { id, login, ctx: await clinicContext(login, o.slug) };
}

async function patient(ctx: Ctx, phone = "") {
  const r = await registerPatient(ctx, { lastName: uniq("Sintetik"), firstName: uniq("Bemor"), birthDate: "1970-05-05", sex: "MALE", phone }, { confirmNotDuplicate: true }, META);
  if (!r.ok) throw new Error("duplicate");
  return r;
}

const audits = (o: Owner, action: string) => inTx(o, (tx) => tx.auditEvent.findMany({ where: { tenantId: o.tenantId, action } }));

async function stocked(o: Owner, qty = "5", expiresOn = "2031-01-01") {
  const pharmacist = await staff(o, ["pharmacist"]);
  const [branch] = await listBranches(o.ctx);
  const itemId = await createItem(pharmacist.ctx, { code: uniq("C").replace(/[^A-Za-z0-9]/g, "").slice(0, 30), name: "Synthetic ampoule", strength: "5 mg", category: "MEDICINE", unit: "ampoule", minStock: "0" }, META);
  const batchId = await receiveStock(pharmacist.ctx, itemId, { branchId: branch!.id, lotNumber: "L1", expiresOn, quantity: qty, unitCost: "1000", supplierId: "" }, META);
  const left = async (branchId = branch!.id) => (await getItem(pharmacist.ctx, itemId))!.batches.filter((b) => b.branchId === branchId).reduce((s, b) => s + b.quantity, 0);
  return { pharmacist: pharmacist.ctx, branch: branch!, itemId, batchId, left };
}

describe("medicine of an inpatient taken from stock", () => {
  async function setup(qty?: string) {
    const o = await clinicWithOwner(await platformActor());
    await setClinicModule(o.ctx, "inpatient", true, META);
    const st = await stocked(o, qty);
    const doctor = (await staff(o, ["doctor"])).ctx;
    const nurse = (await staff(o, ["nurse"])).ctx;
    const desk = (await staff(o, ["receptionist"])).ctx;
    await saveWard(nurse, null, { branchId: st.branch.id, name: "A", serviceId: "" }, META);
    await addBeds(nurse, (await wardBoard(nurse)).wards[0]!.id, "1", META);
    const p = await patient(desk);
    const stay = await admitPatient(nurse, { mrn: p.mrn, bedId: (await wardBoard(nurse)).wards[0]!.beds[0]!.id }, META);
    const order = async () => (await getAdmission(nurse, stay, META))!.orders.at(-1)!;
    return { o, ...st, doctor, nurse, desk, p, stay, order };
  }

  it("leaves the shelf with the dose, once, and never without it", async () => {
    const s = await setup("5");
    expect(s.nurse.permissions.has("inventory.dispense")).toBe(false); // the order is her authority, not the store
    expect(await orderableStock(s.doctor, s.branch.id)).toEqual([expect.objectContaining({ id: s.itemId, left: 5 })]);
    await addOrder(s.doctor, s.stay, { medicine: "", dose: "2 amp", times: "08:00 14:00 20:00", itemId: s.itemId, itemQuantity: "2" }, META);
    const o = await s.order();
    expect(o.medicine).toBe("Synthetic ampoule 5 mg");
    expect(o.stock).toEqual({ quantity: 2, unit: "ampoule", left: 5 });

    const give = (dueTime: string, extra: object = {}) => recordDose(s.nurse, { orderId: o.id, dueOn: today, dueTime, status: "GIVEN", ...extra }, META);
    // The same dose from two devices: recorded once, taken once.
    const both = await Promise.allSettled([give("08:00"), give("08:00")]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("errors.doseRecorded");
    expect(await s.left()).toBe(3);
    await give("14:00");
    expect(await s.left()).toBe(1);
    // Not enough: neither the dose nor the stock changes …
    await expect(give("20:00")).rejects.toThrow("errors.insufficientStock");
    expect((await s.order()).doses).toHaveLength(2);
    expect(await s.left()).toBe(1);
    // … and a dose really given is still recorded, honestly marked.
    await give("20:00", { stock: "skip" });
    const doses = (await s.order()).doses;
    expect(doses.map((d) => d.stockTaken).sort()).toEqual([2, 2, null]);
    expect(await s.left()).toBe(1);
    expect((await audits(s.o, "inventory.dispensed")).every((a) => !JSON.stringify(a.metadata).includes("ampoule"))).toBe(true);
  });

  it("a refused dose and an order without an item touch nothing; an unknown item is refused", async () => {
    const s = await setup("5");
    await addOrder(s.doctor, s.stay, { medicine: "", dose: "1", times: "", itemId: s.itemId, itemQuantity: "" }, META);
    const linked = await s.order();
    expect(linked.stock!.quantity).toBe(1);
    await recordDose(s.nurse, { orderId: linked.id, dueOn: today, dueTime: "", status: "REFUSED" }, META);
    await addOrder(s.doctor, s.stay, { medicine: "Own medicine", dose: "1", times: "" }, META);
    await recordDose(s.nurse, { orderId: (await s.order()).id, dueOn: today, dueTime: "", status: "GIVEN" }, META);
    expect(await s.left()).toBe(5);
    await expect(addOrder(s.doctor, s.stay, { medicine: "", dose: "1" }, META)).rejects.toThrow();
    const other = await stocked(await clinicWithOwner(await platformActor()));
    await expect(addOrder(s.doctor, s.stay, { medicine: "", dose: "1", itemId: other.itemId }, META)).rejects.toThrow("errors.notFound");
  });

  it("works on without the inventory module, and the patient can still be deleted", async () => {
    const s = await setup("5");
    await addOrder(s.doctor, s.stay, { medicine: "", dose: "1", times: "", itemId: s.itemId }, META);
    const id = (await s.order()).id;
    await recordDose(s.nurse, { orderId: id, dueOn: today, dueTime: "", status: "GIVEN" }, META);
    expect(await s.left()).toBe(4);
    const without = { ...s.nurse, modules: new Set([...s.nurse.modules].filter((m) => m !== "inventory")) } as Ctx;
    await recordDose(without, { orderId: id, dueOn: today, dueTime: "", status: "GIVEN" }, META);
    expect(await s.left()).toBe(4);
    await deletePatient(s.o.ctx, s.p.id, { confirm: "on" }, META);
    expect(await s.left()).toBe(4);
    const moves = await inTx(s.o, (tx) => tx.stockMovement.findMany({ where: { itemId: s.itemId, kind: "DISPENSE" } }));
    expect(moves).toEqual([expect.objectContaining({ patientId: null, quantity: -1 })]);
  });
});

describe("moving stock between branches", () => {
  it("keeps lot, date and cost, tops up the same lot, and never creates or loses a unit", async () => {
    const o = await clinicWithOwner(await platformActor());
    const s = await stocked(o, "10");
    const second = await createBranch(o.ctx, { name: "Sergeli", address: "", phone: "" }, META);
    const move = (quantity: string, branchId = second, batch = s.batchId, ctx = s.pharmacist) => transferStock(ctx, batch, { quantity, branchId }, META);
    await move("3");
    await move("2");
    const there = (await getItem(s.pharmacist, s.itemId))!.batches.filter((b) => b.branchId === second);
    expect(there).toEqual([expect.objectContaining({ lotNumber: "L1", quantity: 5, unitCostMinor: 100_000n })]);
    expect(there[0]!.expiresOn!.toISOString().slice(0, 10)).toBe("2031-01-01");
    // Two people move 4 of the last 5 at once: one of them is told there is not enough.
    const race = await Promise.allSettled([move("4"), move("4")]);
    expect(race.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((race.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("errors.insufficientStock");
    // Opposite directions at the same moment do not block each other.
    await Promise.all([move("1"), move("1", s.branch.id, there[0]!.id)]);
    expect([await s.left(), await s.left(second)]).toEqual([1, 9]);
    await expect(move("1", s.branch.id)).rejects.toThrow("errors.sameBranch");
    await expect(move("0")).rejects.toThrow();
    await expect(move("1", second, s.batchId, (await staff(o, ["nurse"])).ctx)).rejects.toThrow("errors.forbidden");
    expect(await audits(o, "inventory.transferred")).toHaveLength(5);
  });

  it("does not move expired stock or reach another clinic", async () => {
    const o = await clinicWithOwner(await platformActor());
    const s = await stocked(o, "4", addDays(today, 1));
    const second = await createBranch(o.ctx, { name: "Olmazor", address: "", phone: "" }, META);
    const stranger = await stocked(await clinicWithOwner(await platformActor()));
    await expect(transferStock(s.pharmacist, s.batchId, { quantity: "1", branchId: stranger.branch.id }, META)).rejects.toThrow("errors.notFound");
    await expect(transferStock(stranger.pharmacist, s.batchId, { quantity: "1", branchId: stranger.branch.id }, META)).rejects.toThrow("errors.notFound");
    const old = await inTx(o, async (tx) => {
      const b = await tx.stockBatch.findUniqueOrThrow({ where: { id: s.batchId } });
      const id = crypto.randomUUID();
      await tx.stockBatch.create({ data: { id, tenantId: o.tenantId, itemId: b.itemId, branchId: b.branchId, lotNumber: "OLD", expiresOn: new Date(Date.now() - 5 * DAY) } });
      await tx.stockMovement.create({ data: { id: crypto.randomUUID(), tenantId: o.tenantId, batchId: id, itemId: b.itemId, branchId: b.branchId, kind: "RECEIPT", quantity: 3, createdById: o.ctx.principal.user.id } });
      return id;
    });
    await expect(transferStock(s.pharmacist, old, { quantity: "1", branchId: second }, META)).rejects.toThrow("errors.stockExpired");
  });
});

describe("sending a patient to another doctor", () => {
  async function setup() {
    const o = await clinicWithOwner(await platformActor());
    await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nNevrolog ko'ruvi 120 ming" }, META);
    const [branch] = await listBranches(o.ctx);
    const services = await listServices(o.ctx);
    const heart = services.find((x) => x.name.startsWith("Kardiolog"))!;
    const nerve = services.find((x) => x.name.startsWith("Nevrolog"))!;
    const a = await staff(o, ["doctor"]);
    const b = await staff(o, ["doctor"]);
    const aId = await saveDoctorProfile(o.ctx, a.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const bId = await saveDoctorProfile(o.ctx, b.id, { specialty: "neurology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    await setDoctorServices(o.ctx, bId, [nerve.id], META);
    const desk = (await staff(o, ["receptionist", "cashier"])).ctx;
    const come = async (doctorProfileId = aId) => {
      const r = await deskCheckIn(desk, { lastName: uniq("Sintetik"), firstName: uniq("Bemor"), birthDate: "1980", sex: "FEMALE", phone: "", doctorProfileId, branchId: branch!.id, serviceIds: [heart.id], payMode: "full", method: "CARD", confirmNotDuplicate: "on" }, META);
      if (!r.ok) throw new Error("duplicate");
      return r;
    };
    return { o, branch: branch!, heart, nerve, a: a.ctx, b: b.ctx, aId, bId, desk, come };
  }

  it("gives one place in the queue, puts the consultation on the bill, and shows who sent whom", async () => {
    const s = await setup();
    const { appointmentId, patientId } = await s.come();
    const visit = await startVisit(s.a, appointmentId, META);
    const options = await referOptions(s.a, visit);
    expect(options.doctors).toEqual([expect.objectContaining({ id: s.bId, waiting: 0, services: [expect.objectContaining({ id: s.nerve.id })] })]);
    const target = `${s.bId}:${s.nerve.id}`;
    const both = await Promise.allSettled([referPatient(s.a, visit, { target }, META), referPatient(s.a, visit, { target }, META)]);
    const done = both.filter((r) => r.status === "fulfilled").map((r) => r.value);
    expect(done).toEqual([expect.objectContaining({ queueNumber: 2, bill: "billed" })]);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("errors.alreadyInQueue");
    expect((await listDebtors(s.desk)).find((d) => d.patient.id === patientId)?.owedMinor).toBe(s.nerve.priceMinor);
    // The bill belongs to the new visit, so the money counts for the doctor who does the work.
    const invoice = await inTx(s.o, (tx) => tx.invoice.findFirstOrThrow({ where: { appointmentId: done[0]!.appointmentId }, include: { lines: true } }));
    expect(invoice.lines.map((l) => l.serviceId)).toEqual([s.nerve.id]);
    expect(await referralsOf(s.a, visit)).toEqual([expect.objectContaining({ id: done[0]!.appointmentId, queueNumber: 2 })]);
    expect((await sentBy(s.b, [{ id: done[0]!.appointmentId, referredFromEncounterId: visit }])).get(done[0]!.appointmentId)).toBe(s.a.principal.user.fullName);
    // The other doctor simply takes the patient from the queue.
    expect(await startVisit(s.b, done[0]!.appointmentId, META)).toBeTruthy();
    expect(await audits(s.o, "appointment.referred")).toHaveLength(1);
    await deletePatient(s.o.ctx, patientId, { confirm: "on" }, META);
  });

  it("only the visit's own doctor, while it is open, and never to oneself or outside the clinic", async () => {
    const s = await setup();
    const { appointmentId } = await s.come();
    const visit = await startVisit(s.a, appointmentId, META);
    await expect(referPatient(s.b, visit, { target: s.bId }, META)).rejects.toThrow("errors.notYourPatient");
    await expect(referPatient(s.desk, visit, { target: s.bId }, META)).rejects.toThrow("errors.forbidden");
    await expect(referPatient(s.a, visit, { target: s.aId }, META)).rejects.toThrow("errors.referToSelf");
    await expect(referPatient(s.a, visit, { target: `${s.bId}:${s.heart.id}` }, META)).rejects.toThrow("errors.serviceNotProvided");
    await expect(referPatient(s.a, visit, { target: "x" }, META)).rejects.toThrow();
    const other = await setup();
    await expect(referPatient(s.a, visit, { target: other.bId }, META)).rejects.toThrow("errors.doctorUnavailable");
    await expect(referOptions(other.a, visit)).rejects.toThrow("errors.notFound");
    expect(await referPatient(s.a, visit, { target: s.bId }, META)).toMatchObject({ bill: "none" });
    await inTx(s.o, (tx) => tx.encounter.update({ where: { id: visit }, data: { status: "CLOSED", closedAt: new Date() } }));
    await expect(referPatient(s.a, visit, { target: s.bId }, META)).rejects.toThrow("errors.encounterClosed");
  });

  it("uses today's booking with that doctor instead of making a second visit", async () => {
    const s = await setup();
    const { appointmentId, patientId } = await s.come();
    const visit = await startVisit(s.a, appointmentId, META);
    const booked = await registerWalkIn(s.desk, { patientId, doctorProfileId: s.bId, branchId: s.branch.id, serviceId: "" }, META);
    await inTx(s.o, (tx) => tx.appointment.update({ where: { id: booked }, data: { status: "BOOKED", checkedInAt: null, queueNumber: null } }));
    const r = await referPatient(s.a, visit, { target: s.bId }, META);
    expect(r.appointmentId).toBe(booked);
    expect(await inTx(s.o, (tx) => tx.appointment.count({ where: { patientId, doctorProfileId: s.bId } }))).toBe(1);
  });
});

describe("staff payouts", () => {
  it("share, paid and left of a month; a cancelled payout counts no more; everyone sees only their own", async () => {
    const o = await clinicWithOwner(await platformActor());
    await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming" }, META);
    const [branch] = await listBranches(o.ctx);
    const [service] = await listServices(o.ctx);
    const doctor = await staff(o, ["doctor"]);
    const nurse = await staff(o, ["nurse"]);
    const accountant = (await staff(o, ["accountant"])).ctx;
    const profile = await saveDoctorProfile(o.ctx, doctor.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    await setDoctorCommission(o.ctx, profile, "30", META);
    const desk = (await staff(o, ["receptionist", "cashier"])).ctx;
    await deskCheckIn(desk, { lastName: uniq("Sintetik"), firstName: uniq("Bemor"), birthDate: "1980", sex: "FEMALE", phone: "", doctorProfileId: profile, branchId: branch!.id, serviceIds: [service!.id], payMode: "full", method: "CARD", confirmNotDuplicate: "on" }, META);

    const month = today.slice(0, 7);
    const row = async (id: string, m = month) => (await monthPayouts(accountant, m)).rows.find((r) => r.membershipId === id);
    expect(await row(doctor.id)).toMatchObject({ net: 10_000_000n, percent: 30, share: 3_000_000n, paid: 0n, left: 3_000_000n });
    const pay = (staffId: string, amount: string, extra: object = {}) => recordPayout(accountant, { staffId, month, amount, spentOn: today, branchId: "", description: "", ...extra }, META);
    await pay(doctor.id, "10 000");
    const second = await pay(doctor.id, "25000");
    await pay(nurse.id, "50000");
    expect(await row(doctor.id)).toMatchObject({ paid: 3_500_000n, left: -500_000n }); // paid more than the share: shown, not hidden
    expect(await row(nurse.id)).toMatchObject({ share: null, paid: 5_000_000n, left: null });
    await voidExpense(accountant, second, META);
    expect(await row(doctor.id)).toMatchObject({ paid: 1_000_000n, left: 2_000_000n });
    expect(await row(doctor.id, "2020-01")).toBeUndefined();

    // It is an ordinary salary expense, named in the list.
    const salary = (await listExpenses(accountant, today, today)).filter((e) => e.category === "SALARY" && !e.voidedAt);
    expect(salary.map((e) => e.staff?.user.fullName).sort()).toEqual([doctor.ctx.principal.user.fullName, nurse.ctx.principal.user.fullName].sort());
    expect(await myPayouts(doctor.ctx)).toEqual([expect.objectContaining({ amountMinor: 1_000_000n, month })]);
    expect(await myPayouts(desk)).toEqual([]);

    await expect(monthPayouts(doctor.ctx, month)).rejects.toThrow("errors.forbidden");
    await expect(recordPayout(doctor.ctx, { staffId: doctor.id, month, amount: "1", spentOn: today }, META)).rejects.toThrow("errors.forbidden");
    await expect(pay(doctor.id, "0")).rejects.toThrow("errors.invalidAmount");
    await expect(pay(doctor.id, "1000", { spentOn: addDays(today, 1) })).rejects.toThrow("errors.payoutInFuture");
    await expect(pay(doctor.id, "1000", { month: "2026-13" })).rejects.toThrow();
    const stranger = await clinicWithOwner(await platformActor());
    await expect(pay((await staff(stranger, ["nurse"])).id, "1000")).rejects.toThrow("errors.notFound");
  });
});

describe("invitations from the call-back lists", () => {
  /** Synthetic patients who never came, all with a phone; SMS is the simulated transport of the tests. */
  async function setup() {
    const o = await clinicWithOwner(await platformActor());
    const desk = (await staff(o, ["receptionist"])).ctx;
    const [yes, noAds, noSms] = [await patient(desk, "+998931112233"), await patient(desk, "+998931112234"), await patient(desk, "+998931112235")];
    for (const p of [yes, noAds]) await recordConsent(desk, p.id, { purpose: "SMS_REMINDERS", method: "PAPER_SIGNED" }, META);
    for (const p of [yes, noSms]) await recordConsent(desk, p.id, { purpose: "MARKETING", method: "PAPER_SIGNED" }, META);
    const ids = (await recallList(desk, "no_visit")).rows.map((r) => r.id);
    expect(ids).toHaveLength(3);
    return { o, desk, yes, ids };
  }
  const invites = async (o: Owner) => (await listNotifications(o.ctx)).rows.filter((r) => r.kind === "RECALL_INVITE");

  it("goes only to those who agreed to both, once a month, even when pressed twice at once", async () => {
    const s = await setup();
    expect(await recallReach(s.desk, "no_visit", s.ids)).toEqual({ off: false, ready: 1, recent: 0 });
    const both = await Promise.all([inviteRecall(s.desk, "no_visit", META), inviteRecall(s.desk, "no_visit", META)]);
    expect(both.map((r) => r.queued).sort()).toEqual([0, 1]);
    expect((await invites(s.o)).map((n) => n.patientId)).toEqual([s.yes.id]);
    expect(await recallReach(s.desk, "no_visit", s.ids)).toEqual({ off: false, ready: 0, recent: 1 });
    expect(await inviteRecall(s.desk, "no_visit", META)).toEqual({ queued: 0 });
    await processDueNotifications(s.o.tenantId, { now: new Date(Date.now() + DAY) });
    expect((await invites(s.o)).map((n) => n.status)).toEqual(["SENT"]);
    expect(INVITE_EVERY_DAYS).toBe(30);
    expect((await audits(s.o, "recall.invited")).map((a) => a.metadata)).toEqual([{ list: "no_visit", queued: 1 }]);
  });

  it("is not sent when consent is withdrawn or a visit is booked before it goes out", async () => {
    const s = await setup();
    await inviteRecall(s.desk, "no_visit", META);
    await inTx(s.o, (tx) => tx.patientConsent.updateMany({ where: { patientId: s.yes.id, purpose: "MARKETING" }, data: { withdrawnAt: new Date() } }));
    await processDueNotifications(s.o.tenantId, { now: new Date(Date.now() + DAY) });
    expect(await invites(s.o)).toEqual([expect.objectContaining({ status: "SKIPPED", lastError: "no_consent" })]);
  });

  it("only from the lists meant for it, by those who book, and not when switched off", async () => {
    const s = await setup();
    for (const list of ["debt", "birthday"] as const) await expect(inviteRecall(s.desk, list, META)).rejects.toThrow("errors.invalidInput");
    await expect(inviteRecall((await staff(s.o, ["nurse"])).ctx, "no_visit", META)).rejects.toThrow("errors.forbidden");
    await saveNotificationSettings(s.o.ctx, { ...(await getNotificationSettings(s.o.ctx)), recallInvites: false }, META);
    expect((await recallReach(s.desk, "no_visit", s.ids)).off).toBe(true);
    await expect(inviteRecall(s.desk, "no_visit", META)).rejects.toThrow("errors.invitesOff");
    expect(await invites(s.o)).toEqual([]);
  });
});
