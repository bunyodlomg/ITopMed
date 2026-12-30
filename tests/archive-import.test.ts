import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { inClinic } from "@/server/clinic/context";
import { startVisit } from "@/server/emr/record";
import { previousVisitSheet } from "@/server/emr/visit-sheet";
import { importPaperBatch, patientPapers, readBatch } from "@/server/import/word";
import { registerPatient } from "@/server/patients/patients";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** A doctor's whole Word archive into patients' histories, in batches. Synthetic papers only. */
async function setup() {
  const a = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(a.ctx);
  const staff = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(a.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(a.ctx)).members.find((x) => x.user.username === login)!;
    const profileId = roleKeys.includes("doctor") ? await saveDoctorProfile(a.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META) : "";
    return { ctx: await clinicContext(login, a.slug), profileId };
  };
  return { a, branch: branch!, doctor: await staff(["doctor", "receptionist"]), colleague: await staff(["doctor"]), reception: await staff(["receptionist"]) };
}

const DAY = "Архив/2025-й/03.2025-й/14.03.2025-й";
const visit = (who: string, dx = "Синов ташхиси", date = "14.03.2025") => ["КАРДИОЛОГ КЎРУВИ", `Бемор: ${who} Сана: ${date}-й`, `Ташхис: ${dx}`, "Тавсия:", "1. Таб. Синовол 5мг", "Врач: С.Н Намунаев"];
const study = (who: string, date: string) => ["УТТ диагностика", "Қорин бўшлиғи умумий", `Бемор: ${who} Сана: ${date}-й`, "Жигар: меъёрда", "Хулоса: Синов хулосаси.", "Тавсия: Синов кўриги.", "Врач: С.Н Намунаев"];
const item = (name: string, lines: string[], folder = DAY) => ({ path: `${folder}/${name}.docx`, sha256: createHash("sha256").update(uniq("p") + name).digest("hex"), lines });

