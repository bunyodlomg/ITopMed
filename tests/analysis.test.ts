import { describe, expect, it } from "vitest";
import { drugClasses } from "@/lib/drug-classes";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { saveTemplate } from "@/server/clinic/templates";
import { withAppContext } from "@/server/db";
import { clinicalAnalysis } from "@/server/emr/analysis";
import { addDiagnosticResult } from "@/server/emr/diagnostics";
import { addPrescription } from "@/server/emr/prescriptions";
import { startVisit } from "@/server/emr/record";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { registerPatient } from "@/server/patients/patients";
import { todayIn } from "@/server/scheduling/time";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

describe("drug groups for the statistics", () => {
  it("matches substances and trade names in Latin and Cyrillic; combinations count in both groups", () => {
    expect(drugClasses("Bisoprolol 5 mg")).toEqual(["betaBlocker"]);
    expect(drugClasses("Конкор 5 мг")).toEqual(["betaBlocker"]);
    expect(drugClasses("Trombonet 75 mg", "klopidogrel")).toEqual(["antiplatelet"]);
    expect(drugClasses("Ksarelto 20 mg")).toEqual(["anticoagulant"]);
    expect(drugClasses("Lozartan 50 mg + gidroxlorotiazid 12,5 mg")).toEqual(["arb", "diuretic"]);
    expect(drugClasses("Synthetic vitamin")).toEqual([]);
  });
});

