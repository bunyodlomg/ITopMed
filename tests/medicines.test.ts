import { describe, expect, it } from "vitest";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { archiveMedicine, getMedicine, guessForm, listMedicines, medicineBase, medicinePhoto, mergeDuplicateMedicines, saveMedicine, searchMedicines, setMedicinePhoto } from "@/server/emr/medicines";
import { addPrescription, addPrescriptions } from "@/server/emr/prescriptions";
import { getEncounter, startVisit } from "@/server/emr/record";
import { deskCheckIn } from "@/server/reception/desk";
import { withAppContext } from "@/server/db";
import { duplicateMedicines, findMedicines, matchScore, medicineIdentity, medicineLabel, medicineQuickLine, medicineSearchKey, searchText, splitStrength, type MedicineOption } from "@/lib/medicines";
import { parseQuickLine, quickNameTyped } from "@/lib/rx-quick";
import { uuidv7 } from "@/server/security/crypto";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

// Smallest valid PNG (1x1) - synthetic test bytes.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
const PDF = new TextEncoder().encode("%PDF-1.4\n%synthetic\n");

describe("medicine search helpers", () => {
  it("Cyrillic and Latin spellings meet; strength is split off the name", () => {
    expect(searchText("Конкор")).toBe("konkor");
    expect(searchText("Бисопролол 5 мг")).toBe("bisoprolol 5 mg");
    expect(searchText("Ko'k choy")).toBe(searchText("Кўк чой"));
    expect(searchText("Xolesterin")).toBe(searchText("Holesterin"));
    expect(splitStrength("Bisoprolol 5 mg")).toEqual({ name: "Bisoprolol", strength: "5 mg" });
    expect(splitStrength("Trombonet 75mg")).toEqual({ name: "Trombonet", strength: "75mg" });
    expect(splitStrength("Amoksiklav 875/125 mg")).toEqual({ name: "Amoksiklav", strength: "875/125 mg" });
    expect(splitStrength("Validol")).toEqual({ name: "Validol", strength: null });
    const key = medicineSearchKey({ name: "Konkor", strength: "5 mg", inn: "bisoprolol", drugGroup: "Beta-blokator" });
    expect(matchScore("konk", { name: "Konkor", inn: "bisoprolol", key })).toBeGreaterThan(matchScore("bisop", { name: "Konkor", inn: "bisoprolol", key }));
    expect(matchScore("aspirin", { name: "Konkor", inn: "bisoprolol", key })).toBe(0);
    expect(guessForm("1 tabletka")).toBe("tablet");
    expect(guessForm("2 tomchi")).toBe("drops");
    expect(guessForm("5 ml")).toBe("other");
  });
});

const entry = (name: string, strength: string | null, x: Partial<MedicineOption> = {}): MedicineOption => ({ id: name + strength, name, strength, inn: null, form: "tablet", drugGroup: null, manufacturer: null, defaultDose: null, defaultFrequency: null, defaultRoute: null, defaultTimes: null, defaultDays: null, instructions: null, hasPhoto: false, usageCount: 0, ...x });

