import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addAdjustment, monthPayouts, myAdjustments, recordPayout, voidAdjustment } from "@/server/billing/payouts";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { setClinicModule } from "@/server/clinic/practice";
import { createService } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { finishEncounter, signNote, startVisit } from "@/server/emr/record";
import { removeConsumable, serviceConsumables, setConsumable } from "@/server/inventory/consumables";
import { createItem, getItem, receiveStock } from "@/server/inventory/inventory";
import { registerPatient } from "@/server/patients/patients";
import { todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Owner = Awaited<ReturnType<typeof clinicWithOwner>>;
const today = todayIn("Asia/Tashkent");

async function staff(o: Owner, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${uniq(roleKeys[0]!)}`, username: login, roleKeys, password: PASSWORD }, META);
  const id = (await listStaff(o.ctx)).members.find((m) => m.user.username === login)!.id;
  return { id, login, ctx: await clinicContext(login, o.slug) };
}

describe("what a service uses up", () => {
  it("is taken from stock once when the visit is finished; a shortage never holds the visit up", async () => {
    const actor = await platformActor();
    const o = await clinicWithOwner(actor);
    const [branch] = await listBranches(o.ctx);
    const pharmacist = (await staff(o, ["pharmacist"])).ctx;
    const doctor = await staff(o, ["doctor", "receptionist"]);
    const profileId = await saveDoctorProfile(o.ctx, doctor.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const item = async (qty: string) => {
      const id = await createItem(pharmacist, { code: uniq("C").replace(/[^A-Za-z0-9]/g, "").slice(0, 30), name: uniq("Synthetic gel"), strength: "", category: "SUPPLY", unit: "ampoule", minStock: "0" }, META).catch(() => createItem(pharmacist, { code: uniq("C").replace(/[^A-Za-z0-9]/g, "").slice(0, 30), name: uniq("Synthetic gel"), strength: "", category: "MEDICINE", unit: "ampoule", minStock: "0" }, META));
      await receiveStock(pharmacist, id, { branchId: branch!.id, lotNumber: "L1", expiresOn: "2031-01-01", quantity: qty, unitCost: "1000", supplierId: "" }, META);
      return id;
    };
    const left = async (id: string) => (await getItem(pharmacist, id))!.batches.reduce((s, b) => s + b.quantity, 0);
    const [gel, paper] = [await item("10"), await item("3")];
    const serviceId = await createService(o.ctx, { code: uniq("S").toUpperCase(), name: "Synthetic ultrasound", kind: "IMAGING", durationMinutes: 20, price: "100000", currency: "UZS" }, META);
    await setConsumable(o.ctx, serviceId, { itemId: gel, quantity: "1" }, META);
    await setConsumable(o.ctx, serviceId, { itemId: gel, quantity: "2" }, META); // changes the amount, no second line
    await setConsumable(o.ctx, serviceId, { itemId: paper, quantity: "2" }, META);
    expect((await serviceConsumables(o.ctx, serviceId))!.rows).toHaveLength(2);
    await expect(setConsumable(doctor.ctx, serviceId, { itemId: gel, quantity: "1" }, META)).rejects.toThrow("errors.forbidden");
    const other = await clinicWithOwner(actor);
    await expect(setConsumable(other.ctx, serviceId, { itemId: gel, quantity: "1" }, META)).rejects.toThrow("errors.notFound");

    const visit = async (ctx = doctor.ctx) => {
      const p = await registerPatient(ctx, { lastName: uniq("Sintetik"), firstName: "Sinov", birthDate: "1970", sex: "MALE" }, { confirmNotDuplicate: true }, META);
      if (!p.ok) throw new Error("patient");
      const enc = await startVisit(ctx, await registerWalkIn(ctx, { patientId: p.id, doctorProfileId: profileId, branchId: branch!.id, serviceId }, META), META);
      const note = await withAppContext({ tenantId: o.tenantId }, (tx) => tx.clinicalNote.findFirstOrThrow({ where: { encounterId: enc }, select: { id: true } }));
      await signNote(ctx, note.id, { complaints: "Synthetic", history: "", examination: "", assessment: "Synthetic", plan: "" }, META);
      await finishEncounter(ctx, enc, META);
      return enc;
    };
    const status = (id: string) => withAppContext({ tenantId: o.tenantId }, async (tx) => (await tx.encounter.findUniqueOrThrow({ where: { id }, select: { status: true } })).status);
    const first = await visit();
    expect([await left(gel), await left(paper)]).toEqual([8, 1]);
    await finishEncounter(doctor.ctx, first, META).catch(() => undefined); // a second press takes nothing more
    expect([await left(gel), await left(paper)]).toEqual([8, 1]);
    const second = await visit();
    expect([await left(gel), await left(paper)]).toEqual([6, 0]);
    expect(await status(second)).toBe(await status(first));
    const audits = await withAppContext({ tenantId: o.tenantId, userId: o.ctx.principal.user.id }, (tx) => tx.auditEvent.findMany({ where: { tenantId: o.tenantId, action: "inventory.consumed" }, orderBy: { createdAt: "asc" } }));
    expect(audits.map((a) => a.metadata)).toMatchObject([{ units: 4, short: 0 }, { units: 3, short: 1 }]);

    // Module off: nothing is taken and visits go on. List removed: the same.
    await setClinicModule(o.ctx, "inventory", false, META);
    await visit(await clinicContext(doctor.login, o.slug));
    await setClinicModule(o.ctx, "inventory", true, META);
    expect(await left(gel)).toBe(6);
    for (const r of (await serviceConsumables(o.ctx, serviceId))!.rows) await removeConsumable(o.ctx, serviceId, r.id, META);
    await visit();
    expect(await left(gel)).toBe(6);
  });
});

describe("bonuses and fines", () => {
  it("change what is left to pay, can be cancelled, and only the accountant writes them", async () => {
    const o = await clinicWithOwner(await platformActor());
    const month = today.slice(0, 7);
    const accountant = (await staff(o, ["accountant"])).ctx;
    const nurse = await staff(o, ["nurse"]);
    const doctor = await staff(o, ["doctor"]);
    await saveDoctorProfile(o.ctx, doctor.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const add = (staffId: string, kind: string, amount: string, reason = "Synthetic reason") => addAdjustment(accountant, { staffId, month, kind, amount, reason }, META);
    await add(nurse.id, "BONUS", "200000");
    const fine = await add(nurse.id, "FINE", "50000");
    await recordPayout(accountant, { staffId: nurse.id, month, amount: "100000", spentOn: today, branchId: "", description: "" }, META);
    let row = (await monthPayouts(accountant, month)).rows.find((r) => r.membershipId === nurse.id)!;
    expect(row).toMatchObject({ adjusted: 15000000n, paid: 10000000n, share: null, left: null });
    await voidAdjustment(accountant, fine, META);
    await expect(voidAdjustment(accountant, fine, META)).rejects.toThrow("errors.notFound");
    row = (await monthPayouts(accountant, month)).rows.find((r) => r.membershipId === nurse.id)!;
    expect(row.adjusted).toBe(20000000n);

    expect(await myAdjustments(nurse.ctx)).toMatchObject([{ kind: "BONUS", amountMinor: 20000000n, month }]);
    expect(await myAdjustments(doctor.ctx)).toEqual([]);
    await expect(addAdjustment(doctor.ctx, { staffId: doctor.id, month, kind: "BONUS", amount: "1", reason: "Synthetic" }, META)).rejects.toThrow("errors.forbidden");
    await expect(add(nurse.id, "BONUS", "0")).rejects.toThrow("errors.invalidAmount");
    await expect(add(nurse.id, "BONUS", "1000", "")).rejects.toThrow();
    const other = await clinicWithOwner(await platformActor());
    await expect(add(other.ctx.membershipId, "BONUS", "1000")).rejects.toThrow("errors.notFound");
  });
});
