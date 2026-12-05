import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { addDiagnosticResult } from "@/server/emr/diagnostics";
import { addPrescription } from "@/server/emr/prescriptions";
import { recordVitals, startVisit } from "@/server/emr/record";
import { lastMainDiagnoses, patientTimeline } from "@/server/emr/timeline";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { registerPatient } from "@/server/patients/patients";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

const sheet = (o: { dxPrimary: string; dxSecondary?: string }) => ({ complaints: "Synthetic complaint", history: "", examination: "Synthetic exam", plan: "Synthetic plan", dxPrimary: o.dxPrimary, dxSecondary: o.dxSecondary ?? "", dxComplication: "", nextVisitDate: "" });

describe("patient history beside the visit", () => {
  it("standing diagnoses, last medicines, pressure, studies compared with the previous one, earlier visits; record rules apply", async () => {
    const o = await clinicWithOwner(await platformActor());
    const [branch] = await listBranches(o.ctx);
    const doctor = await staff(o, ["doctor"]);
    const other = await staff(o, ["doctor"]);
    const desk = await staff(o, ["receptionist"]);
    const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    await saveDoctorProfile(o.ctx, other.membershipId, { specialty: "neurology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const reg = await registerPatient(desk.ctx, { lastName: "Sintetik", firstName: "Tarix", birthDate: "1958", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!reg.ok) throw new Error("duplicate");
    const pid = reg.id;
    const visit = async () => startVisit(doctor.ctx, await registerWalkIn(desk.ctx, { patientId: pid, doctorProfileId: profileId, branchId: branch!.id, serviceId: "", adminNote: "" }, META), META);

    // Visit 1: medicines, ECG and echo, "risk 3".
    const v1 = await visit();
    await recordVitals(doctor.ctx, pid, { SYSTOLIC_BP: "170", DIASTOLIC_BP: "100", WEIGHT: "95" }, META, { encounterId: v1 });
    await addPrescription(doctor.ctx, v1, { drug: "Synthetic Lozartan 50 mg", dose: "1 tabletka", frequency: "kuniga 1 mahal" }, META);
    await addDiagnosticResult(doctor.ctx, pid, { encounterId: v1, kind: "ECG", title: "EKG", conclusion: "Synthetic sinus", heartRate: "80", rhythm: "Sinus" }, META);
    await addDiagnosticResult(doctor.ctx, pid, { encounterId: v1, kind: "ECHO", title: "Exo", conclusion: "Synthetic EF 60", lvef: "60" }, META);
    await saveVisitSheet(doctor.ctx, v1, sheet({ dxPrimary: "Synthetic gipertoniya xavf 3" }), true, META);

    // Visit 2: no medicines, a new ECG, the diagnosis rewritten.
    const v2 = await visit();
    await addDiagnosticResult(doctor.ctx, pid, { encounterId: v2, kind: "ECG", title: "EKG", conclusion: "Synthetic sinus 70", heartRate: "70" }, META);
    await saveVisitSheet(doctor.ctx, v2, sheet({ dxPrimary: "Synthetic YuIK stenokardiya", dxSecondary: "Synthetic gipertoniya xavf 4" }), true, META);

    // Today's visit: the history leaves it out.
    const v3 = await visit();
    const h = await patientTimeline(doctor.ctx, pid, META, { excludeEncounterId: v3 });

    expect(h.visitCount).toBe(2);
    expect(h.visits.map((v) => v.id)).toEqual([v2, v1]);
    expect(h.visits[1]!.rx[0]!.drug).toBe("Synthetic Lozartan 50 mg");
    // The latest visit's picture first; the never-closed older wording kept, marked as not current.
    expect(h.activeDx[0]).toMatchObject({ text: "Synthetic YuIK stenokardiya", kind: "PRIMARY", current: true });
    expect(h.activeDx.find((d) => d.text === "Synthetic gipertoniya xavf 4")).toMatchObject({ current: true, kind: "SECONDARY" });
    expect(h.activeDx.find((d) => d.text === "Synthetic gipertoniya xavf 3")).toMatchObject({ current: false });
    // Medicines: the latest earlier visit that had any.
    expect(h.lastRx?.lines.map((l) => l.drug)).toEqual(["Synthetic Lozartan 50 mg"]);
    expect(h.vitals[0]).toMatchObject({ sys: 170, dia: 100, weight: 95 });
    // Studies newest first; each number with the previous one of the same kind.
    const ecg = h.studies.filter((s) => s.kind === "ECG");
    expect(ecg).toHaveLength(2);
    expect(ecg[0]!.values.find((v) => v.key === "heartRate")).toMatchObject({ value: 70, previous: 80 });
    expect(ecg[1]!.values.find((v) => v.key === "heartRate")).toMatchObject({ value: 80, previous: null });
    expect(h.studies.find((s) => s.kind === "ECHO")!.values.find((v) => v.key === "lvef")).toMatchObject({ value: 60, previous: null });

    // Medical-record rules: no care relationship, no history; the front desk has no clinical access.
    await expect(patientTimeline(other.ctx, pid, META)).rejects.toThrow("errors.noCareRelationship");
    await expect(patientTimeline(desk.ctx, pid, META)).rejects.toThrow("errors.forbidden");

    // The queue row: the main diagnosis of the latest visit that set one - for the doctor's own
    // patient of today only.
    expect((await lastMainDiagnoses(doctor.ctx, [pid])).get(pid)).toEqual(["Synthetic YuIK stenokardiya"]);
    expect((await lastMainDiagnoses(other.ctx, [pid])).size).toBe(0);
    expect((await lastMainDiagnoses(desk.ctx, [pid])).size).toBe(0);
  });
});