describe("the doctor's analysis of entered and finished data", () => {
  it("counts own visits, diagnoses by ICD-10, medicine groups and study values; every number lists its patients; scope and audit", async () => {
    const o = await clinicWithOwner(await platformActor());
    const [branch] = await listBranches(o.ctx);
    const doctor = await staff(o, ["doctor"]);
    const other = await staff(o, ["doctor"]);
    const desk = await staff(o, ["receptionist"]);
    const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const otherProfile = await saveDoctorProfile(o.ctx, other.membershipId, { specialty: "neurology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const templateId = await saveTemplate(o.ctx, null, { kind: "DIAGNOSTIC", name: "Synthetic Exo", study: "ECHO", fieldsText: "ef | FV | % | 50-70 | \nedd | KDR | sm | 3,8-5,6 | ", body: "FV {{ef}}%, KDR {{edd}} sm.", conclusion: "" }, META);

    const patient = async (lastName: string) => {
      const r = await registerPatient(desk.ctx, { lastName, firstName: "Tahlil", birthDate: "1960", sex: "MALE" }, { confirmNotDuplicate: true }, META);
      if (!r.ok) throw new Error("duplicate");
      return r.id;
    };
    const visit = async (doc: typeof doctor, prof: string, pid: string) => startVisit(doc.ctx, await registerWalkIn(desk.ctx, { patientId: pid, doctorProfileId: prof, branchId: branch!.id, serviceId: "", adminNote: "" }, META), META);
    const sheet = (dxPrimary: string) => ({ complaints: "", history: "", examination: "", plan: "", dxPrimary, dxSecondary: "", dxComplication: "", nextVisitDate: "" });

    const a = await patient("SintetikA");
    const b = await patient("SintetikB");
    const c = await patient("SintetikC");
    // A: hypertension, beta-blocker, echo EF 45 (below the clinic's 50-70).
    const va = await visit(doctor, profileId, a);
    await addPrescription(doctor.ctx, va, { drug: "Bisoprolol 5 mg", dose: "1 tabletka", frequency: "kuniga 1 mahal" }, META);
    await addDiagnosticResult(doctor.ctx, a, { encounterId: va, kind: "ECHO", templateId, title: "Synthetic Exo", conclusion: "Synthetic", f_ef: "45", f_edd: "5,9" }, META);
    await saveVisitSheet(doctor.ctx, va, sheet("I10 Synthetic gipertoniya"), true, META);
    // B: hypertension, statin, echo EF 60.
    const vb = await visit(doctor, profileId, b);
    await addPrescription(doctor.ctx, vb, { drug: "Atorvastatin 20 mg", dose: "1 tabletka", frequency: "kuniga 1 mahal" }, META);
    await addDiagnosticResult(doctor.ctx, b, { encounterId: vb, kind: "ECHO", templateId, title: "Synthetic Exo", conclusion: "Synthetic", f_ef: "60", f_edd: "5,0" }, META);
    await saveVisitSheet(doctor.ctx, vb, sheet("I10 Synthetic gipertoniya"), true, META);
    // C: seen by the other doctor only.
    const vc = await visit(other, otherProfile, c);
    await saveVisitSheet(other.ctx, vc, sheet("G43 Synthetic migren"), true, META);

    const today = todayIn(o.ctx.tenant.timezone);
    const period = { from: today, to: today, scope: "mine" as const };
    const mine = await clinicalAnalysis(doctor.ctx, period, META);
    expect(mine.scope).toBe("mine");
    expect(mine.totals).toMatchObject({ visits: 2, patients: 2, newPatients: 2, returning: 0, studies: 2 });
    expect(mine.diagnoses.map((d) => d.patients)).toEqual([2]);
    expect(mine.drugGroups.map((g) => g.key).sort()).toEqual(["betaBlocker", "statin"]);
    const echo = mine.studies.find((s) => s.title === "Synthetic Exo")!;
    expect(echo.fields.find((f) => f.key === "ef")).toMatchObject({ n: 2, min: 45, max: 60, avg: 52.5, below: 1, above: 0, hasRange: true });
    expect(echo.fields.find((f) => f.key === "edd")).toMatchObject({ above: 1 });

    // Drill-downs: the patients behind each number.
    const code = mine.diagnoses[0]!.code;
    expect((await clinicalAnalysis(doctor.ctx, { ...period, dx: code }, META)).patients?.map((p) => p.id).sort()).toEqual([a, b].sort());
    expect((await clinicalAnalysis(doctor.ctx, { ...period, drug: "betaBlocker" }, META)).patients?.map((p) => p.id)).toEqual([a]);
    const lowEf = await clinicalAnalysis(doctor.ctx, { ...period, study: { group: echo.group, field: "ef", op: "lt", value: 50 } }, META);
    expect(lowEf.patients?.map((p) => [p.id, p.detail])).toEqual([[a, "45 %"]]);
    expect((await clinicalAnalysis(doctor.ctx, { ...period, study: { group: echo.group, field: "edd", op: "out" } }, META)).patients?.map((p) => p.id)).toEqual([a]);

    // A doctor cannot widen the scope; a head doctor (emr.read_all) sees the whole clinic; the owner
    // (administration) and the desk have no clinical access.
    expect((await clinicalAnalysis(doctor.ctx, { ...period, scope: "clinic" }, META)).scope).toBe("mine");
    const head = await staff(o, ["head_doctor"]);
    const clinic = await clinicalAnalysis(head.ctx, { ...period, scope: "clinic" }, META);
    expect(clinic).toMatchObject({ scope: "clinic", canClinic: true });
    expect(clinic.totals.patients).toBe(3);
    expect((await clinicalAnalysis(other.ctx, period, META)).totals.patients).toBe(1);
    await expect(clinicalAnalysis(desk.ctx, period, META)).rejects.toThrow("errors.forbidden");
    await expect(clinicalAnalysis(o.ctx, period, META)).rejects.toThrow("errors.forbidden");

    // Every view is audited, without clinical content.
    const audits = await withAppContext({ tenantId: o.ctx.tenant.id, userId: o.ctx.principal.user.id }, (tx) => tx.auditEvent.findMany({ where: { action: "emr.analysis_viewed", tenantId: o.ctx.tenant.id }, select: { metadata: true } }));
    expect(audits.length).toBeGreaterThanOrEqual(7);
    expect(JSON.stringify(audits)).not.toContain("gipertoniya");
  });
});
