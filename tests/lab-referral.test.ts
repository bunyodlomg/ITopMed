import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { getLabReferral, labReferralForPrint, labReferralsToday, saveLabReferral } from "@/server/emr/lab-referral";
import { finishEncounter, signNote, startVisit } from "@/server/emr/record";
import { withAppContext } from "@/server/db";
import { registerPatient } from "@/server/patients/patients";
import { LAB_CATALOG, labCatalogKeys, labItemName } from "@/lib/lab-catalog";
import { inScript, paperLocale, toUzCyrillic, toUzLatin } from "@/lib/uz-script";
import messagesLatn from "../messages/uz-Latn.json";
import messagesRu from "../messages/ru.json";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { login, membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

describe("lab blank and referral", () => {
  it("every test of the blank has a name in every language", () => {
    const keys = labCatalogKeys();
    expect(keys.length).toBeGreaterThan(150);
    expect(new Set(keys).size).toBe(keys.length);
    const tr = (m: Record<string, unknown>) => (k: string) => k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], m) as string;
    for (const g of LAB_CATALOG) expect(tr(messagesRu)(`labCatalog.groups.${g.group}`)).toBeTruthy();
    expect(labItemName("toxo.igm", tr(messagesLatn))).toBe("Toxoplasma gondii IgM");
    expect(labItemName("cbc", tr(messagesRu))).toBe("Общий анализ крови (27 показателей)");
  });

  it("one script per paper: Uzbek names follow the blank's script", () => {
    expect(toUzCyrillic("Sinovov Uchinchi")).toBe("Синовов Учинчи");
    expect(toUzCyrillic("Yo'ldoshev Shoxruh G'ofurovich")).toBe("Йўлдошев Шохруҳ Ғофурович");
    expect(toUzCyrillic("Ergash, TSH, IgG")).toBe("Эргаш, TSH, IgG"); // abbreviations stay
    expect(toUzLatin("Қўрғонтепа, Ёрқин")).toBe("Qoʻrgʻontepa, Yorqin");
    expect(paperLocale("uz-Latn", "Умумий аҳволи қониқарли")).toBe("uz-Cyrl");
    expect(paperLocale("uz-Cyrl", "Umumiy ahvoli qoniqarli")).toBe("uz-Latn");
    expect(paperLocale("ru", "Умумий аҳволи")).toBe("ru");
    // Placeholder names do not count as Latin text of the blank.
    expect(paperLocale("uz-Latn", "Бемор: {{patient.fullName}}, {{patient.birthDate}} Сана: {{visit.date}}\nТашхис: {{diagnoses.primary}}")).toBe("uz-Cyrl");
    expect(inScript("ru", "Sinovov")).toBe("Sinovov");
  });

  it("the treating doctor ticks tests while the visit is open; unknown keys dropped; others refused; printable", async () => {
    const a = await clinicWithOwner(await platformActor());
    const [branch] = await listBranches(a.ctx);
    const reception = await staff(a, ["receptionist"]);
    const doctor = await staff(a, ["doctor"]);
    const profileId = await saveDoctorProfile(a.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const p = await registerPatient(reception.ctx, { lastName: "Sintetik", firstName: "Tahlil", birthDate: "1980", sex: "FEMALE", phone: "+998901112233" }, { confirmNotDuplicate: true }, META);
    if (!p.ok) throw new Error("patient");
    const appt = await registerWalkIn(reception.ctx, { patientId: p.id, doctorProfileId: profileId, branchId: branch!.id }, META);
    const enc = await startVisit(doctor.ctx, appt, META);

    expect(await saveLabReferral(doctor.ctx, enc, { items: ["cbc", "toxo.igm", "toxo.igm", "nonsense", "<script>"], note: "Synthetic extra test" }, META)).toBe(2);
    expect((await getLabReferral(doctor.ctx, enc))?.items).toEqual(["cbc", "toxo.igm"]);
    // Changed again (one row per visit).
    await saveLabReferral(doctor.ctx, enc, { items: ["cbc", "tsh", "alt"], note: "" }, META);
    expect((await getLabReferral(doctor.ctx, enc))?.items).toEqual(["cbc", "tsh", "alt"]);

    // Another doctor and the desk cannot change it.
    const other = await staff(a, ["doctor"]);
    await saveDoctorProfile(a.ctx, other.membershipId, { specialty: "therapy", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    await expect(saveLabReferral(other.ctx, enc, { items: ["cbc"] }, META)).rejects.toThrow();
    await expect(saveLabReferral(reception.ctx, enc, { items: ["cbc"] }, META)).rejects.toThrow();

    const print = await labReferralForPrint(doctor.ctx, enc, META);
    expect(print.patient.phone).toBe("+998901112233");
    expect(print.referral.items).toEqual(["cbc", "tsh", "alt"]);

    // The laboratory sees today's referral and prints it (patient and tests only).
    const lab = await staff(a, ["lab_staff"]);
    const today = await labReferralsToday(lab.ctx);
    expect(today.map((r) => r.encounterId)).toContain(enc);
    expect((await labReferralForPrint(lab.ctx, enc, META)).referral.items).toEqual(["cbc", "tsh", "alt"]);
    await expect(labReferralsToday(reception.ctx)).rejects.toThrow();

    // Finished: read-only.
    const noteId = await withAppContext({ tenantId: a.ctx.tenant.id }, (tx) => tx.clinicalNote.findFirstOrThrow({ where: { encounterId: enc }, select: { id: true } }));
    await signNote(doctor.ctx, noteId.id, { complaints: "Synthetic", history: "", examination: "", assessment: "Synthetic", plan: "" }, META);
    await finishEncounter(doctor.ctx, enc, META);
    await expect(saveLabReferral(doctor.ctx, enc, { items: [] }, META)).rejects.toThrow("errors.encounterClosed");
    expect((await getLabReferral(doctor.ctx, enc))?.items).toEqual(["cbc", "tsh", "alt"]);
  });
});
