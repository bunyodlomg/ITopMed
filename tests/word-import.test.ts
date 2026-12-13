import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { startVisit } from "@/server/emr/record";
import { previousVisitSheet } from "@/server/emr/visit-sheet";
import { deleteImportedPaper, importWordPaper, listImportedPapers } from "@/server/import/word";
import { registerPatient } from "@/server/patients/patients";
import { synthDocx } from "./helpers/docx";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** Earlier Word papers into patients' histories, and carried onto the next visit sheet. Synthetic files only. */
async function setup() {
  const a = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(a.ctx);
  const staff = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(a.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(a.ctx)).members.find((x) => x.user.username === login)!;
    return { membershipId: m.id, ctx: await clinicContext(login, a.slug) };
  };
  const reception = await staff(["receptionist"]);
  const doctor = await staff(["doctor"]);
  const both = await staff(["doctor", "receptionist"]);
  const profileId = await saveDoctorProfile(a.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const patient = async (lastName: string, firstName: string, birthDate: string) => {
    const p = await registerPatient(reception.ctx, { lastName, firstName, birthDate, sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!p.ok) throw new Error("patient");
    return p.id;
  };
  return { a, reception, doctor, both, branch: branch!, profileId, patient };
}

const paper = (name: string, date: string, dx: string) =>
  synthDocx(["КАРДИОЛОГ КЎРУВИ", `Бемор: ${name} Сана: ${date}`, "Шикояти: Бош оғриғи", "Умумий аҳволи қониқарли.", `Ташхис: ${dx}`, "Тавсия:", "1. Таб. Бисопролол 5 мг 1 таб 1 маҳал 8:00да 1 ой."]);

describe("Word paper import", () => {
  it("matches the patient across scripts, keeps the paper's date, never adds the same file twice", async () => {
    const s = await setup();
    const pid = await s.patient("Sinovov", "Birinchi", "1962");
    const bytes = paper("Синовов Биринчи Намунович, 1962", "14.03.2025", "Гипертония II босқич");
    const r = await importWordPaper(s.doctor.ctx, { name: "Sinovov.docx" }, bytes, META);
    expect(r).toEqual({ status: "added", patientId: pid, date: "2025-03-14", created: false });
    expect(await importWordPaper(s.doctor.ctx, { name: "copy.docx" }, bytes, META)).toEqual({ status: "duplicate", patientId: pid });

    const list = await listImportedPapers(s.doctor.ctx, pid);
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe("КАРДИОЛОГ КЎРУВИ");
    expect(list[0]!.text).toContain("Бисопролол 5 мг");

    // Unknown, nameless, not a Word file, a different birth year.
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx" }, paper("Номаълум Одам, 1970", "01.01.2024", "—"), META)).toEqual({ status: "noPatient" });
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx" }, synthDocx(["Faqat matn"]), META)).toEqual({ status: "noName" });
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx" }, new TextEncoder().encode("plain"), META)).toEqual({ status: "unreadable" });
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx" }, paper("Синовов Биринчи, 1990", "01.02.2024", "—"), META)).toEqual({ status: "noPatient" });

    // Two patients with the same name and no year on the paper: the doctor adds it from the record.
    await s.patient("Sinovov", "Birinchi", "1975");
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx" }, synthDocx(["Бемор: Синовов Биринчи", "Ташхис: —"]), META)).toEqual({ status: "ambiguous" });
    expect(await importWordPaper(s.doctor.ctx, { name: "x.docx", patientId: pid }, synthDocx(["Бемор: Синовов Биринчи", "Ташхис: ЮИК"]), META)).toMatchObject({ status: "added", patientId: pid });
  });

  it("creates a missing patient only when asked and allowed", async () => {
    const s = await setup();
    const bytes = paper("Янгиев Иккинчи Учинчиевич, 1958", "02.11.2024", "ЮИК");
    expect(await importWordPaper(s.doctor.ctx, { name: "y.docx" }, bytes, META)).toEqual({ status: "noPatient" });
    // The doctor role does not register patients; the reception does not write records.
    await expect(importWordPaper(s.doctor.ctx, { name: "y.docx", createMissing: true }, bytes, META)).rejects.toThrow("errors.forbidden");
    await expect(importWordPaper(s.reception.ctx, { name: "y.docx" }, bytes, META)).rejects.toThrow("errors.forbidden");
    const r = await importWordPaper(s.both.ctx, { name: "y.docx", createMissing: true }, bytes, META);
    expect(r).toMatchObject({ status: "added", created: true, date: "2024-11-02" });
  });

  it("the newest imported paper is carried onto the next visit sheet; other clinics never see it", async () => {
    const s = await setup();
    const pid = await s.patient("Sinovov", "Birinchi", "1962");
    await importWordPaper(s.doctor.ctx, { name: "old.docx" }, paper("Синовов Биринчи, 1962", "10.01.2024", "Эски ташхис"), META);
    const r = await importWordPaper(s.doctor.ctx, { name: "new.docx" }, paper("Синовов Биринчи, 1962", "14.03.2025", "Гипертония II босқич"), META);
    const appt = await registerWalkIn(s.reception.ctx, { patientId: pid, doctorProfileId: s.profileId, branchId: s.branch.id }, META);
    const enc = await startVisit(s.doctor.ctx, appt, META);
    const prev = await previousVisitSheet(s.doctor.ctx, { id: enc, patientId: pid, startedAt: new Date() });
    expect(prev).toMatchObject({ encounterId: "", complaints: "Бош оғриғи", examination: "Умумий аҳволи қониқарли.", dxPrimary: "Гипертония II босқич" });
    expect(prev!.plan).toContain("Бисопролол 5 мг");

    const other = await setup();
    expect(await listImportedPapers(other.doctor.ctx, pid)).toEqual([]);
    const list = await listImportedPapers(s.doctor.ctx, pid);
    await expect(deleteImportedPaper(other.doctor.ctx, list[0]!.id, META)).rejects.toThrow("errors.notFound");
    await deleteImportedPaper(s.doctor.ctx, list[0]!.id, META);
    expect((await listImportedPapers(s.doctor.ctx, pid)).map((p) => p.paperDate.toISOString().slice(0, 4))).toEqual(["2024"]);
    expect(r.status).toBe("added");
  });
});
