import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { firstFreeMinute, returnVisitOf } from "@/server/appointments/return-visit";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { withAppContext, type Tx } from "@/server/db";
import { setNextVisit, startVisit } from "@/server/emr/record";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { registerPatient } from "@/server/patients/patients";
import { deskCheckIn } from "@/server/reception/desk";
import { localToInstant, todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

describe("the first free time of the doctor's day", () => {
  it("is in the doctor's hours, after what is booked", () => {
    expect(firstFreeMinute([{ startMinute: 540, endMinute: 720 }], [], 20)).toBe(540);
    expect(firstFreeMinute([{ startMinute: 540, endMinute: 720 }], [{ from: 540, to: 560 }, { from: 560, to: 600 }], 20)).toBe(600);
    expect(firstFreeMinute([{ startMinute: 540, endMinute: 580 }], [{ from: 540, to: 580 }], 20)).toBeNull();
    // No hours set that day: the clinic's usual day (from 08:00).
    expect(firstFreeMinute([], [], 30)).toBe(480);
  });
});

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const login = uniq("doc");
  await addStaffMember(o.ctx, { fullName: "Synthetic Doctor", username: login, roleKeys: ["doctor"], password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  const profileId = await saveDoctorProfile(o.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const doctor = await clinicContext(login, o.slug);
  const recLogin = uniq("rec");
  await addStaffMember(o.ctx, { fullName: "Synthetic Reception", username: recLogin, roleKeys: ["receptionist"], password: PASSWORD }, META);
  const desk = await clinicContext(recLogin, o.slug);
  const [branch] = await listBranches(o.ctx);
  const patient = async (firstName: string) => {
    const r = await registerPatient(desk, { lastName: "Sintetik", firstName, birthDate: "1960", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!r.ok) throw new Error("duplicate");
    return r.id;
  };
  const visit = async (patientId: string) => {
    const appointmentId = await registerWalkIn(desk, { patientId, doctorProfileId: profileId, branchId: branch!.id, serviceId: "", adminNote: "" }, META);
    return startVisit(doctor, appointmentId, META);
  };
  const db = <T,>(fn: (tx: Tx) => Promise<T>) => withAppContext({ tenantId: o.ctx.tenant.id }, fn);
  return { o, doctor, desk, branch: branch!, profileId, patient, visit, db };
}

const sheet = (over: Record<string, string> = {}) => ({ complaints: "", history: "", examination: "", plan: "", dxPrimary: "", dxSecondary: "", dxComplication: "", nextVisitDate: "", ...over });

describe("the doctor's \"come back on …\" in the desk's queue", () => {
  it("books the first free time that day, moves it with the date, cancels it when cleared", async () => {
    const c = await setup();
    const tz = c.o.ctx.tenant.timezone;
    const e1 = await c.visit(await c.patient("Birinchi"));
    const e2 = await c.visit(await c.patient("Ikkinchi"));

    await saveVisitSheet(c.doctor, e1, sheet({ nextVisitDate: "2099-01-15" }), false, META);
    await saveVisitSheet(c.doctor, e2, sheet({ nextVisitDate: "2099-01-15" }), false, META);
    const booked = await c.db((tx) => tx.appointment.findMany({ where: { returnOfEncounterId: { in: [e1, e2] } }, orderBy: { startsAt: "asc" } }));
    expect(booked.map((a) => [a.returnOfEncounterId, a.status, a.source, a.startsAt.toISOString()])).toEqual([
      [e1, "BOOKED", "FOLLOW_UP", localToInstant("2099-01-15", 8 * 60, tz).toISOString()],
      [e2, "BOOKED", "FOLLOW_UP", localToInstant("2099-01-15", 8 * 60 + 20, tz).toISOString()],
    ]);
    expect(await c.db((tx) => returnVisitOf(tx, e2, tz))).toMatchObject({ date: "2099-01-15", turn: 2 });

    // Saved again with the same date: nothing new. Another date: the same booking moves.
    await saveVisitSheet(c.doctor, e1, sheet({ nextVisitDate: "2099-01-15", plan: "Sintetik" }), false, META);
    await setNextVisit(c.doctor, e1, { nextVisitDate: "2099-02-01" }, META);
    const moved = await c.db((tx) => tx.appointment.findMany({ where: { returnOfEncounterId: e1 } }));
    expect(moved).toHaveLength(1);
    expect([moved[0]!.id, moved[0]!.rescheduleCount, moved[0]!.startsAt.toISOString()]).toEqual([booked[0]!.id, 1, localToInstant("2099-02-01", 8 * 60, tz).toISOString()]);

    // Cleared: cancelled (the desk does not wait for the patient).
    await saveVisitSheet(c.doctor, e1, sheet(), false, META);
    expect((await c.db((tx) => tx.appointment.findUniqueOrThrow({ where: { id: booked[0]!.id } }))).status).toBe("CANCELLED");
    expect(await c.db((tx) => returnVisitOf(tx, e1, tz))).toBeNull();
  });

  it("the desk checks a booked patient in on the booking: one row in the queue, with a number", async () => {
    const c = await setup();
    const tz = c.o.ctx.tenant.timezone;
    const pid = await c.patient("Qaytgan");
    const today = todayIn(tz);
    const id = crypto.randomUUID();
    const startsAt = localToInstant(today, 23 * 60, tz);
    await c.db((tx) =>
      tx.appointment.create({ data: { id, tenantId: c.o.ctx.tenant.id, patientId: pid, doctorProfileId: c.profileId, branchId: c.branch.id, startsAt, endsAt: new Date(startsAt.getTime() + 20 * 60_000), source: "FOLLOW_UP", createdById: c.doctor.principal.user.id } }),
    );
    const r = await deskCheckIn(c.desk, { patientId: pid, doctorProfileId: c.profileId, branchId: c.branch.id, serviceIds: [], payMode: "debt" }, META);
    if (!r.ok) throw new Error("duplicate");
    expect(r.appointmentId).toBe(id);
    expect(r.queueNumber).toBe(1);
    const rows = await c.db((tx) => tx.appointment.findMany({ where: { patientId: pid } }));
    expect(rows.map((a) => a.status)).toEqual(["CHECKED_IN"]);
  });
});