describe("one medicine, one entry", () => {
  it("knows the same medicine however it was written, and tells strengths, units and forms apart", () => {
    const id = (name: string, strength?: string) => medicineIdentity({ name, strength });
    expect(new Set([id("Конкор", "5 мг"), id("Konkor", "5mg"), id("konkor 5"), id("Таб. Конкор 5 мг")]).size).toBe(1);
    expect(id("Amlessa", "4 mg/10 mg")).toBe(id("Амлесса 4/10"));
    expect(id("Bisoprolol", "2,5 mg")).toBe(id("Bisoprolol", "2.5"));
    expect(new Set([id("Amlessa", "4/5 mg"), id("Amlessa", "4/10 mg"), id("Amlessa", "8/5 mg"), id("Amlessa", "8/10 mg")]).size).toBe(4);
    expect(id("Ketorol", "30 mg/ml")).not.toBe(id("Ketorol", "30 ml"));
    expect(id("Digoksin", "250 mkg")).not.toBe(id("Digoksin", "250 mg"));
    const labels = (l: MedicineOption[]) => duplicateMedicines(l).map((g) => g.map((m) => m.form));
    expect(labels([entry("Diklofenak", "75 mg"), entry("Диклофенак", "75 мг", { form: "injection" })])).toEqual([]);
    expect(labels([entry("Diklofenak", "75 mg"), entry("Диклофенак", "75 мг", { form: "other" })])).toEqual([["tablet", "other"]]);
  });

  it("offers every strength of a name, with or without spaces, and after a typing mistake", () => {
    const base = [entry("Amlodipin", "10 mg"), entry("Amlessa", "8/10 mg"), entry("Amlessa", "4/5 mg"), entry("Amlessa", "4/10 mg"), entry("Amlessa", "8/5 mg"), entry("Konkor", "2,5 mg", { inn: "bisoprolol" })];
    const find = (q: string) => findMedicines(base, q).map(medicineLabel);
    expect(find("амлес")).toEqual(["Amlessa 4/5 mg", "Amlessa 4/10 mg", "Amlessa 8/5 mg", "Amlessa 8/10 mg"]);
    expect(find("amlessiya")).toHaveLength(4);
    expect(find("amlessa 4/10")).toEqual(["Amlessa 4/10 mg"]);
    expect(find("konkor 2.5mg")).toEqual(["Konkor 2,5 mg"]);
    expect(find("bisopr")).toEqual(["Konkor 2,5 mg"]);
    expect(find("zzzz")).toEqual([]);
  });

  it("a base entry becomes a line the writing field reads as a medicine", () => {
    const read = (m: MedicineOption) => {
      const r = parseQuickLine(medicineQuickLine(m));
      return r?.kind === "rx" ? r.rx : null;
    };
    expect(read(entry("Amlessa", "4/10 mg"))).toMatchObject({ drug: "Amlessa 4/10 mg", tablet: true });
    expect(read(entry("Амлесса", "4/10 мг", { defaultDose: "1 таблетка", defaultTimes: "08:00, 20:00", defaultDays: 30 }))).toMatchObject({ drug: "Амлесса 4/10 мг", dose: "1 таблетка", times: "08:00, 20:00", durationDays: 30 });
    expect(read(entry("Omez", "20 mg", { form: "capsule" }))).toMatchObject({ drug: "Omez 20 mg", dose: "1 kaps" });
    expect(quickNameTyped("2. Таб. амлес")).toBe("амлес");
    expect(quickNameTyped("Конкор 2,5")).toBe("Конкор 2,5");
    expect(quickNameTyped("Таб. Конкор 5 мг 1 таб")).toBeNull();
    expect(quickNameTyped("Tivortin 100,0 venaga")).toBeNull();
    expect(quickNameTyped("Tuz va suvni kamroq ichish kerak")).toBeNull();
  });
});

