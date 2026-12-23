import { describe, expect, it } from "vitest";
import { withAppContext, withPlatform } from "@/server/db";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { deletePatient } from "@/server/clinic/purge";
import { setClinicModule } from "@/server/clinic/practice";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { stayNights } from "@/server/inpatient/days";
import { addBeds, addOrder, addRound, admitPatient, billBedDays, dischargePatient, getAdmission, movePatient, parseTimes, recordDose, saveWard, setBed, stopOrder, wardBoard } from "@/server/inpatient/inpatient";
import { registerPatient } from "@/server/patients/patients";
import { listDebtors } from "@/server/reception/desk";
import { todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Owner = Awaited<ReturnType<typeof clinicWithOwner>>;
type Ctx = Owner["ctx"];

async function staff(o: Owner, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
  expect((await listStaff(o.ctx)).members.some((m) => m.user.username === login)).toBe(true);
  return clinicContext(login, o.slug);
}

async function patient(ctx: Ctx) {
  const r = await registerPatient(ctx, { lastName: uniq("Yotgan"), firstName: uniq("Bemor"), birthDate: "1970-05-05", sex: "MALE" }, { confirmNotDuplicate: true }, META);
  if (!r.ok) throw new Error("duplicate");
  return r;
}

/** Two wards of a clinic with the module on: 2 beds at 100 000 a day, 1 bed that is not billed. */
async function setup() {
  const o = await clinicWithOwner(await platformActor());
  await setClinicModule(o.ctx, "inpatient", true, META);
  await importPriceList(o.ctx, { text: "Yotoq kuni 100 ming" }, META);
  const service = (await listServices(o.ctx))[0]!;
  const [branch] = await listBranches(o.ctx);
  const doctor = await staff(o, ["doctor"]);
  const nurse = await staff(o, ["nurse"]);
  const desk = await staff(o, ["receptionist", "cashier"]);
  await saveWard(nurse, null, { branchId: branch!.id, name: "A", serviceId: service.id }, META);
  await saveWard(nurse, null, { branchId: branch!.id, name: "B", serviceId: "" }, META);
  let [a, b] = (await wardBoard(nurse)).wards;
  await addBeds(nurse, a!.id, "2", META);
  await addBeds(nurse, b!.id, "1", META);
  [a, b] = (await wardBoard(nurse)).wards;
  return { o, doctor, nurse, desk, service, beds: a!.beds.map((x) => x.id), freeBed: b!.beds[0]!.id };
}

const setStay = (o: Owner, admissionId: string, daysAgo: number) =>
  withAppContext({ tenantId: o.tenantId, userId: o.ctx.principal.user.id }, async (tx) => {
    const at = new Date(Date.now() - daysAgo * 86_400_000);
    await tx.admission.update({ where: { id: admissionId }, data: { admittedAt: at } });
    await tx.bedStay.updateMany({ where: { admissionId }, data: { startedAt: at } });
  });
const owes = async (ctx: Ctx, patientId: string) => (await listDebtors(ctx)).find((d) => d.patient.id === patientId)?.owedMinor ?? 0n;

describe("inpatient care", () => {
  it("is off until the clinic turns it on, and then follows the roles", async () => {
    const o = await clinicWithOwner(await platformActor());
    const nurse = await staff(o, ["nurse"]);
    expect(nurse.permissions.has("inpatient.care")).toBe(false);
    await expect(wardBoard(nurse)).rejects.toThrow("errors.forbidden");
    await setClinicModule(o.ctx, "inpatient", true, META);
    const owner = await clinicContext(o.ownerLogin, o.slug);
    expect((await wardBoard(owner)).total).toBe(0);
    expect(owner.permissions.has("inpatient.care")).toBe(false); // manages beds, does not read the record
  });

  it("one patient per bed and one bed per patient, also when two people act at once", async () => {
    const s = await setup();
    const [p1, p2] = [await patient(s.desk), await patient(s.desk)];
    const both = await Promise.allSettled([admitPatient(s.nurse, { mrn: p1.mrn, bedId: s.beds[0] }, META), admitPatient(s.doctor, { mrn: p2.mrn, bedId: s.beds[0] }, META)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(String((both.find((r) => r.status === "rejected") as PromiseRejectedResult).reason)).toContain("errors.bedTaken");
    const inside = both[0]!.status === "fulfilled" ? p1 : p2;
    await expect(admitPatient(s.nurse, { mrn: inside.mrn, bedId: s.beds[1] }, META)).rejects.toThrow("errors.alreadyAdmitted");
    await expect(setBed(s.nurse, s.beds[0]!, "REPAIR", META)).rejects.toThrow("errors.bedTaken");
    await setBed(s.nurse, s.beds[1]!, "REPAIR", META);
    await expect(admitPatient(s.nurse, { mrn: (inside === p1 ? p2 : p1).mrn, bedId: s.beds[1] }, META)).rejects.toThrow("errors.bedTaken");
    expect(await wardBoard(s.nurse)).toMatchObject({ total: 3, taken: 1, free: 1 });
    await expect(admitPatient(s.nurse, { mrn: "P-999999", bedId: s.freeBed }, META)).rejects.toThrow("errors.patientNotFound");
  });

  it("bills every night once, across a move, and at least one day", async () => {
    const s = await setup();
    const p = await patient(s.desk);
    const id = await admitPatient(s.nurse, { mrn: p.mrn, bedId: s.beds[0] }, META);
    await setStay(s.o, id, 3);
    // Two clicks at the same moment: three nights, billed once.
    const days = await Promise.all([billBedDays(s.nurse, id, META), billBedDays(s.nurse, id, META)]);
    expect(days.sort()).toEqual([0, 3]);
    expect(await owes(s.desk, p.id)).toBe(3n * s.service.priceMinor);

    await movePatient(s.nurse, id, s.freeBed, META); // the bed that is not billed
    expect((await wardBoard(s.nurse)).wards[0]!.beds[0]).toMatchObject({ state: "CLEANING", stay: null });
    await dischargePatient(s.doctor, id, { outcome: "RECOVERED", summary: "Sintetik" }, META);
    expect(await billBedDays(s.nurse, id, META)).toBe(0);
    expect(await owes(s.desk, p.id)).toBe(3n * s.service.priceMinor);
    await expect(dischargePatient(s.nurse, id, { outcome: "RECOVERED" }, META)).rejects.toThrow("errors.alreadyDischarged");

    const q = await patient(s.desk);
    const short = await admitPatient(s.nurse, { mrn: q.mrn.replace("P-", ""), bedId: s.beds[1] }, META);
    expect(await billBedDays(s.nurse, short, META)).toBe(0); // no night yet
    await dischargePatient(s.nurse, short, { outcome: "IMPROVED" }, META);
    expect(await billBedDays(s.nurse, short, META)).toBe(1);
  });

  it("gives the days back when the bill cannot be made", async () => {
    const s = await setup();
    const p = await patient(s.desk);
    const id = await admitPatient(s.nurse, { mrn: p.mrn, bedId: s.beds[0] }, META);
    await setStay(s.o, id, 2);
    await withAppContext({ tenantId: s.o.tenantId, userId: s.o.ctx.principal.user.id }, (tx) => tx.patient.update({ where: { id: p.id }, data: { status: "ARCHIVED" } }));
    await expect(billBedDays(s.nurse, id, META)).rejects.toThrow("errors.notFound");
    expect((await getAdmission(s.nurse, id, META))!.stays[0]).toMatchObject({ billedDays: 0, unbilled: 2 });
  });

  it("doctors order, nurses record each planned dose once; the owner sees no clinical text", async () => {
    const s = await setup();
    const p = await patient(s.desk);
    const id = await admitPatient(s.doctor, { mrn: p.mrn, bedId: s.beds[0], reason: "Sintetik sabab" }, META);
    await expect(addOrder(s.nurse, id, { medicine: "Sintetik dori", dose: "1 tab" }, META)).rejects.toThrow("errors.forbidden");
    await addOrder(s.doctor, id, { medicine: "Sintetik dori", dose: "1 tab", times: "8, 20:00", days: "5" }, META);
    await addRound(s.nurse, id, { temperature: "36,6", systolic: "120", diastolic: "80", pulse: "", text: "", plan: "" }, META);
    await expect(addRound(s.nurse, id, { temperature: "", text: "  " }, META)).rejects.toThrow();
    const today = todayIn("Asia/Tashkent");
    let a = (await getAdmission(s.nurse, id, META))!;
    const order = a.orders[0]!;
    expect(order.today.map((x) => x.time)).toEqual(["08:00", "20:00"]);
    expect(a.rounds[0]).toMatchObject({ temperature: "36.6", systolic: 120 });
    const dose = { orderId: order.id, dueOn: today, dueTime: "08:00", status: "GIVEN" };
    const twice = await Promise.allSettled([recordDose(s.nurse, dose, META), recordDose(s.doctor, { ...dose, status: "REFUSED" }, META)]);
    expect(twice.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await expect(recordDose(s.nurse, { ...dose, dueTime: "09:00" }, META)).rejects.toThrow("errors.invalidInput");
    await stopOrder(s.doctor, order.id, META);
    await expect(recordDose(s.nurse, { ...dose, dueTime: "20:00" }, META)).rejects.toThrow("errors.orderStopped");

    const owner = await clinicContext(s.o.ownerLogin, s.o.slug);
    a = (await getAdmission(owner, id, META))!;
    expect(a).toMatchObject({ reason: null, summary: null, rounds: [], orders: [] });
    await expect(addRound(owner, id, { text: "x" }, META)).rejects.toThrow("errors.forbidden");
  });

  it("stays inside the clinic, out of the platform's reach, and goes when the patient is deleted", async () => {
    const s = await setup();
    const other = await setup();
    const p = await patient(s.desk);
    const id = await admitPatient(s.doctor, { mrn: p.mrn, bedId: s.beds[0] }, META);
    await addOrder(s.doctor, id, { medicine: "Sintetik dori", dose: "1" }, META);
    expect(await getAdmission(other.doctor, id, META)).toBeNull();
    await expect(admitPatient(other.nurse, { mrn: "1", bedId: s.beds[1] }, META)).rejects.toThrow();
    await expect(movePatient(other.nurse, id, other.beds[0]!, META)).rejects.toThrow("errors.notFound");
    await expect(withPlatform((tx) => tx.admission.count())).rejects.toThrow();
    await deletePatient(s.o.ctx, p.id, { confirm: "on" }, META);
    expect(await getAdmission(s.doctor, id, META)).toBeNull();
    expect((await wardBoard(s.nurse)).taken).toBe(0);
  });

  it("reads times and nights", () => {
    expect(parseTimes("20.00 8, 14:30;8:00")).toEqual(["08:00", "14:30", "20:00"]);
    expect(parseTimes("")).toEqual([]);
    expect(parseTimes("25:00")).toBeNull();
    expect(parseTimes("abc")).toBeNull();
    expect(stayNights("2026-02-27", "2026-03-02")).toBe(3);
    expect(stayNights("2026-03-02", "2026-03-01")).toBe(0);
  });
});