describe("Word archive import", () => {
  it("one person's papers meet in one record on the folder's day; the same batch twice adds nothing", async () => {
    const s = await setup();
    const papers = [
      item("Синовова Биринчи 1962-й кардиолог куруви", visit("Синовова Биринчи 1962-й", "Синов ташхиси", "10.01.2025")),
      item("Синовова Биринчи 1962-й умумий аёллар", study("Sinovova Birinchi 1962-й", "20.03.2025"), "Архив/2025-й/03.2025-й/20"),
      item("Синовова Биринчи 1970-й кардиолог куруви", visit("Синовова Биринчи 1970-й")),
    ];
    const out = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers }, META);
    expect(out.map((o) => o.status)).toEqual(["added", "added", "added"]);
    const ids = out.map((o) => ("patientId" in o ? o.patientId : ""));
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
    expect((await importPaperBatch(s.doctor.ctx, { createMissing: true, papers }, META)).every((o) => o.status === "duplicate")).toBe(true);

    const mine = await patientPapers(s.doctor.ctx, ids[0]!, META);
    expect(mine.patient).toMatchObject({ lastName: "Синовова", firstName: "Биринчи", birthYearOnly: true, sex: "FEMALE" });
    expect(mine.papers.map((p) => [p.paperDate.toISOString().slice(0, 10), p.title])).toEqual([["2025-03-20", "Қорин бўшлиғи умумий"], ["2025-03-14", "КАРДИОЛОГ КЎРУВИ"]]);
    // Record numbers run on, one each.
    const mrns = await inClinic(s.doctor.ctx, (tx) => tx.patient.findMany({ where: { tenantId: s.a.ctx.tenant.id }, select: { mrn: true }, orderBy: { mrn: "asc" } }));
    expect(mrns.map((m) => m.mrn)).toEqual(["P-000001", "P-000002"]);
    const next = await registerPatient(s.reception.ctx, { lastName: "Sinovov", firstName: "Keyingi", birthDate: "1980", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    expect(next).toMatchObject({ ok: true, mrn: "P-000003" });
  });

  it("a paper that names two different people is never guessed: the doctor decides", async () => {
    const s = await setup();
    const p = item("Намунаева Иккинчи 1980-й кардиолог куруви", visit("Синовова Биринчи 1962-й"));
    const [o] = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [p] }, META);
    expect(o).toEqual({ status: "mismatch", paper: { name: "Синовова Биринчи", birthYear: 1962 }, file: { name: "Намунаева Иккинчи", birthYear: 1980 } });
    const [d] = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [{ ...p, use: "file" }] }, META);
    if (d?.status !== "added") throw new Error("not added");
    expect((await patientPapers(s.doctor.ctx, d.patientId, META)).patient).toMatchObject({ lastName: "Намунаева", firstName: "Иккинчи" });

    const rest = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [item("кардиолог куруви", visit("-й")), item("Синовов Учинчи кардиолог куруви", ["Бемор:"]), item("x", [" "])] }, META);
    expect(rest.map((x) => x.status)).toEqual(["noName", "noBirthYear", "unreadable"]);
    expect((await importPaperBatch(s.doctor.ctx, { papers: [item("Номаълум Одам 1950-й кардиолог куруви", visit("Номаълум Одам 1950-й"))] }, META))[0]).toEqual({ status: "noPatient" });
  });

  it("only who may write records and register patients; the importing doctor opens the papers, a colleague and other clinics do not", async () => {
    const s = await setup();
    const papers = [item("Синовов Биринчи 1962-й кардиолог куруви", visit("Синовов Биринчи 1962-й"))];
    await expect(importPaperBatch(s.reception.ctx, { createMissing: true, papers }, META)).rejects.toThrow("errors.forbidden");
    await expect(importPaperBatch(s.colleague.ctx, { createMissing: true, papers }, META)).rejects.toThrow("errors.forbidden");
    const [o] = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers }, META);
    if (o?.status !== "added") throw new Error("not added");
    expect((await patientPapers(s.doctor.ctx, o.patientId, META)).papers).toHaveLength(1);
    await expect(patientPapers(s.colleague.ctx, o.patientId, META)).rejects.toThrow("errors.noCareRelationship");
    const other = await setup();
    await expect(patientPapers(other.doctor.ctx, o.patientId, META)).rejects.toThrow("errors.notFound");
    // The same file in another clinic is that clinic's own.
    expect((await importPaperBatch(other.doctor.ctx, { createMissing: true, papers }, META))[0]).toMatchObject({ status: "added", created: true });
  });

  it("the next visit carries the last visit paper, not a newer ultrasound report", async () => {
    const s = await setup();
    const [o] = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [
      item("Синовов Биринчи 1962-й кардиолог куруви", visit("Синовов Биринчи 1962-й", "Керакли ташхис")),
      item("Синовов Биринчи 1962-й умумий эркаклар", study("Синовов Биринчи 1962-й", "20.03.2025"), "Архив/2025-й/03.2025-й/20.03.2025-й"),
    ] }, META);
    if (o?.status !== "added") throw new Error("not added");
    const appt = await registerWalkIn(s.reception.ctx, { patientId: o.patientId, doctorProfileId: s.doctor.profileId, branchId: s.branch.id }, META);
    const enc = await startVisit(s.doctor.ctx, appt, META);
    expect(await previousVisitSheet(s.doctor.ctx, { id: enc, patientId: o.patientId, startedAt: new Date() })).toMatchObject({ dxPrimary: "Керакли ташхис", plan: "1. Таб. Синовол 5мг" });
  });

  it("a batch body is unpacked within limits; anything else is refused", async () => {
    expect(readBatch(gzipSync(JSON.stringify({ a: 1 })))).toEqual({ a: 1 });
    expect(() => readBatch(new TextEncoder().encode("{}"))).toThrow("errors.invalidInput");
    expect(() => readBatch(gzipSync(Buffer.alloc(30 * 1024 * 1024)))).toThrow("errors.invalidInput");
    const s = await setup();
    await expect(importPaperBatch(s.doctor.ctx, { papers: [] }, META)).rejects.toThrow("errors.invalidInput");
  });
});
