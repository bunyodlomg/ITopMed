import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { applyClinicExtras, clinicSpecSchema } from "../scripts/lib/create-clinic";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { saveTemplate } from "@/server/clinic/templates";
import { isAdminCtx, isDoctorCtx, modeHome, switchableModes } from "@/server/clinic/work-mode";
import { withAppContext } from "@/server/db";
import { addDiagnosticResult, diagnosticForPrint } from "@/server/emr/diagnostics";
import { getEncounter, noteHash, startVisit } from "@/server/emr/record";
import { previousVisitSheet, saveVisitSheet } from "@/server/emr/visit-sheet";
import { registerPatient } from "@/server/patients/patients";
import { renderReport } from "@/lib/diagnostic-template";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function clinicWithDoctors() {
  const o = await clinicWithOwner(await platformActor());
  const make = async (name: string) => {
    const login = uniq("doc");
    await addStaffMember(o.ctx, { fullName: name, username: login, roleKeys: ["doctor"], password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    const profileId = await saveDoctorProfile(o.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    return { ctx: await clinicContext(login, o.slug), profileId };
  };
  const doctor = await make("Synthetic Doctor");
  const other = await make("Synthetic Other");
  const recLogin = uniq("rec");
  await addStaffMember(o.ctx, { fullName: "Synthetic Reception", username: recLogin, roleKeys: ["receptionist"], password: PASSWORD }, META);
  const desk = await clinicContext(recLogin, o.slug);
  const [branch] = await listBranches(o.ctx);
  const visit = async (patientId: string, profileId = doctor.profileId) => {
    const appointmentId = await registerWalkIn(desk, { patientId, doctorProfileId: profileId, branchId: branch!.id, serviceId: "", adminNote: "" }, META);
    return { appointmentId, encounterId: await startVisit(profileId === doctor.profileId ? doctor.ctx : other.ctx, appointmentId, META) };
  };
  const patient = async (firstName: string) => {
    const r = await registerPatient(desk, { lastName: "Sintetik", firstName, birthDate: "1960", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!r.ok) throw new Error("duplicate");
    return r.id;
  };
  return { o, doctor, other, desk, visit, patient };
}

const sheet = (over: Record<string, string> = {}) => ({ complaints: "", history: "", examination: "", plan: "", dxPrimary: "", dxSecondary: "", dxComplication: "", nextVisitDate: "", ...over });

describe("the visit sheet (one paper, one save)", () => {
  it("saves the note and this visit's diagnoses from the text; removed lines are marked in error; finishing signs and closes", async () => {
    const c = await clinicWithDoctors();
    const pid = await c.patient("Varaq");
    const v = await c.visit(pid);

    // An earlier wording with a code: the same wording on the sheet gets that code.
    await withAppContext({ tenantId: c.o.ctx.tenant.id }, (tx) =>
      tx.diagnosis.create({ data: { id: crypto.randomUUID(), tenantId: c.o.ctx.tenant.id, patientId: pid, icd10Code: "I11.9", description: "Gipertoniya kasalligi II bosqich", recordedById: c.doctor.ctx.principal.user.id } }),
    );

    await saveVisitSheet(c.doctor.ctx, v.encounterId, sheet({ complaints: "Bosh og'rig'i", examination: "A/B 160/100", dxPrimary: "Gipertoniya kasalligi II bosqich\nYurak ishemik kasalligi", dxSecondary: "Qandli diabet 2-tur", plan: "Sintetik tavsiya" }), false, META);
    let e = (await getEncounter(c.doctor.ctx, v.encounterId, META)).encounter;
    const draft = e.notes.find((n) => n.status === "DRAFT")!;
    expect(draft).toMatchObject({ complaints: "Bosh og'rig'i", examination: "A/B 160/100", plan: "Sintetik tavsiya" });
    expect(draft.assessment).toBe("Gipertoniya kasalligi II bosqich\nYurak ishemik kasalligi\nQandli diabet 2-tur");
    expect(e.diagnoses.map((d) => [d.kind, d.description, d.icd10Code])).toEqual([
      ["PRIMARY", "Gipertoniya kasalligi II bosqich", "I11.9"],
      ["PRIMARY", "Yurak ishemik kasalligi", ""],
      ["SECONDARY", "Qandli diabet 2-tur", ""],
    ]);

    // Saved again with one line removed and the rest unchanged: no duplicates, the removed one is "in error".
    await saveVisitSheet(c.doctor.ctx, v.encounterId, sheet({ dxPrimary: "Gipertoniya kasalligi II bosqich", dxSecondary: "qandli DIABET 2-tur" }), false, META);
    e = (await getEncounter(c.doctor.ctx, v.encounterId, META)).encounter;
    expect(e.diagnoses.map((d) => d.description)).toEqual(["Gipertoniya kasalligi II bosqich", "Qandli diabet 2-tur"]);
    const all = await withAppContext({ tenantId: c.o.ctx.tenant.id }, (tx) => tx.diagnosis.findMany({ where: { encounterId: v.encounterId } }));
    expect(all.filter((d) => d.status === "ENTERED_IN_ERROR").map((d) => d.description)).toEqual(["Yurak ishemik kasalligi"]);

    // Another doctor cannot write this visit; a past next-visit date is refused.
    await expect(saveVisitSheet(c.other.ctx, v.encounterId, sheet({ dxPrimary: "X" }), false, META)).rejects.toThrow(/errors.(notYourPatient|noCareRelationship)/);
    await expect(saveVisitSheet(c.doctor.ctx, v.encounterId, sheet({ nextVisitDate: "2020-01-01" }), false, META)).rejects.toThrow("errors.nextVisitPast");
    // Finishing needs a diagnosis (or a saved study).
    await expect(saveVisitSheet(c.doctor.ctx, v.encounterId, sheet(), true, META)).rejects.toThrow("errors.assessmentRequired");

    await saveVisitSheet(c.doctor.ctx, v.encounterId, sheet({ complaints: "Bosh og'rig'i", dxPrimary: "Gipertoniya kasalligi II bosqich", plan: "Sintetik tavsiya", nextVisitDate: "2099-01-15" }), true, META);
    e = (await getEncounter(c.doctor.ctx, v.encounterId, META)).encounter;
    expect(e.status).toBe("CLOSED");
    expect(e.nextVisitDate?.toISOString().slice(0, 10)).toBe("2099-01-15");
    const signed = e.notes.find((n) => n.status === "SIGNED")!;
    expect(signed.contentHash).toBe(noteHash({ ...signed, signedAt: signed.signedAt!, signedById: signed.signedById! }));
    const appt = await withAppContext({ tenantId: c.o.ctx.tenant.id }, (tx) => tx.appointment.findUniqueOrThrow({ where: { id: v.appointmentId } }));
    expect(appt.status).toBe("COMPLETED");
    // A finished visit is not written again.
    await expect(saveVisitSheet(c.doctor.ctx, v.encounterId, sheet({ dxPrimary: "Y" }), false, META)).rejects.toThrow();

    // The next visit offers this one's sheet to copy.
    const v2 = await c.visit(pid);
    const e2 = (await getEncounter(c.doctor.ctx, v2.encounterId, META)).encounter;
    const prev = await previousVisitSheet(c.doctor.ctx, { id: e2.id, patientId: pid, startedAt: e2.startedAt });
    expect(prev).toMatchObject({ complaints: "Bosh og'rig'i", plan: "Sintetik tavsiya", dxPrimary: "Gipertoniya kasalligi II bosqich" });
  });

  it("a study-only visit (ultrasound, echo) finishes with its saved result; a freely edited report prints as written", async () => {
    const c = await clinicWithDoctors();
    const pid = await c.patient("Tekshiruv");
    const v = await c.visit(pid);
    const tplId = await saveTemplate(c.o.ctx, null, { kind: "DIAGNOSTIC", name: "УТТ: Синтетик", study: "ULTRASOUND", fieldsText: "liver | Жигар | мм | 100-150 |\ncontour | Контури |  |  | аниқ, текис", body: "Жигар ўлчами {{liver}} мм.\nКонтури {{contour}}." }, META);
    await expect(saveVisitSheet(c.doctor.ctx, v.encounterId, sheet(), true, META)).rejects.toThrow("errors.assessmentRequired");
    const free = "Жигар ўлчами 170 мм, катталашган.\nКонтури нотекис {{liver}}.";
    const id = await addDiagnosticResult(c.doctor.ctx, pid, { templateId: tplId, kind: "ULTRASOUND", title: "УТТ: Синтетик", conclusion: "Гепатомегалия.", f_liver: "170", f_contour: "нотекис", encounterId: v.encounterId, reportText: free }, META);
    const printed = await diagnosticForPrint(c.doctor.ctx, id, META);
    const snap = printed.result.templateSnapshot as { body: string };
    // Printed exactly as written; "{{" typed by hand is not a placeholder.
    expect(renderReport(snap.body, printed.result.data as Record<string, string>).text).toBe("Жигар ўлчами 170 мм, катталашган.\nКонтури нотекис { {liver}}.");
    expect(printed.result.data).toMatchObject({ liver: "170", contour: "нотекис" });
    await saveVisitSheet(c.doctor.ctx, v.encounterId, sheet(), true, META);
    expect((await getEncounter(c.doctor.ctx, v.encounterId, META)).encounter.status).toBe("CLOSED");
  });
});

describe("work modes", () => {
  it("the owner-doctor switches between Doctor and Admin; a doctor or a receptionist has one workplace", async () => {
    const c = await clinicWithDoctors();
    expect(isDoctorCtx(c.doctor.ctx)).toBe(true);
    expect(isAdminCtx(c.doctor.ctx)).toBe(false);
    expect(switchableModes(c.doctor.ctx)).toEqual([]);
    expect(isDoctorCtx(c.desk)).toBe(false);
    expect(isAdminCtx(c.desk)).toBe(false);
    // The owner is made a doctor too (as at Farhod MedServis).
    const docRole = await withAppContext({ tenantId: c.o.ctx.tenant.id }, (tx) => tx.role.findFirstOrThrow({ where: { tenantId: c.o.ctx.tenant.id, key: "doctor" }, select: { id: true } }));
    await withAppContext({ tenantId: c.o.ctx.tenant.id }, (tx) => tx.membershipRole.create({ data: { tenantId: c.o.ctx.tenant.id, membershipId: c.o.ctx.membershipId, roleId: docRole.id } }));
    const owner = await clinicContext(c.o.ownerLogin, c.o.slug);
    expect(switchableModes(owner)).toEqual(["doctor", "admin"]);
    expect(modeHome("x", "doctor")).toBe("/c/x/my-queue");
    expect(modeHome("x", "desk")).toBe("/c/x/desk");
    expect(modeHome("x", "cashier")).toBe("/c/x/checkout");
    expect(modeHome("x", "admin")).toBe("/c/x");
  });
});

describe("clinic spec: replaced templates", () => {
  it("archives a template the spec replaces only while the clinic has not changed it", async () => {
    const o = await clinicWithOwner(await platformActor());
    const content = JSON.stringify({ study: "ULTRASOUND", fields: [{ key: "x", label: "X" }], body: "{{x}}" });
    const sha = createHash("sha256").update(content, "utf8").digest("hex");
    const mk = (name: string, c: string) =>
      withAppContext({ tenantId: o.ctx.tenant.id }, (tx) => tx.clinicTemplate.create({ data: { id: crypto.randomUUID(), tenantId: o.ctx.tenant.id, kind: "DIAGNOSTIC", name, content: c, createdById: o.ctx.principal.user.id }, select: { id: true } }));
    const same = await mk("UTT: eski", content);
    const edited = await mk("UTT: tahrirlangan", content.replace("X", "Klinika o'zgartirgan"));
    const spec = clinicSpecSchema.parse({
      name: "Synthetic",
      slug: o.slug,
      practiceType: "MULTI_SPECIALTY",
      replacedTemplates: [
        { kind: "DIAGNOSTIC", name: "UTT: eski", contentSha256: sha },
        { kind: "DIAGNOSTIC", name: "UTT: tahrirlangan", contentSha256: sha },
      ],
    });
    const r = await applyClinicExtras(spec);
    expect(r.templatesReplaced).toBe(1);
    const rows = await withAppContext({ tenantId: o.ctx.tenant.id }, (tx) => tx.clinicTemplate.findMany({ where: { id: { in: [same.id, edited.id] } }, select: { id: true, archivedAt: true } }));
    expect(rows.find((x) => x.id === same.id)!.archivedAt).not.toBeNull();
    expect(rows.find((x) => x.id === edited.id)!.archivedAt).toBeNull();
    expect((await applyClinicExtras(spec)).templatesReplaced).toBe(0);
  });
});
