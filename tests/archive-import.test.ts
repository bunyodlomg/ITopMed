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
import { operationalReport } from "@/server/billing/reports";
import { clinicalAnalysis } from "@/server/emr/analysis";
import { patientStory } from "@/server/emr/story";
import { patientTimeline } from "@/server/emr/timeline";
import { baseFilter, listPatientBase, patientBaseFigures } from "@/server/patients/base";
import { listPatients, patientVisitSummaries } from "@/server/patients/overview";
import { registerPatient } from "@/server/patients/patients";
import { recallList } from "@/server/patients/recall";
import { todayIn } from "@/server/scheduling/time";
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

  it("a patient from the archive is not a newcomer anywhere: lists, reports, call-backs, the visit's history", async () => {
    const s = await setup();
    const year = new Date().getUTCFullYear() - 1;
    const day = `Архив/${year}-й/03.${year}-й/14.03.${year}-й`;
    const [o] = await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [item("Синовов Биринчи 1962-й кардиолог куруви", visit("Синовов Биринчи 1962-й", "Керакли ташхис", `14.03.${year}`), day)] }, META);
    if (o?.status !== "added") throw new Error("not added");
    const id = o.patientId;
    const fresh = await registerPatient(s.reception.ctx, { lastName: "Sinovov", firstName: "Yangi", birthDate: "1980", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!fresh.ok) throw new Error("not registered");
    const list = async (c: typeof s.doctor.ctx, f: Parameters<typeof listPatients>[1]) => (await listPatients(c, f)).map((p) => p.id);
    expect(await list(s.doctor.ctx, "mine")).toEqual([id]);
    expect(await list(s.colleague.ctx, "mine")).toEqual([]);
    expect(await list(s.reception.ctx, "new")).toEqual([fresh.id]);
    const today = todayIn(s.a.ctx.tenant.timezone);
    expect((await operationalReport(s.a.ctx, today, today)).newPatients).toBe(1);
    const recall = async (l: "no_visit" | "absent") => (await recallList(s.reception.ctx, l)).rows.map((r) => r.id);
    expect(await recall("no_visit")).toEqual([fresh.id]);
    expect(await recall("absent")).toEqual([]); // nobody to call without a phone
    await inClinic(s.reception.ctx, (tx) => tx.patient.update({ where: { id }, data: { phone: "+998900000001" }, select: { id: true } }));
    expect(await recall("absent")).toEqual([id]);
    expect((await patientVisitSummaries(s.reception.ctx, [id, fresh.id])).get(id)).toMatchObject({ visits: 0, papers: { count: 1 } });
    expect((await patientVisitSummaries(s.reception.ctx, [id, fresh.id])).get(fresh.id)!.papers).toBeNull();

    const appt = await registerWalkIn(s.reception.ctx, { patientId: id, doctorProfileId: s.doctor.profileId, branchId: s.branch.id }, META);
    const enc = await startVisit(s.doctor.ctx, appt, META);
    const past = await patientTimeline(s.doctor.ctx, id, META, { excludeEncounterId: enc });
    expect(past).toMatchObject({ visitCount: 0, paperCount: 1, papers: [{ title: "КАРДИОЛОГ КЎРУВИ", gist: "Керакли ташхис", text: "Ташхис: Керакли ташхис\nТавсия:\n1. Таб. Синовол 5мг" }] });
    expect((await clinicalAnalysis(s.doctor.ctx, { from: today, to: today, scope: "mine" }, META)).totals).toMatchObject({ patients: 1, newPatients: 0, returning: 1 });
  });

  it("everybody in one list with the base in figures; the record's first screen tells the whole path", async () => {
    const s = await setup();
    await importPaperBatch(s.doctor.ctx, { createMissing: true, papers: [
      item("Синовова Биринчи 1962-й кардиолог куруви", visit("Синовова Биринчи 1962-й", "Синов ташхиси")),
      item("Синовова Биринчи 1962-й умумий аёллар", study("Синовова Биринчи 1962-й", "14.03.2025")),
      item("Синовова Биринчи 1962-й кардиолог", visit("Синовова Биринчи 1962-й", "Кейинги ташхис", "20.03.2025"), "Архив/2025-й/03.2025-й/20.03.2025-й"),
    ] }, META);
    const fresh = await registerPatient(s.reception.ctx, { lastName: "Azizov", firstName: "Sinov", birthDate: "1995", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    const never = await registerPatient(s.reception.ctx, { lastName: "Botirov", firstName: "Sinov", birthDate: "2020", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!fresh.ok || !never.ok) throw new Error("not registered");
    await registerWalkIn(s.reception.ctx, { patientId: fresh.id, doctorProfileId: s.doctor.profileId, branchId: s.branch.id }, META);
    const list = async (sp: Record<string, string>) => (await listPatientBase(s.reception.ctx, baseFilter(sp))).rows.map((p) => p.id);
    const everybody = await list({});
    const old = everybody.find((id) => id !== fresh.id && id !== never.id)!;
    expect(everybody).toEqual([fresh.id, old, never.id]);
    expect(await list({ sort: "name" })).toEqual([fresh.id, never.id, old]);
    expect((await list({ sort: "often" }))[0]).toBe(old);
    expect(await list({ age: "0" })).toEqual([never.id]);
    expect(await list({ age: "60", sex: "MALE" })).toEqual([]);
    expect(await list({ seen: "month" })).toEqual([fresh.id]);
    expect((await list({ seen: "away" })).sort()).toEqual([old, never.id].sort());
    expect(await listPatientBase(s.reception.ctx, baseFilter({ page: "99" }))).toMatchObject({ total: 3, page: 1, pages: 1 });
    expect(baseFilter({ sort: "x'; --", sex: "x", age: "5", seen: "?", page: "-1" })).toEqual({ sort: "last", sex: undefined, age: undefined, seen: undefined, page: 1 });

    const f = await patientBaseFigures(s.reception.ctx);
    // Two papers of one day are one visit: the archive patient came on two days.
    expect(f).toMatchObject({ total: 3, month: { came: 1, first: 1 }, returning: 50 });
    expect(f.often).toEqual([{ key: "1", patients: 1 }, { key: "2", patients: 1 }, { key: "4", patients: 0 }, { key: "7", patients: 0 }]);
    expect(f.months).toHaveLength(12);
    expect(f.months.at(-1)).toMatchObject({ month: todayIn(s.a.ctx.tenant.timezone).slice(0, 7), visits: 1, first: 1 });
    expect(f.ages.reduce((n, a) => n + a.male + a.female + a.unknown, 0)).toBe(3);

    const story = await patientStory(s.doctor.ctx, old, META);
    expect(story.events.map((e) => e.kind)).toEqual(["paper", "paper", "paper"]);
    expect(story.events[0]).toMatchObject({ gist: "Кейинги ташхис" });
    expect(story.days).toEqual(["2025-03-20", "2025-03-14"]);
    expect(story.sheet?.dx).toEqual(["Кейинги ташхис"]);
    await expect(patientStory(s.colleague.ctx, old, META)).rejects.toThrow("errors.noCareRelationship");
    await expect(patientStory(s.reception.ctx, old, META)).rejects.toThrow("errors.forbidden");
    const other = await setup();
    expect((await patientBaseFigures(other.reception.ctx)).total).toBe(0);
    expect((await listPatientBase(other.reception.ctx, baseFilter({}))).total).toBe(0);
  });

  it("a batch body is unpacked within limits; anything else is refused", async () => {
    expect(readBatch(gzipSync(JSON.stringify({ a: 1 })))).toEqual({ a: 1 });
    expect(() => readBatch(new TextEncoder().encode("{}"))).toThrow("errors.invalidInput");
    expect(() => readBatch(gzipSync(Buffer.alloc(30 * 1024 * 1024)))).toThrow("errors.invalidInput");
    const s = await setup();
    await expect(importPaperBatch(s.doctor.ctx, { papers: [] }, META)).rejects.toThrow("errors.invalidInput");
  });
});
