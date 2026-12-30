import { describe, expect, it } from "vitest";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { importPriceList } from "@/server/clinic/price-list";
import { myPaperOptions, paperOptionsOf, setMyPaperOption } from "@/server/clinic/paper-options";
import { createService, listServices } from "@/server/clinic/resources";
import { addStandardTemplates, listTemplates } from "@/server/clinic/templates";
import { documentForVisit, visitSummaryForPrint } from "@/server/emr/documents";
import { doctorLines, sectionLines } from "@/server/emr/doctor-lines";
import { getEncounter, signNote, startVisit } from "@/server/emr/record";
import { addAnalyte, collectSpecimen, createLabOrder, enterResults, getLabOrder, verifyResults } from "@/server/lab/lab";
import { deskCheckIn } from "@/server/reception/desk";
import { sentenceTail, suggestLines } from "@/lib/line-suggest";
import { labNorm } from "@/lib/lab-norm";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** The doctor's own paper choices, lab results on the visit paper, and the doctor's own wording offered again. Synthetic data only. */
async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys.join(" ")}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(o.ctx);
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming" }, META);
  const services = await listServices(o.ctx);
  const desk = await staff(o, ["receptionist", "cashier"]);
  const doctor = await staff(o, ["doctor"]);
  const other = await staff(o, ["doctor"]);
  const lab = await staff(o, ["lab_staff"]);
  const lab2 = await staff(o, ["lab_staff"]);
  const nurse = await staff(o, ["nurse"]);
  const profileId = await saveDoctorProfile(o.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const otherProfile = await saveDoctorProfile(o.ctx, other.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const visit = async (firstName: string) => {
    const r = await deskCheckIn(desk.ctx, { lastName: "Sintetik", firstName, birthDate: "1964", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id, serviceIds: [services[0]!.id], payMode: "debt" }, META);
    if (!r.ok) throw new Error("duplicate");
    return { ...r, encounterId: await startVisit(doctor.ctx, r.appointmentId, META) };
  };
  return { o, desk, doctor, other, lab, lab2, nurse, profileId, otherProfile, visit };
}

describe("the doctor's own paper choices", () => {
  it("are on by default, switched only on the doctor's own profile, and audited", async () => {
    const s = await setup();
    expect(await myPaperOptions(s.doctor.ctx)).toMatchObject({ labs: true, oneSheet: true, autoConclusion: true, fullBlank: true, own: true });
    await setMyPaperOption(s.doctor.ctx, "labs", false, META);
    await setMyPaperOption(s.doctor.ctx, "autoConclusion", false, META);
    expect(await paperOptionsOf(s.doctor.ctx, s.profileId)).toEqual({ labs: false, oneSheet: true, autoConclusion: false, fullBlank: true, short: false });
    // A colleague's choices are untouched; an unknown choice, the desk and a person without a doctor profile are refused.
    expect(await paperOptionsOf(s.doctor.ctx, s.otherProfile)).toEqual({ labs: true, oneSheet: true, autoConclusion: true, fullBlank: true, short: false });
    await expect(setMyPaperOption(s.doctor.ctx, "price", true, META)).rejects.toThrow("errors.invalidInput");
    await expect(setMyPaperOption(s.desk.ctx, "labs", true, META)).rejects.toThrow("errors.forbidden");
    const nurseOnly = await staff(s.o, ["doctor"]);
    await expect(setMyPaperOption(nurseOnly.ctx, "labs", true, META)).rejects.toThrow("errors.noDoctorProfile");
  });

  it("the visit's verified lab results go on the visit paper and the summary, flagged; not when the doctor turned them off", async () => {
    const s = await setup();
    await addStandardTemplates(s.o.ctx, META);
    const [doc] = await listTemplates(s.o.ctx, { kind: "DOCUMENT" });
    const svc = await createService(s.o.ctx, { code: "HB9", name: "Synthetic blood count", kind: "LAB_TEST", durationMinutes: 10, price: "0", currency: "UZS" }, META);
    const hb = await addAnalyte(s.lab.ctx, svc, { name: "Hemoglobin", unit: "g/L", refLow: "120", refHigh: "160" }, META);
    const wbc = await addAnalyte(s.lab.ctx, svc, { name: "WBC", unit: "10^9/L", refLow: "4", refHigh: "9" }, META);
    const v = await s.visit("Tahlil");
    const { id } = await createLabOrder(s.doctor.ctx, v.encounterId, { serviceIds: [svc] }, META);

    // Not verified yet: nothing on the paper.
    expect((await documentForVisit(s.doctor.ctx, v.encounterId, doc!.id, META)).labResults).toEqual([]);
    await collectSpecimen(s.nurse.ctx, id, META);
    const item = (await getLabOrder(s.lab.ctx, id, META)).items[0]!;
    await enterResults(s.lab.ctx, id, { [`${item.id}:${hb}`]: "99.5", [`${item.id}:${wbc}`]: "6.20" }, META);
    await verifyResults(s.lab2.ctx, id, META);

    const d = await documentForVisit(s.doctor.ctx, v.encounterId, doc!.id, META);
    expect(d.labResults).toEqual([
      expect.objectContaining({ test: "Synthetic blood count", analyte: "Hemoglobin", value: "99.5", unit: "g/L", refLow: "120", refHigh: "160", flag: "LOW" }),
      expect.objectContaining({ analyte: "WBC", value: "6.2", flag: "NORMAL" }),
    ]);
    expect(d.labsOnPaper).toBe(true);
    expect((await visitSummaryForPrint(s.doctor.ctx, v.encounterId, META)).labResults).toHaveLength(2);
    // Another patient's visit that day never shows them.
    const w = await s.visit("Boshqa");
    expect((await documentForVisit(s.doctor.ctx, w.encounterId, doc!.id, META)).labResults).toEqual([]);

    await setMyPaperOption(s.doctor.ctx, "labs", false, META);
    const off = await documentForVisit(s.doctor.ctx, v.encounterId, doc!.id, META);
    expect(off).toMatchObject({ labResults: [], labsOnPaper: false, oneSheet: true });
  });

  it("what the doctor wrote in complaints, history and examination is offered again, line by line and sentence by sentence", async () => {
    const s = await setup();
    const v = await s.visit("Shikoyat");
    const note = (await getEncounter(s.doctor.ctx, v.encounterId, META)).encounter.notes[0]!;
    await signNote(s.doctor.ctx, note.id, { complaints: "Бош оғриғи, бош айланиши. Юрак уриб кетиши.", history: "Гипертония 5 йилдан бери.", examination: "Умумий аҳволи қониқарли.", assessment: "Synthetic", plan: "" }, META);
    const lines = await doctorLines(s.doctor.ctx);
    expect(lines.complaints.map((x) => x.text)).toEqual(expect.arrayContaining(["Бош оғриғи, бош айланиши. Юрак уриб кетиши.", "Бош оғриғи, бош айланиши.", "Юрак уриб кетиши."]));
    expect(lines.history.map((x) => x.text)).toEqual(["Гипертония 5 йилдан бери."]);
    expect(lines.examination.map((x) => x.text)).toEqual(["Умумий аҳволи қониқарли."]);
    // A colleague is never offered this doctor's patient's wording; the desk gets nothing.
    expect((await doctorLines(s.other.ctx)).complaints).toEqual([]);
    expect((await doctorLines(s.desk.ctx)).complaints).toEqual([]);
    // First letters, either script.
    expect(suggestLines(lines.complaints, "ю")).toContain("Юрак уриб кетиши.");
    expect(suggestLines(lines.complaints, "yurak")).toContain("Юрак уриб кетиши.");
  });

  it("pure helpers: sentences, the sentence being written, lab ranges", () => {
    expect(sectionLines("1. Бош оғриғи. Ҳансираш.\n\nКўнгил айниши")).toEqual(["Бош оғриғи. Ҳансираш.", "Бош оғриғи.", "Ҳансираш.", "Кўнгил айниши"]);
    expect(sentenceTail("Бош оғриғи. Юр")).toEqual({ text: "Юр", at: 12 });
    expect(sentenceTail("Бош оғриғи, бош айл")).toEqual({ text: "бош айл", at: 12 });
    expect(sentenceTail("Бош")).toBeNull();
    const dec = (v: string) => v.replace(/\./g, ",");
    expect(labNorm({ refLow: "3.9", refHigh: "5.5" }, dec)).toBe("3,9–5,5");
    expect(labNorm({ refLow: null, refHigh: "5" }, dec)).toBe("< 5");
    expect(labNorm({ refLow: "60", refHigh: null }, dec)).toBe("> 60");
    expect(labNorm({ refLow: null, refHigh: null }, dec)).toBe("—");
  });
});
