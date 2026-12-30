import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { countLines, learnable, suggestLines } from "@/lib/line-suggest";
import { addDays, localToInstant, todayIn } from "@/server/scheduling/time";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { renderDocument, visitPaperParts } from "@/server/clinic/templates";
import { listServices } from "@/server/clinic/resources";
import { withAppContext, type Tx } from "@/server/db";
import { addPhrase, doctorLines, removePhrase } from "@/server/emr/doctor-lines";
import { deskPrintGate, prescriptionForPrint } from "@/server/emr/documents";
import { saveLabReferral } from "@/server/emr/lab-referral";
import { acceptPlan, declinePlannedService, planForVisit } from "@/server/emr/next-visit-plan";
import { addPrescription, changePrescription } from "@/server/emr/prescriptions";
import { finishEncounter, startVisit } from "@/server/emr/record";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { doctorContact, labNames, nextVisitText, type Tr } from "@/server/papers/visit-values";
import { addPatientFile, getPatientFile, listPatientFiles, removePatientFile } from "@/server/patients/files";
import { registerPatient } from "@/server/patients/patients";
import { chargeOrderedServices, deskCheckIn, todayMoney } from "@/server/reception/desk";
import { importPriceList } from "@/server/clinic/price-list";
import { deskSuggestions } from "@/server/reception/suggest";
import { uuidv7 } from "@/server/security/crypto";
import { handleBotUpdate, type TgUpdate } from "@/server/telegram/updates";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// What the doctor asked for on the video (docs/FARHOD-FIKRLARI-2026-12-10.md), end to end with synthetic data.

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1]);
const bot = vi.hoisted(() => ({ bytes: null as Uint8Array | null, calls: [] as { method: string; body: Record<string, unknown> }[] }));
vi.mock("@/server/notifications/telegram", async (original) => ({
  ...(await original<typeof import("@/server/notifications/telegram")>()),
  downloadBotFile: async () => bot.bytes,
  botCall: async (_t: string, method: string, body: Record<string, unknown>) => {
    bot.calls.push({ method, body });
    return true;
  },
}));

/** Moves a record into the past: the application's own role may not touch these columns. */
async function asOwner(sql: string, values: unknown[]) {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  await c.query(sql, values).finally(() => c.end());
}
const stamp = (d: Date) => d.toISOString().replace("Z", "");

