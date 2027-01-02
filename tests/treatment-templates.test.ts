import { beforeAll, describe, expect, it } from "vitest";
import { parseSchemeContent, parseSchemeLines, schemeLines } from "@/lib/rx-scheme";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { archiveTemplate, exportTemplates, listTemplates, readTemplateFile, saveTemplate } from "@/server/clinic/templates";
import { addPrescription, addPrescriptions, cancelPrescriptions } from "@/server/emr/prescriptions";
import { countMedicines } from "@/server/emr/medicines";
import { addAllergy, getEncounter, startVisit } from "@/server/emr/record";
import { saveVisitAsTemplate } from "@/server/emr/treatment-templates";
import { deskCheckIn } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// A diagnosis with its medicines, put on the sheet by one click (synthetic data).
const line = (drug: string, more: object = {}) => ({ drug, inn: "", dose: "1 tabletka", frequency: "kuniga 1 marta", route: "", durationDays: "30", times: "08:00", instructions: "", medicineId: "", ...more });

async function clinic() {
  const o = await clinicWithOwner(await platformActor());
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming" }, META);
  const login = uniq("t");
  await addStaffMember(o.ctx, { fullName: "Synthetic doctor", username: login, roleKeys: ["doctor", "receptionist", "cashier"], password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  const profileId = await saveDoctorProfile(o.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const doctor = await clinicContext(login, o.slug);
  const [branch] = await listBranches(o.ctx);
  const [service] = await listServices(o.ctx);
  const r = await deskCheckIn(doctor, { lastName: "Sintetik", firstName: "Shablon", birthDate: "1964", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id, serviceIds: [service!.id], payMode: "debt" }, META);
  if (!r.ok) throw new Error("duplicate");
  const enc = await startVisit(doctor, r.appointmentId, META);
  const active = async () => (await getEncounter(doctor, enc, META)).encounter.prescriptions.filter((p) => p.status === "ACTIVE").map((p) => p.drug);
  const patientId = (await getEncounter(doctor, enc, META)).encounter.patient.id;
  return { owner: o.ctx, doctor, enc, active, patientId };
}

describe("treatment templates", () => {
  let c: Awaited<ReturnType<typeof clinic>>;
  beforeAll(async () => {
    c = await clinic();
  });

  it("the route survives the text form; older templates still read", () => {
    const { items } = parseSchemeLines("Tivortin 100 ml |  | 1 | kuniga 1 marta |  | 5 |  | venaga");
    expect(items[0]!.route).toBe("venaga");
    expect(parseSchemeLines(schemeLines({ items })).items).toEqual(items);
    expect(parseSchemeContent('{"items":[]}')).toEqual({ items: [] });
  });

  it("holds the diagnosis, accompanying, complication, medicines and advice; goes through a file unchanged", async () => {
    const id = await saveTemplate(c.owner, null, { kind: "PRESCRIPTION", name: "Synthetic IHD", dxPrimary: "IHD, class 3", dxSecondary: "AH stage 3", dxComplication: "CHF", plan: "Diet\nECG", schemeText: "Bisoprolol 5 mg | | 1 tabletka | kuniga 1 marta" }, META);
    const row = (await listTemplates(c.owner)).find((x) => x.id === id)!;
    const content = { items: [{ drug: "Bisoprolol 5 mg", dose: "1 tabletka", frequency: "kuniga 1 marta" }], dxPrimary: "IHD, class 3", dxSecondary: "AH stage 3", dxComplication: "CHF", plan: "Diet\nECG" };
    expect(parseSchemeContent(row.content)).toEqual(content);
    const file = readTemplateFile(JSON.stringify(await exportTemplates(c.owner, META)));
    expect(parseSchemeContent(file.ready.find((x) => x.name === "Synthetic IHD")!.content)).toEqual(content);
    // Neither a diagnosis nor a medicine: nothing to put on a sheet.
    await expect(saveTemplate(c.owner, null, { kind: "PRESCRIPTION", name: "Empty", schemeText: "", plan: "Diet" }, META)).rejects.toThrow();
  });

  it("a repeated click writes nothing twice; undo takes back only what the template wrote", async () => {
    await addPrescription(c.doctor, c.enc, line("Aspirin 100 mg"), META);
    const lines = [line("Bisoprolol 5 mg"), line("Rozuvastatin 10 mg")];
    const first = await addPrescriptions(c.doctor, c.enc, { lines, allergyOverride: false, skipExisting: true }, META);
    expect([first.count, first.others]).toEqual([2, 1]);
    const again = await addPrescriptions(c.doctor, c.enc, { lines, allergyOverride: false, skipExisting: true }, META);
    expect([again.count, again.ids]).toEqual([0, []]);
    expect(await c.active()).toHaveLength(3);
    expect(await cancelPrescriptions(c.doctor, first.ids, META)).toBe(2);
    expect(await cancelPrescriptions(c.doctor, first.ids, META)).toBe(0); // already taken back
    expect(await c.active()).toEqual(["Aspirin 100 mg"]);
  });

  it("a medicine ticked for the base goes there once, however often it is written", async () => {
    const boss = { ...c.doctor, permissions: new Set([...c.doctor.permissions, "medicines.manage" as const]) } as typeof c.doctor;
    const before = await countMedicines(c.owner);
    const write = async (drug: string, more = {}) => cancelPrescriptions(c.doctor, (await addPrescriptions(boss, c.enc, { lines: [line(drug, more)], allergyOverride: false }, META)).ids, META);
    await write("Sinteprol 5 mg", { saveToCatalog: true });
    await write("Синтепрол 5мг", { saveToCatalog: true });
    expect(await countMedicines(c.owner)).toBe(before + 1);
    // Without the tick the base stays as it is.
    await write("Sintefol 1 mg");
    expect(await countMedicines(c.owner)).toBe(before + 1);
  });

  it("an allergy stops all of the template's medicines until the doctor confirms", async () => {
    await addAllergy(c.doctor, c.patientId, { substance: "Klopidogrel", severity: "MODERATE" }, META);
    const lines = [line("Indapamid 1.5 mg"), line("Trombonet 75 mg", { inn: "klopidogrel" })];
    await expect(addPrescriptions(c.doctor, c.enc, { lines, allergyOverride: false, skipExisting: true }, META)).rejects.toThrow("errors.allergyConflict");
    expect(await c.active()).toEqual(["Aspirin 100 mg"]);
    const r = await addPrescriptions(c.doctor, c.enc, { lines, allergyOverride: true, skipExisting: true }, META);
    expect(r.allergyOverride).toBe(true);
    await cancelPrescriptions(c.doctor, r.ids, META);
  });

  it("the sheet saved as a template: diagnosis, this visit's medicines, bare advice lines; the same name is updated", async () => {
    // An ordinary doctor, without the clinic's settings.
    const boss = c.doctor;
    expect(boss.permissions.has("clinic.settings.manage")).toBe(false);
    const sheet = { dxPrimary: "IHD, class 2", dxSecondary: "", dxComplication: "", plan: "2. Diet\n3. ECG" };
    expect(await saveVisitAsTemplate(boss, c.enc, "Mine", sheet, META)).toBe("treatment");
    expect(await saveVisitAsTemplate(boss, c.enc, "Mine", { ...sheet, dxPrimary: "IHD, class 3" }, META)).toBe("treatment");
    const mine = (await listTemplates(c.owner)).filter((x) => x.name === "Mine");
    expect(mine).toHaveLength(1);
    expect(mine[0]!.specialty).toBe("cardiology");
    const got = parseSchemeContent(mine[0]!.content);
    expect([got.dxPrimary, got.plan, got.items.map((i) => i.drug)]).toEqual(["IHD, class 3", "Diet\nECG", ["Aspirin 100 mg"]]);
  });

  it("a doctor writes, changes and archives their own templates; the clinic's own they may only copy", async () => {
    const scheme = (name: string) => ({ kind: "PRESCRIPTION" as const, name, specialty: "", dxPrimary: "Synthetic", plan: "", schemeText: "Aspirin 100 mg | | 1 tabletka | kuniga 1 marta" });
    const mine = await saveTemplate(c.doctor, null, scheme("Own"), META);
    await saveTemplate(c.doctor, mine, scheme("Own, corrected"), META);
    const clinics = await saveTemplate(c.owner, null, scheme("Clinic's"), META);
    await expect(saveTemplate(c.doctor, clinics, scheme("Taken over"), META)).rejects.toThrow();
    await expect(archiveTemplate(c.doctor, clinics, META)).rejects.toThrow();
    await expect(saveTemplate(c.doctor, null, { kind: "DOCUMENT", name: "Paper", body: "x" }, META)).rejects.toThrow("errors.forbidden");
    // Another kind under the same id must not turn a treatment into something else.
    await expect(saveTemplate(c.doctor, mine, { kind: "NOTE", name: "Other", note: { complaints: "a", history: "", examination: "", assessment: "", plan: "" } }, META)).rejects.toThrow();
    // Whoever manages the clinic changes the doctor's too.
    await saveTemplate(c.owner, mine, scheme("Own, by the owner"), META);
    const names = (await listTemplates(c.doctor)).map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["Own, by the owner", "Clinic's"]));
    await archiveTemplate(c.doctor, mine, META);
    expect((await listTemplates(c.doctor)).some((x) => x.id === mine)).toBe(false);
  });
});
