import { describe, expect, it } from "vitest";
import { addStaffMember, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { createService, listServices } from "@/server/clinic/resources";
import { listBranches } from "@/server/clinic/admin";
import { addAnalyte, collectSpecimen, createLabOrder, enterResults, getLabOrder, readyLabResults, verifyResults } from "@/server/lab/lab";
import { startVisit } from "@/server/emr/record";
import { deskCheckIn } from "@/server/reception/desk";
import { setClinicModule } from "@/server/clinic/practice";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { membershipId: m.id, login, ctx: await clinicContext(login, o.slug) };
}

/** A verified, abnormal lab result ordered by a doctor; returns the ids needed to assert. */
async function verifiedOrder(o: Awaited<ReturnType<typeof clinicWithOwner>>, profileId: string, doctorCtx: Awaited<ReturnType<typeof clinicContext>>, deskCtx: Awaited<ReturnType<typeof clinicContext>>, branchId: string, sid: (n: string) => string) {
  const lab1 = await staff(o, ["lab_staff"]);
  const lab2 = await staff(o, ["lab_staff"]);
  const nurse = await staff(o, ["nurse"]);
  const svc = await createService(o.ctx, { code: uniq("HB").slice(0, 10), name: uniq("Synthetic count"), kind: "LAB_TEST", durationMinutes: 10, price: "40000", currency: "UZS" }, META);
  const analyte = await addAnalyte(lab1.ctx, svc, { name: "Hemoglobin", unit: "g/L", refLow: "120", refHigh: "160" }, META);
  const r = await deskCheckIn(deskCtx, { lastName: "Sintetik", firstName: uniq("Tahlil"), birthDate: "1975", sex: "FEMALE", doctorProfileId: profileId, branchId, serviceIds: [sid("Kardiolog ko'ruvi")], payMode: "debt" }, META);
  if (!r.ok) throw new Error("duplicate");
  const enc = await startVisit(doctorCtx, r.appointmentId, META);
  const { id } = await createLabOrder(doctorCtx, enc, { serviceIds: [svc] }, META);
  await collectSpecimen(nurse.ctx, id, META);
  const item = (await getLabOrder(lab1.ctx, id, META)).items[0]!;
  await enterResults(lab1.ctx, id, { [`${item.id}:${analyte}`]: "99.5" }, META); // below 120 → LOW
  await verifyResults(lab2.ctx, id, META);
  return { orderId: id, patientId: r.patientId, encounterId: enc };
}

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming\nEKG 30 ming" }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((x) => x.name === n)!.id;
  const frontDesk = await staff(o, ["receptionist", "cashier"]);
  const doctor = await staff(o, ["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  return { o, branchId: branch!.id, sid, doctor, frontDesk, profileId };
}

describe("doctor's ready-results box", () => {
  it("lists the doctor's own verified orders, flags abnormal ones, and hides other doctors' orders", async () => {
    const s = await setup();
    const v = await verifiedOrder(s.o, s.profileId, s.doctor.ctx, s.frontDesk.ctx, s.branchId, s.sid);

    const ready = await readyLabResults(s.doctor.ctx, s.profileId);
    const row = ready.find((x) => x.id === v.orderId);
    expect(row).toBeTruthy();
    expect(row!.patient.id).toBe(v.patientId);
    expect(row!.encounterId).toBe(v.encounterId);
    expect(row!.abnormal).toBe(true); // 99.5 < 120 → LOW

    // A second doctor sees nothing of the first doctor's order.
    const doctor2 = await staff(s.o, ["doctor"]);
    const profile2 = await saveDoctorProfile(s.o.ctx, doctor2.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    expect((await readyLabResults(doctor2.ctx, profile2)).some((x) => x.id === v.orderId)).toBe(false);

    // Nothing older than the window and nothing un-verified leaks in (fresh clinic → exactly this one).
    expect(ready.map((x) => x.id)).toEqual([v.orderId]);
  });

  it("the clinic owner can turn the module off and on (it gates the box, not the data)", async () => {
    const s = await setup();
    // On by default for a fresh enterprise clinic.
    expect(s.doctor.ctx.modules.has("results_inbox")).toBe(true);

    await setClinicModule(s.o.ctx, "results_inbox", false, META);
    const off = await clinicContext(s.doctor.login, s.o.slug);
    expect(off.modules.has("results_inbox")).toBe(false);

    await setClinicModule(s.o.ctx, "results_inbox", true, META);
    const on = await clinicContext(s.doctor.login, s.o.slug);
    expect(on.modules.has("results_inbox")).toBe(true);
  });
});