async function setup() {
  const o = await clinicWithOwner(await platformActor());
  await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi — 100 ming so'm\nEXO 120 000\nEKG 30 000" }, META);
  const services = await listServices(o.ctx);
  const sid = (n: string) => services.find((s) => s.name === n)!.id;
  const person = async (roleKeys: string[]) => {
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    return { login, membershipId: m.id };
  };
  const d = await person(["doctor"]);
  const profileId = await saveDoctorProfile(o.ctx, d.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const doctor = await clinicContext(d.login, o.slug);
  const desk = await clinicContext((await person(["receptionist", "cashier"])).login, o.slug);
  const [branch] = await listBranches(o.ctx);
  const patient = async (firstName: string) => {
    const r = await registerPatient(desk, { lastName: "Sintetik", firstName, birthDate: "1960", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!r.ok) throw new Error("duplicate");
    return r.id;
  };
  const visit = async (patientId: string) => startVisit(doctor, await registerWalkIn(desk, { patientId, doctorProfileId: profileId, branchId: branch!.id, serviceId: "", adminNote: "" }, META), META);
  const db = <T,>(fn: (tx: Tx) => Promise<T>) => withAppContext({ tenantId: o.ctx.tenant.id, userId: o.ctx.principal.user.id }, fn);
  const tz = o.ctx.tenant.timezone;
  /** The plan as if it had been written some days ago (one made today is not for today). */
  const age = (encounterId: string, days = 10) => asOwner(`UPDATE "NextVisitPlan" SET "createdAt" = $2 WHERE "encounterId" = $1`, [encounterId, stamp(new Date(Date.now() - days * 86_400_000))]);
  return { o, doctor, person, desk, branch: branch!, profileId, patient, visit, db, sid, tz, age };
}
const sheet = (over: Record<string, unknown> = {}) => ({ complaints: "", history: "", examination: "", plan: "", dxPrimary: "", dxSecondary: "", dxComplication: "", nextVisitDate: "", ...over });

describe("suggestions from the doctor's own wording", () => {
  it("finds a line by two letters in either script, by initials, the most used first", () => {
    const pool = [{ text: "Юрак ишемик касаллиги", uses: 5 }, { text: "Юрак етишмовчилиги", uses: 9 }, { text: "Гипертония касаллиги", uses: 2 }];
    expect(suggestLines(pool, "юр")).toEqual(["Юрак етишмовчилиги", "Юрак ишемик касаллиги"]);
    expect(suggestLines(pool, "yurak ish")[0]).toBe("Юрак ишемик касаллиги");
    expect(suggestLines(pool, "юик")).toContain("Юрак ишемик касаллиги");
  });
  it("never learns a phone number or a date", () => {
    expect(learnable("Телефон +998 90 000 00 00")).toBe(false);
    expect(learnable("Қайта кўрик 12.05.2026")).toBe(false);
    expect(countLines(["Тузсиз парҳез", "тузсиз  парҳез", "ок"])).toEqual([{ text: "Тузсиз парҳез", uses: 2 }]);
  });
  it("keeps physiotherapy lines per doctor", async () => {
    const c = await setup();
    const id = await addPhrase(c.doctor, "physio", " Магнитотерапия,  10 сеанс ", META);
    expect((await doctorLines(c.doctor)).physio).toEqual([{ id, text: "Магнитотерапия, 10 сеанс" }]);
    const other = await c.person(["doctor"]);
    await saveDoctorProfile(c.o.ctx, other.membershipId, { specialty: "therapy", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
    const otherCtx = await clinicContext(other.login, c.o.slug);
    expect((await doctorLines(otherCtx)).physio).toEqual([]);
    await removePhrase(otherCtx, id, META).catch(() => undefined);
    expect((await doctorLines(c.doctor)).physio).toHaveLength(1);
    await removePhrase(c.doctor, id, META);
    expect((await doctorLines(c.doctor)).physio).toEqual([]);
    await expect(addPhrase(c.desk, "physio", "Synthetic", META)).rejects.toThrow("errors.forbidden");
  });
});

describe("the plan for the next visit", () => {
  it("comes ticked at the desk, is billed with the visit and is used once", async () => {
    const c = await setup();
    const p = await c.patient("Reja");
    const e = await c.visit(p);
    const services = [c.sid("EXO"), c.sid("EKG")];
    await saveVisitSheet(c.doctor, e, sheet({ nextPlan: { nextServices: services.join(","), nextLabs: "", nextNote: "Och qoringa" } }), false, META);
    expect((await deskSuggestions(c.desk, p)).plan).toBeNull(); // written today: not for today
    await c.age(e);
    expect((await deskSuggestions(c.desk, p)).plan).toMatchObject({ serviceIds: services, doctorProfileId: c.profileId });
    const r = await deskCheckIn(c.desk, { patientId: p, doctorProfileId: c.profileId, branchId: c.branch.id, serviceIds: services, payMode: "debt" }, META);
    if (!("appointmentId" in r)) throw new Error("check-in");
    expect((await deskSuggestions(c.desk, p)).plan).toBeNull();
    expect(await c.db((tx) => tx.nextVisitPlan.findUniqueOrThrow({ where: { encounterId: e } }))).toMatchObject({ status: "USED", usedAppointmentId: r.appointmentId });
  });

  it("the doctor adds it or takes a service off: the bill follows, paid money waits at the cash desk", async () => {
    const c = await setup();
    const p = await c.patient("Qaytgan");
    const e1 = await c.visit(p);
    await saveVisitSheet(c.doctor, e1, sheet({ nextPlan: { nextServices: [c.sid("EXO"), c.sid("EKG")].join(","), nextLabs: "", nextNote: "" }, dxPrimary: "Synthetic" }), true, META);
    await c.age(e1);
    const e2 = await c.visit(p);
    const enc = await c.db((tx) => tx.encounter.findUniqueOrThrow({ where: { id: e2 }, select: { id: true, patientId: true, appointmentId: true, doctorProfileId: true } }));
    expect(await planForVisit(c.doctor, enc as never)).toMatchObject({ open: true });
    await acceptPlan(c.doctor, e2, META);
    const owed = async () => (await todayMoney(c.desk, [p])).debt.get(p) ?? 0n;
    expect(await owed()).toBe(15_000_000n);
    await declinePlannedService(c.doctor, e2, c.sid("EXO"), META);
    expect(await owed()).toBe(3_000_000n);
    await c.db((tx) => tx.invoice.updateMany({ where: { patientId: p, status: "ISSUED" }, data: { paidMinor: 3_000_000n, status: "PAID" } }));
    await declinePlannedService(c.doctor, e2, c.sid("EKG"), META);
    expect((await todayMoney(c.desk, [p])).credit.get(p)).toBe(3_000_000n);
  });

  it("taking a service off never loses the rest of the bill: the others keep the price they were billed at", async () => {
    const c = await setup();
    const p = await c.patient("Narx");
    const e1 = await c.visit(p);
    await saveVisitSheet(c.doctor, e1, sheet({ nextPlan: { nextServices: [c.sid("EXO"), c.sid("EKG")].join(","), nextLabs: "", nextNote: "" }, dxPrimary: "Synthetic" }), true, META);
    await c.age(e1);
    const e2 = await c.visit(p);
    await acceptPlan(c.doctor, e2, META);
    const open = () => c.db((tx) => tx.invoice.findMany({ where: { patientId: p, status: { not: "VOID" } }, select: { id: true, totalMinor: true } }));
    const [bill] = await open();
    await asOwner(`UPDATE "Service" SET "priceMinor" = 4000000 WHERE "id" = $1`, [c.sid("EKG")]);
    await declinePlannedService(c.doctor, e2, c.sid("EXO"), META);
    expect(await open()).toEqual([{ id: bill!.id, totalMinor: 3_000_000n }]);
    const plan = await c.db((tx) => tx.nextVisitPlan.findUniqueOrThrow({ where: { encounterId: e1 }, select: { serviceIds: true } }));
    expect(plan.serviceIds).toEqual([c.sid("EKG")]);
  });
});

describe("medicines and papers", () => {
  it("changing a medicine keeps the old line cancelled and the new one active", async () => {
    const c = await setup();
    const e = await c.visit(await c.patient("Dori"));
    const line = { drug: "Sintetik 5 mg", inn: "", dose: "1 tabletka", frequency: "kuniga 1 mahal", route: "", durationDays: "10", times: "08:00", instructions: "", medicineId: "" };
    await addPrescription(c.doctor, e, line, META);
    const [old] = await c.db((tx) => tx.prescription.findMany({ where: { encounterId: e } }));
    await changePrescription(c.doctor, old!.id, { ...line, times: "09:30,21:30" }, META);
    const rows = await c.db((tx) => tx.prescription.findMany({ where: { encounterId: e }, orderBy: { createdAt: "asc" } }));
    expect(rows.map((r) => [r.status, r.times])).toEqual([["CANCELLED", "08:00"], ["ACTIVE", "09:30, 21:30"]]);
  });

  it("the visit paper names the tests to take and what to bring, though the clinic's blank has no place for them", async () => {
    const c = await setup();
    const e = await c.visit(await c.patient("Qogoz"));
    await saveLabReferral(c.doctor, e, { items: ["GLU"], note: "Sintetik tahlil" }, META).catch(() => saveLabReferral(c.doctor, e, { items: [], note: "Sintetik tahlil" }, META));
    await saveVisitSheet(c.doctor, e, sheet({ nextVisitDate: "2099-01-15", nextPlan: { nextServices: "", nextLabs: "", nextNote: "Och qoringa" } }), false, META);
    const d = await prescriptionForPrint(c.doctor, e, META);
    const t: Tr = (k) => k;
    expect(labNames(d, t)).toContain("Sintetik tahlil");
    expect(nextVisitText(d, t)).toBe("15.01.2099. Och qoringa");
    const blank = "{{note.complaints}}\n{{note.examination}}\n{{diagnoses.primary}}\nТавсия:\n{{prescriptions}}\n{{note.plan}}\n\nВрач: {{doctor.fullName}}";
    // The foot prints them itself, and the doctor's line to sign: the text keeps the diagnosis and the recommendations.
    const { body, sign } = visitPaperParts(blank);
    expect(renderDocument(body, { treatment: "1. Dori" })).toBe("Тавсия:\n1. Dori");
    expect(sign).toBe("Врач: {{doctor.fullName}}");
    // A blank with its own places for the tests and the phone: not printed twice.
    const own = visitPaperParts(`${blank.replace("\n\nВрач", "\nТаҳлиллар:\n{{labs}}\nАсраб қўйинг.\n\nВрач")}   ______\n{{doctor.phone}} (телеграм)`);
    expect(own.body).toBe(`${body}\nАсраб қўйинг.`);
    expect(own.sign).toBe("Врач: {{doctor.fullName}}   ______");
    // A certificate is not a visit paper: left whole.
    expect(visitPaperParts("{{patient.fullName}}\nВрач: {{doctor.fullName}}")).toEqual({ body: "{{patient.fullName}}\nВрач: {{doctor.fullName}}", sign: null });
  });

  it("the paper's corner names the doctor as they sign, in the paper's script; without a phone or Telegram there is none", () => {
    const doctor = { specialty: "cardiology", contactPhone: "+998 90 000 00 00", contactTelegram: "@synthetic_dr", paperName: "Ф.Н. Қорабоев", membership: { user: { fullName: "Sinovov Doktor" } } };
    expect(doctorContact(doctor, "uz-Cyrl")).toEqual({ name: "Ф.Н. Қорабоев", phone: "+998 90 000 00 00", telegram: "@synthetic_dr", messengers: false });
    expect(doctorContact(doctor, "uz-Latn")?.name).toBe("F.N. Qoraboyev");
    expect(doctorContact({ ...doctor, paperName: null }, "uz-Cyrl")?.name).toBe("Синовов Доктор");
    expect(doctorContact({ ...doctor, contactPhone: null, contactTelegram: null }, "uz-Cyrl")).toBeNull();
  });

  it("the desk prints an earlier visit again once that day's bill is settled", async () => {
    const c = await setup();
    const p = await c.patient("Eski");
    const e = await c.visit(p);
    await saveVisitSheet(c.doctor, e, sheet({ dxPrimary: "Synthetic", complaints: "Synthetic" }), true, META);
    await finishEncounter(c.doctor, e, META).catch(() => undefined);
    const day = addDays(todayIn(c.tz), -5);
    const at = localToInstant(day, 10 * 60, c.tz);
    await asOwner(`UPDATE "Encounter" SET "startedAt" = $2, "closedAt" = $2 WHERE "id" = $1`, [e, stamp(at)]);
    expect(await deskPrintGate(c.desk, e)).toBe("ok");
    // Today's new bill has nothing to do with the old paper; one of that day has.
    const invoice = await chargeOrderedServices(c.desk, { patientId: p, branchId: c.branch.id, serviceIds: [c.sid("EKG")] }, META);
    expect(await deskPrintGate(c.desk, e)).toBe("ok");
    await asOwner(`UPDATE "Invoice" SET "issuedAt" = $2 WHERE "id" = $1`, [invoice, stamp(at)]);
    expect(await deskPrintGate(c.desk, e)).toBe("unpaid");
  });
});

describe("photos and PDFs in the patient's card", () => {
  it("the desk adds and sees its own; the treating doctor reads all; others do not", async () => {
    const c = await setup();
    const p = await c.patient("Fayl");
    const id = await addPatientFile(c.desk, p, { kind: "LAB", title: "Qon", name: "q.png", bytes: PNG }, META);
    await c.visit(p);
    expect((await listPatientFiles(c.doctor, p)).map((f) => f.id)).toEqual([id]);
    expect((await getPatientFile(c.doctor, id, META)).mimeType).toBe("image/png");
    const desk2 = await clinicContext((await c.person(["receptionist"])).login, c.o.slug);
    expect(await listPatientFiles(desk2, p)).toEqual([]);
    await expect(getPatientFile(desk2, id, META)).rejects.toThrow("errors.notFound");
    const stranger = await setup();
    await expect(getPatientFile(stranger.o.ctx, id, META)).rejects.toThrow("errors.notFound");
    await expect(addPatientFile(c.desk, p, { kind: "LAB", title: "", name: "x.html", bytes: new TextEncoder().encode("<html>") }, META)).rejects.toThrow("errors.fileType");
    await removePatientFile(c.desk, id, META);
    expect(await listPatientFiles(c.doctor, p)).toEqual([]);
  });

  it("a photo sent to the bot lands in the sender's card; a family is asked whose it is", async () => {
    const c = await setup();
    const chat = 770_000_000 + (Date.now() % 100_000_000);
    const state = { token: "1:synthetic", slug: c.o.slug, name: "Synthetic", offset: 0n, locale: "uz-Latn" };
    const [a, b, outsider] = [await c.patient("Birinchi"), await c.patient("Ikkinchi"), await c.patient("Begona")];
    const link = (patientId: string) => c.db((tx) => tx.telegramLink.create({ data: { id: uuidv7(), tenantId: c.o.ctx.tenant.id, patientId, chatId: BigInt(chat) } }));
    const files = (patientId: string) => c.db((tx) => tx.patientFile.findMany({ where: { patientId }, select: { source: true, kind: true, title: true, uploadedById: true } }));
    const photo = { photo: [{ file_id: "small", width: 90 }, { file_id: "big", width: 1280, file_size: 1000 }], caption: "Qon tahlili" };
    const message: TgUpdate = { update_id: 1, message: { message_id: 5, chat: { id: chat, type: "private" }, from: { id: chat }, ...photo } };
    const send = (u: TgUpdate) => ((bot.calls = []), handleBotUpdate(c.o.ctx.tenant.id, u, state as never));
    const press = (patientId: string): TgUpdate => ({ update_id: 2, callback_query: { id: "x", from: { id: chat }, data: `pf:${patientId}`, message: { message_id: 6, chat: { id: chat, type: "private" }, reply_to_message: photo } } });
    bot.bytes = PNG;

    await send(message); // nobody is linked to this chat: nothing is kept
    expect(await files(a)).toEqual([]);
    await link(a);
    await send(message);
    expect(await files(a)).toEqual([{ source: "TELEGRAM", kind: "LAB", title: "Qon tahlili", uploadedById: null }]);
    await link(b);
    await send(message);
    expect(await files(b)).toEqual([]);
    expect(JSON.stringify(bot.calls)).toContain(`pf:${b}`);
    await send(press(b));
    expect(await files(b)).toHaveLength(1);
    await send(press(outsider)); // a card this chat does not speak for
    expect(await files(outsider)).toEqual([]);
    bot.bytes = new TextEncoder().encode("not a picture");
    await send(press(a));
    expect(await files(a)).toHaveLength(1);
  });
});
