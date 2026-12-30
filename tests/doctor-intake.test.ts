import { describe, expect, it } from "vitest";
import { addStaffMember, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile, setDoctorServices } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { deskCheckIn, todayMoney } from "@/server/reception/desk";
import { doctorIntake, firstTarget } from "@/server/reception/doctor-intake";
import { registerPatient } from "@/server/patients/patients";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi — 100 ming so'm\nEXO 120 ming som\nEKG 30 ming" }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const member = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
    return { login, membershipId: (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!.id };
  };
  const d = await member(["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, d.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const doctor = await clinicContext(d.login, o.slug);
  const visits = (patientId: string) =>
    withAppContext({ tenantId: doctor.tenant.id, userId: doctor.principal.user.id }, (tx) => tx.appointment.findMany({ where: { tenantId: doctor.tenant.id, patientId }, orderBy: { startsAt: "asc" }, select: { id: true, status: true, source: true, patientId: true } }));
  return { o, sid, member, doctor, profileId, visits };
}
const PERSON = { lastName: "Sintetik", firstName: "Bemor", birthDate: "1958", sex: "MALE" };

describe("the doctor receives a patient who came in past the desk", () => {
  it("registers them, opens the echo form, leaves the price as debt; a second press changes nothing", async () => {
    const { sid, doctor, visits, o } = await setup();
    const r = await doctorIntake(doctor, { ...PERSON, serviceIds: [sid("EXO")], payMode: "full" }, META);
    if (!r.ok) throw new Error("duplicate");
    expect(r.target).toBe("kind:ECHO");
    // Lent for this one step only: the doctor still cannot work the desk or register patients elsewhere.
    expect(doctor.permissions.has("queue.manage")).toBe(false);
    await expect(registerPatient(doctor, PERSON, { confirmNotDuplicate: true }, META)).rejects.toThrow("errors.forbidden");

    const patientId = (await withAppContext({ tenantId: doctor.tenant.id, userId: doctor.principal.user.id }, (tx) => tx.appointment.findUniqueOrThrow({ where: { id: r.appointmentId }, select: { patientId: true } }))).patientId;
    expect((await visits(patientId)).map((a) => a.status)).toEqual(["IN_PROGRESS"]);
    expect((await todayMoney(o.ctx, [patientId])).debt.get(patientId)).toBe(12_000_000n);

    const again = await doctorIntake(doctor, { patientId, serviceIds: [sid("EXO")] }, META);
    expect(again).toMatchObject({ ok: true, encounterId: r.encounterId, target: "kind:ECHO" });
    expect((await todayMoney(o.ctx, [patientId])).debt.get(patientId)).toBe(12_000_000n);

    // The same person typed as new: asked about, not written twice.
    expect(await doctorIntake(doctor, { ...PERSON, serviceIds: [] }, META)).toMatchObject({ ok: false, blocking: false });
  });

  it("a finished visit stays finished: the echo asked for later is a new visit of the same day", async () => {
    const { sid, doctor, visits, o } = await setup();
    const first = await doctorIntake(doctor, { ...PERSON, serviceIds: [sid("Kardiolog ko'ruvi")] }, META);
    if (!first.ok) throw new Error("duplicate");
    expect(first.target).toBe("visit");
    const db = { tenantId: doctor.tenant.id, userId: doctor.principal.user.id };
    const { patientId } = await withAppContext(db, async (tx) => {
      await tx.encounter.update({ where: { id: first.encounterId }, data: { status: "CLOSED", closedAt: new Date() } });
      return tx.appointment.update({ where: { id: first.appointmentId }, data: { status: "COMPLETED", completedAt: new Date() }, select: { patientId: true } });
    });
    const echo = await doctorIntake(doctor, { patientId, serviceIds: [sid("EXO")] }, META);
    if (!echo.ok) throw new Error("duplicate");
    expect(echo.encounterId).not.toBe(first.encounterId);
    expect(echo.target).toBe("kind:ECHO");
    expect((await visits(patientId)).map((a) => a.status)).toEqual(["COMPLETED", "IN_PROGRESS"]);
    expect((await todayMoney(o.ctx, [patientId])).debt.get(patientId)).toBe(22_000_000n);
    // Several services: the visit, where each is a button.
    expect(await firstTarget(doctor, echo.appointmentId, [sid("EXO"), sid("EKG")])).toBe("visit");
  });

  it("a patient the desk sent and billed goes on in the same visit, without a second charge", async () => {
    const { o, sid, member, doctor, profileId, visits } = await setup();
    const desk = await clinicContext((await member(["receptionist", "cashier"])).login, o.slug);
    const branchId = (await withAppContext({ tenantId: doctor.tenant.id, userId: doctor.principal.user.id }, (tx) => tx.branch.findFirstOrThrow({ where: { tenantId: doctor.tenant.id } }))).id;
    const sent = await deskCheckIn(desk, { ...PERSON, doctorProfileId: profileId, branchId, serviceIds: [sid("EXO")], payMode: "debt" }, META);
    if (!sent.ok) throw new Error("duplicate");
    const r = await doctorIntake(doctor, { patientId: sent.patientId, serviceIds: [sid("EXO"), sid("EKG")] }, META);
    expect(r).toMatchObject({ ok: true, appointmentId: sent.appointmentId });
    expect(await visits(sent.patientId)).toHaveLength(1);
    expect((await todayMoney(o.ctx, [sent.patientId])).debt.get(sent.patientId)).toBe(15_000_000n);
  });

  it("works for a study outside the doctor's own service list", async () => {
    const { o, sid, doctor, profileId } = await setup();
    await setDoctorServices(o.ctx, profileId, [sid("Kardiolog ko'ruvi")], META);
    expect(await doctorIntake(doctor, { ...PERSON, serviceIds: [sid("EXO")] }, META)).toMatchObject({ ok: true, target: "kind:ECHO" });
  });

  it("only a doctor, only in their own clinic", async () => {
    const { o, sid, member, doctor } = await setup();
    const desk = await clinicContext((await member(["receptionist"])).login, o.slug);
    await expect(doctorIntake(desk, { ...PERSON, serviceIds: [sid("EXO")] }, META)).rejects.toThrow("errors.forbidden");
    const other = await setup();
    const theirs = await registerPatient({ ...other.o.ctx, permissions: new Set([...other.o.ctx.permissions, "patients.create"]) }, PERSON, { confirmNotDuplicate: true }, META);
    if (!theirs.ok) throw new Error("duplicate");
    await expect(doctorIntake(doctor, { patientId: theirs.id, serviceIds: [] }, META)).rejects.toThrow("errors.notFound");
  });
});
