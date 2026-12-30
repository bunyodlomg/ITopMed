import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { addAllergy, getEncounter, startVisit } from "@/server/emr/record";
import { addPrescriptions } from "@/server/emr/prescriptions";
import { daysToNextVisit, doctorTreatmentKnowledge, hideSuggestion, previousTreatment } from "@/server/emr/treatment-assist";
import { withAppContext } from "@/server/db";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { registerPatient } from "@/server/patients/patients";
import { addDays, instantToLocalDate } from "@/server/scheduling/time";
import { appendLines, buildKnowledge, dxKey, dxSimilarity, favoriteMeds, knowledgeFor, suggestedMeds, type RxLine } from "@/lib/treatment-assist";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

const rx = (drug: string, over: Partial<RxLine> = {}): RxLine => ({ drug, inn: "", dose: "1 tabletka", frequency: "kuniga 1 marta", route: "", durationDays: "30", times: "08:00", instructions: "", medicineId: "", ...over });

describe("auto-fill knowledge (pure)", () => {
  it("matches diagnosis wordings across spelling, script, ICD prefix and Uzbek endings", () => {
    expect(dxKey("I10 — Gipertoniya kasalligi")).toBe(dxKey("gipertoniya kasalligi"));
    expect(dxSimilarity(dxKey("Гипертония касаллиги II босқич"), dxKey("Gipertoniya kasalligi II bosqich"))).toBe(1);
    // The same disease without its stage still matches; a different disease sharing one word does not.
    expect(dxSimilarity(dxKey("Gipertoniya kasalligi"), dxKey("Gipertoniya kasalligi II bosqich"))).toBeGreaterThanOrEqual(0.6);
    expect(dxSimilarity(dxKey("Gipertoniya kasalligi"), dxKey("Yurak ishemik kasalligi"))).toBeLessThan(0.6);
    expect(dxSimilarity(dxKey("Qandli diabet"), dxKey("Gipertoniya kasalligi"))).toBe(0);
  });

  it("learns medicines (latest parameters), repeated recommendation lines only, and the usual next-visit interval", () => {
    const kb = buildKnowledge([
      { dx: ["Gipertoniya kasalligi II bosqich"], plan: "Tuzni cheklash\nBemor Aliyevga alohida izoh", nextDays: 30, meds: [rx("Amlodipin 5 mg", { dose: "½ tabletka" }), rx("Lozartan 50 mg")] },
      { dx: ["Gipertoniya kasalligi II bosqich"], plan: "- Tuzni cheklash", nextDays: 14, meds: [rx("Amlodipin 5 mg")] },
      { dx: ["Gipertoniya kasalligi II bosqich"], plan: "", nextDays: 30, meds: [rx("Amlodipin 5 mg")] },
      { dx: ["Qandli diabet 2-tur"], plan: "Parhez", nextDays: null, meds: [rx("Metformin 500 mg")] },
    ]);
    const h = kb[0]!;
    expect(h).toMatchObject({ dx: "Gipertoniya kasalligi II bosqich", uses: 3, nextDays: 30, planLines: ["Tuzni cheklash"] });
    expect(h.meds.map((m) => [m.drug, m.share, m.dose])).toEqual([
      ["Amlodipin 5 mg", 1, "½ tabletka"], // newest visit first: its dose is kept
      ["Lozartan 50 mg", 0.33, "1 tabletka"],
    ]);
    // A one-off line about one patient never comes back.
    expect(h.planLines.join(" ")).not.toContain("Aliyev");
    expect(kb[1]).toMatchObject({ dx: "Qandli diabet 2-tur", planLines: [], nextDays: null });

    const found = knowledgeFor("ГИПЕРТОНИЯ касаллиги II босқич\nnoma'lum", kb);
    expect(found.map((f) => f.dx)).toEqual(["Gipertoniya kasalligi II bosqich"]);
    expect(suggestedMeds(found, [{ drug: "amlodipin 5 MG" }]).map((m) => m.drug)).toEqual(["Lozartan 50 mg"]);
  });

  it("favorites need two uses; plan lines are appended once", () => {
    expect(favoriteMeds([{ meds: [rx("A"), rx("B")] }, { meds: [rx("A")] }]).map((m) => [m.drug, m.uses])).toEqual([["A", 2]]);
    expect(appendLines("Tuzni cheklash", ["tuzni cheklash", "Yurish"])).toBe("Tuzni cheklash\nYurish");
    expect(appendLines("", ["X"])).toBe("X");
  });
});