describe("medicine catalog", () => {
  it("refuses a second entry in another spelling; old doubles are merged into one and nothing is lost", async () => {
    const o = await clinicWithOwner(await platformActor());
    const [branch] = await listBranches(o.ctx);
    const doctor = await staff(o, ["doctor"]);
    const desk = await staff(o, ["receptionist"]);
    const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const save = (name: string, strength: string, id: string | null = null, form = "tablet") => saveMedicine(doctor.ctx, id, { name, strength, form }, META);
    const konkor = await save("Konkor", "5 mg");
    for (const [n, s] of [["Конкор", "5 мг"], ["konkor", "5mg"], ["Konkor 5", ""]] as const) await expect(save(n, s)).rejects.toThrow("errors.medicineExists");
    const ten = await save("Konkor", "10 mg");
    await expect(save("Конкор", "5", ten)).rejects.toThrow("errors.medicineExists");
    await save("Konkor", "10 mg", ten);
    await save("Konkor", "5 mg/ml", null, "injection");

    // Doubles from before this check (written past the service).
    const old = [uuidv7(), uuidv7()];
    await withAppContext({ tenantId: o.ctx.tenant.id, userId: doctor.ctx.principal.user.id }, async (tx) => {
      const row = { tenantId: o.ctx.tenant.id, form: "tablet", createdById: doctor.ctx.principal.user.id };
      await tx.medicine.createMany({
        data: [
          { ...row, id: old[0]!, name: "Конкор", strength: "5 мг", inn: "bisoprolol", usageCount: 7, defaultDose: "1 tabletka", searchKey: "konkor 5 mg" },
          { ...row, id: old[1]!, name: "Konkor", strength: "5mg", manufacturer: "Synthetic", usageCount: 2, searchKey: "konkor 5mg" },
        ],
      });
    });
    const r = await deskCheckIn(desk.ctx, { lastName: "Sintetik", firstName: "Takror", birthDate: "1960", sex: "FEMALE", doctorProfileId: profileId, branchId: branch!.id }, META);
    if (!r.ok) throw new Error("duplicate");
    const enc = await startVisit(doctor.ctx, r.appointmentId, META);

    await expect(mergeDuplicateMedicines(desk.ctx, META)).rejects.toThrow("errors.forbidden");
    expect(await mergeDuplicateMedicines(doctor.ctx, META)).toBe(2);
    const left = await listMedicines(doctor.ctx);
    expect(left.map(medicineLabel).sort()).toEqual(["Konkor 10 mg", "Konkor 5 mg/ml", "Конкор 5 мг"]);
    expect(left.find((m) => m.id === old[0])).toMatchObject({ inn: "bisoprolol", manufacturer: "Synthetic", usageCount: 9, defaultDose: "1 tabletka" });
    expect(await mergeDuplicateMedicines(doctor.ctx, META)).toBe(0);
    expect(await listMedicines(doctor.ctx, { archived: true })).toHaveLength(2);
    await expect(archiveMedicine(doctor.ctx, konkor, true, META)).rejects.toThrow("errors.medicineExists");

    // An earlier prescription still names the entry that went: the new one is written, linked to the one that stayed.
    await addPrescriptions(doctor.ctx, enc, { lines: [{ drug: "Konkor 5 mg", dose: "1 tabletka", frequency: "kuniga 1 mahal", medicineId: konkor }], allergyOverride: false }, META);
    expect((await getEncounter(doctor.ctx, enc, META)).encounter.prescriptions.map((p) => p.medicineId)).toEqual([old[0]]);

    // The browser's copy of the base: this clinic's active entries only.
    expect(await medicineBase(doctor.ctx)).toHaveLength(3);
    await expect(medicineBase(desk.ctx)).rejects.toThrow("errors.forbidden");
    const other = await clinicWithOwner(await platformActor());
    expect(await medicineBase((await staff(other, ["doctor"])).ctx)).toEqual([]);
  });


  it("doctors write and search it (Latin, Cyrillic, INN, a typo); a prescription from it counts its use; typed ones can be kept", async () => {
    const o = await clinicWithOwner(await platformActor());
    const [branch] = await listBranches(o.ctx);
    const doctor = await staff(o, ["doctor"]);
    const desk = await staff(o, ["receptionist"]);
    const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);

    const konkor = await saveMedicine(doctor.ctx, null, { name: "Konkor", strength: "5 mg", inn: "bisoprolol", form: "tablet", drugGroup: "Beta-blokator", defaultDose: "1 tabletka", defaultFrequency: "kuniga 1 mahal ertalab", defaultTimes: "8:00", defaultDays: "30" }, META);
    await saveMedicine(doctor.ctx, null, { name: "Trombonet", strength: "75 mg", inn: "klopidogrel", form: "tablet" }, META);
    await saveMedicine(doctor.ctx, null, { name: "Kardiomagnil", strength: "75 mg", inn: "atsetilsalitsil kislota", form: "tablet" }, META);
    await expect(saveMedicine(doctor.ctx, null, { name: "konkor", strength: "5 MG", form: "tablet" }, META)).rejects.toThrow("errors.medicineExists");
    await expect(saveMedicine(doctor.ctx, null, { name: "Konkor", form: "tablet", defaultTimes: "25:00" }, META)).rejects.toThrow();
    expect((await getMedicine(doctor.ctx, konkor)).defaultTimes).toBe("08:00");

    const names = async (q: string) => (await searchMedicines(doctor.ctx, q)).map((m) => m.name);
    expect(await names("konk")).toEqual(["Konkor"]);
    expect(await names("конк")).toEqual(["Konkor"]);
    expect(await names("bisopr")).toEqual(["Konkor"]);
    expect(await names("beta")).toEqual(["Konkor"]);
    expect(await names("75")).toEqual(["Kardiomagnil", "Trombonet"]);
    expect(await names("trambonet")).toEqual(["Trombonet"]); // typo
    expect(await names("zzzz")).toEqual([]);

    // Not for staff who do not prescribe; another clinic never sees it.
    await expect(searchMedicines(desk.ctx, "konk")).rejects.toThrow("errors.forbidden");
    await expect(saveMedicine(desk.ctx, null, { name: "Synthetic", form: "tablet" }, META)).rejects.toThrow("errors.forbidden");
    const other = await clinicWithOwner(await platformActor());
    const otherDoctor = await staff(other, ["doctor"]);
    expect(await searchMedicines(otherDoctor.ctx, "konk")).toEqual([]);
    await expect(getMedicine(otherDoctor.ctx, konkor)).rejects.toThrow("errors.notFound");

    // Prescribing from the catalog counts the use (most used first in an empty search).
    const r = await deskCheckIn(desk.ctx, { lastName: "Sintetik", firstName: "Dori", birthDate: "1958", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id }, META);
    if (!r.ok) throw new Error("duplicate");
    const enc = await startVisit(doctor.ctx, r.appointmentId, META);
    await addPrescription(doctor.ctx, enc, { drug: "Konkor 5 mg", inn: "bisoprolol", dose: "1 tabletka", frequency: "kuniga 1 mahal", medicineId: konkor }, META);
    expect((await getMedicine(doctor.ctx, konkor)).usageCount).toBe(1);
    expect((await searchMedicines(doctor.ctx, ""))[0]!.name).toBe("Konkor");

    // A typed medicine kept in the catalog on request; without the request it is not.
    await addPrescription(doctor.ctx, enc, { drug: "Lorista 50 mg", inn: "losartan", dose: "1 tabletka", frequency: "kuniga 1 mahal", times: "20:00", saveToCatalog: true }, META);
    await addPrescription(doctor.ctx, enc, { drug: "Validol", dose: "1 tabletka", frequency: "kerak bo'lganda" }, META);
    const [lorista] = await searchMedicines(doctor.ctx, "lorista");
    expect(lorista).toMatchObject({ name: "Lorista", strength: "50 mg", inn: "losartan", form: "tablet", defaultTimes: "20:00", usageCount: 1 });
    expect(await names("validol")).toEqual([]);
    const rx = (await getEncounter(doctor.ctx, enc, META)).encounter.prescriptions;
    expect(rx.map((p) => [p.drug, Boolean(p.medicineId)])).toEqual([["Konkor 5 mg", true], ["Lorista 50 mg", true], ["Validol", false]]);
    // An unknown catalog id is refused (and nothing is written).
    await expect(addPrescription(doctor.ctx, enc, { drug: "Konkor 5 mg", dose: "1", frequency: "1", medicineId: "00000000-0000-7000-8000-000000000000" }, META)).rejects.toThrow("errors.notFound");

    // Archived: out of the search, back when restored.
    await archiveMedicine(doctor.ctx, konkor, false, META);
    expect(await names("konk")).toEqual([]);
    await archiveMedicine(doctor.ctx, konkor, true, META);
    expect(await names("konk")).toEqual(["Konkor"]);
  });

  it("photo: an image checked from its bytes, at most 2 MB; PDFs and other files refused", async () => {
    const o = await clinicWithOwner(await platformActor());
    const doctor = await staff(o, ["doctor"]);
    const pharmacist = await staff(o, ["pharmacist"]);
    const id = await saveMedicine(pharmacist.ctx, null, { name: "Synthetic Tabs", form: "tablet" }, META);
    await setMedicinePhoto(pharmacist.ctx, id, PNG, META);
    expect(await medicinePhoto(doctor.ctx, id)).toMatchObject({ mime: "image/png" });
    expect((await searchMedicines(doctor.ctx, "synthetic"))[0]!.hasPhoto).toBe(true);
    await expect(setMedicinePhoto(pharmacist.ctx, id, PDF, META)).rejects.toThrow("errors.photoType");
    await expect(setMedicinePhoto(pharmacist.ctx, id, new Uint8Array(2 * 1024 * 1024 + 1), META)).rejects.toThrow("errors.photoTooLarge");
    await expect(setMedicinePhoto(pharmacist.ctx, id, new TextEncoder().encode("not an image"), META)).rejects.toThrow("errors.photoType");
    await setMedicinePhoto(pharmacist.ctx, id, null, META);
    expect(await medicinePhoto(doctor.ctx, id)).toBeNull();
  });
});