async function setup() {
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
  const visit = async (patientId: string) => {
    const appointmentId = await registerWalkIn(desk, { patientId, doctorProfileId: doctor.profileId, branchId: branch!.id, serviceId: "", adminNote: "" }, META);
    return startVisit(doctor.ctx, appointmentId, META);
  };
  const patient = async (firstName: string) => {
    const r = await registerPatient(desk, { lastName: "Sintetik", firstName, birthDate: "1960", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!r.ok) throw new Error("duplicate");
    return r.id;
  };
  return { o, doctor, other, visit, patient };
}

const sheet = (over: Record<string, string>) => ({ complaints: "", history: "", examination: "", plan: "", dxPrimary: "", dxSecondary: "", dxComplication: "", nextVisitDate: "", ...over });

describe("days to the next visit", () => {
  it("counts from the clinic's calendar day, also between midnight and 05:00 in Tashkent", () => {
    const next = new Date("2026-01-31T00:00:00Z");
    expect(daysToNextVisit(new Date("2025-12-31T19:05:00Z"), next, "Asia/Tashkent")).toBe(30);
    expect(daysToNextVisit(new Date("2026-01-01T18:59:00Z"), next, "Asia/Tashkent")).toBe(30);
  });
});

describe("quick treatment and the doctor's own knowledge (database)", () => {
  it("adds several medicines all or nothing, with the allergy screen; learns only from the doctor's own signed visits", async () => {
    const c = await setup();
    const today = instantToLocalDate(new Date(), c.doctor.ctx.tenant.timezone);
    const a = await c.patient("Birinchi");
    const v1 = await c.visit(a);

    const lines = [rx("Amlodipin 5 mg", { inn: "amlodipin" }), rx("Lozartan 50 mg", { times: "20:00" })];
    // One bad line: nothing is written.
    await expect(addPrescriptions(c.doctor.ctx, v1, { lines: [lines[0], { drug: "" }], allergyOverride: false }, META)).rejects.toThrow("errors.invalidInput");
    // Another doctor's visit is not theirs to prescribe in.
    await expect(addPrescriptions(c.other.ctx, v1, { lines, allergyOverride: false }, META)).rejects.toThrow(/errors\.(notYourPatient|noCareRelationship)/);
    expect((await addPrescriptions(c.doctor.ctx, v1, { lines, allergyOverride: false }, META)).count).toBe(2);
    let e = (await getEncounter(c.doctor.ctx, v1, META)).encounter;
    expect(e.prescriptions.map((p) => [p.drug, p.inn, p.times, p.durationDays])).toEqual([
      ["Amlodipin 5 mg", "amlodipin", "08:00", 30],
      ["Lozartan 50 mg", null, "20:00", 30],
    ]);
    await saveVisitSheet(c.doctor.ctx, v1, sheet({ dxPrimary: "Gipertoniya kasalligi II bosqich", plan: "Tuzni cheklash\nSintetik bir martalik izoh", nextVisitDate: addDays(today, 30) }), true, META);

    const b = await c.patient("Ikkinchi");
    const v2 = await c.visit(b);
    await addPrescriptions(c.doctor.ctx, v2, { lines: [lines[0]], allergyOverride: false }, META);
    await saveVisitSheet(c.doctor.ctx, v2, sheet({ dxPrimary: "gipertoniya kasalligi II bosqich", plan: "Tuzni cheklash" }), true, META);

    const k = await doctorTreatmentKnowledge(c.doctor.ctx);
    expect(k.kb).toHaveLength(1);
    expect(k.kb[0]).toMatchObject({ uses: 2, planLines: ["Tuzni cheklash"], nextDays: 30 });
    expect(k.kb[0]!.meds.map((m) => [m.drug, m.share])).toEqual([
      ["Amlodipin 5 mg", 1],
      ["Lozartan 50 mg", 0.5],
    ]);
    expect(k.favorites.map((f) => f.drug)).toEqual(["Amlodipin 5 mg"]);
    // Another doctor learns nothing from these visits.
    expect(await doctorTreatmentKnowledge(c.other.ctx)).toEqual({ kb: [], favorites: [] });

    // The patient comes back: their previous treatment is offered; an allergy needs the doctor's confirmation.
    const v3 = await c.visit(a);
    const at = (await getEncounter(c.doctor.ctx, v3, META)).encounter.startedAt;
    const prev = await previousTreatment(c.doctor.ctx, { id: v3, patientId: a, startedAt: at });
    expect(prev?.lines.map((l) => l.drug)).toEqual(["Amlodipin 5 mg", "Lozartan 50 mg"]);
    await addAllergy(c.doctor.ctx, a, { substance: "Amlodipin", severity: "MODERATE", reaction: "" }, META);
    await expect(addPrescriptions(c.doctor.ctx, v3, { lines: prev!.lines, allergyOverride: false }, META)).rejects.toThrow("errors.allergyConflict");
    expect(await addPrescriptions(c.doctor.ctx, v3, { lines: prev!.lines, allergyOverride: true }, META)).toMatchObject({ count: 2, allergyOverride: true });
    e = (await getEncounter(c.doctor.ctx, v3, META)).encounter;
    expect(e.prescriptions.map((p) => [p.drug, p.allergyOverride])).toEqual([
      ["Amlodipin 5 mg", true],
      ["Lozartan 50 mg", false],
    ]);

    // The number of days is optional (long-term treatment): saved without a duration.
    await addPrescriptions(c.doctor.ctx, v3, { lines: [rx("Atorvastatin 20 mg", { durationDays: "", times: "20:00", instructions: "doimiy qabul qilinadi" })], allergyOverride: false }, META);
    e = (await getEncounter(c.doctor.ctx, v3, META)).encounter;
    expect(e.prescriptions.find((p) => p.drug === "Atorvastatin 20 mg")).toMatchObject({ durationDays: null, instructions: "doimiy qabul qilinadi" });
  });

  it("a doctor takes a learned treatment or medicine off their own lists for good; nobody else's list changes", async () => {
    const c = await setup();
    for (const name of ["Uchinchi", "Tortinchi"]) {
      const v = await c.visit(await c.patient(name));
      await addPrescriptions(c.doctor.ctx, v, { lines: [rx("Bisoprolol 5 mg"), rx("Atorvastatin 20 mg")], allergyOverride: false }, META);
      await saveVisitSheet(c.doctor.ctx, v, sheet({ dxPrimary: "Yurak ishemik kasalligi", plan: "Yurish" }), true, META);
    }
    let k = await doctorTreatmentKnowledge(c.doctor.ctx);
    expect(k.kb.map((x) => x.dx)).toEqual(["Yurak ishemik kasalligi"]);
    expect(k.favorites.map((f) => f.drug).sort()).toEqual(["Atorvastatin 20 mg", "Bisoprolol 5 mg"]);

    // Bad input and a role without the right are refused.
    await expect(hideSuggestion(c.doctor.ctx, "patient", "x", META)).rejects.toThrow("errors.invalidInput");
    await expect(hideSuggestion(c.doctor.ctx, "medicine", "   ", META)).rejects.toThrow("errors.invalidInput");
    await expect(hideSuggestion(c.o.ctx, "medicine", "x", META)).rejects.toThrow("errors.forbidden"); // the clinic owner writes no records

    // Spelling and spacing do not matter; hiding twice is harmless.
    await hideSuggestion(c.doctor.ctx, "treatment", "  yurak  ISHEMIK kasalligi ", META);
    await hideSuggestion(c.doctor.ctx, "medicine", "bisoprolol 5 MG", META);
    await hideSuggestion(c.doctor.ctx, "medicine", "Bisoprolol 5 mg", META);
    k = await doctorTreatmentKnowledge(c.doctor.ctx);
    expect(k.kb).toEqual([]);
    expect(k.favorites.map((f) => f.drug)).toEqual(["Atorvastatin 20 mg"]);

    // Each doctor sees only their own hidden rows; the audit names the list, never the wording.
    const rows = (ctx: typeof c.doctor.ctx) => withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) => tx.hiddenSuggestion.findMany({ select: { kind: true, key: true } }));
    expect((await rows(c.doctor.ctx)).length).toBe(2);
    expect(await rows(c.other.ctx)).toEqual([]);
    const audits = await withAppContext({ tenantId: c.o.ctx.tenant.id, userId: c.o.ctx.principal.user.id }, (tx) => tx.auditEvent.findMany({ where: { tenantId: c.o.ctx.tenant.id, action: "assist.suggestion_hidden", actorId: c.doctor.ctx.principal.user.id }, select: { metadata: true } }));
    expect(audits.map((a) => a.metadata)).toEqual([{ kind: "treatment" }, { kind: "medicine" }]);
    expect(JSON.stringify(audits)).not.toMatch(/ishemik|bisoprolol/i);
  });
});
