import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { readingBand } from "@/lib/bp";
import { bookAppointment, listDay, markNoShow, registerWalkIn, rescheduleAppointment } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { addScheduleBlock, saveDoctorProfile } from "@/server/clinic/doctors";
import { withAppContext } from "@/server/db";
import { recentCheckIns, visitCheckIn } from "@/server/emr/checkins";
import { addPrescription, cancelPrescription } from "@/server/emr/prescriptions";
import { patientReadings } from "@/server/emr/readings";
import { finishEncounter, getEncounter, signNote, startVisit } from "@/server/emr/record";
import { listNotifications, medicationSlots, processDueNotifications, scheduleMedicationReminders } from "@/server/notifications/notifications";
import { clinicBotState, createTelegramLink, handleTelegramStart } from "@/server/notifications/telegram";
import { registerPatient } from "@/server/patients/patients";
import { activatePortalAccount, loginPatient, portalTenant, validatePatientSession } from "@/server/portal/auth";
import { listMyMedicines } from "@/server/portal/medicines";
import { issuePortalCode } from "@/server/portal/staff";
import { localToInstant, todayIn, addDays, instantToLocalDate } from "@/server/scheduling/time";
import { startedSlot } from "./helpers/slots";
import { connectClinicBot } from "@/server/telegram/clinic-bot";
import { CONTACTS_CALLBACK, handleBotUpdate, type TgUpdate } from "@/server/telegram/updates";
import { cancelVisit, confirmVisit } from "@/server/telegram/visits";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

const TZ = "Asia/Tashkent";
const PATIENT_PW = "Bemor-Parol-2026x";
const FAKE_TOKEN = "123456789:AAH-synthetic-test-token-0123456789abcdef";
const OUTBOX = path.join(process.cwd(), ".dev-mailbox", "telegram");

/** SIMULATED Telegram messages (dev-outbox transport) written to one chat. */
function chatMessages(chatId: bigint): string[] {
  if (!fs.existsSync(OUTBOX)) return [];
  return fs
    .readdirSync(OUTBOX)
    .filter((f) => f.endsWith(`_chat-${chatId}.txt`))
    .sort()
    .map((f) => fs.readFileSync(path.join(OUTBOX, f), "utf8"));
}

async function staff(o: Awaited<ReturnType<typeof clinicWithOwner>>, roleKeys: string[]) {
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: `Synthetic ${roleKeys[0]}`, username: login, roleKeys, password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  return { login, membershipId: m.id, ctx: await clinicContext(login, o.slug) };
}

let n = 0;
let chatSeq = 0;
/** A clinic with a connected (simulated) bot, a doctor, and a portal patient whose Telegram chat is linked. */
async function setup() {
  const a = await clinicWithOwner(await platformActor());
  const [branch] = await listBranches(a.ctx);
  const reception = await staff(a, ["receptionist"]);
  const doctor = await staff(a, ["doctor"]);
  const other = await staff(a, ["doctor"]);
  const profileId = await saveDoctorProfile(a.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  await saveDoctorProfile(a.ctx, other.membershipId, { specialty: "therapy", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  for (let d = 1; d <= 7; d++) await addScheduleBlock(a.ctx, profileId, { weekday: d, start: "00:00", end: "24:00", branchId: branch!.id }, META);
  await connectClinicBot(await platformActor(), a.tenantId, { token: FAKE_TOKEN }, META);

  const birthDate = `197${++n % 10}-03-0${(n % 9) + 1}`;
  const phone = `+99893${String(1000000 + n * 7717 + (Date.now() % 997)).slice(-7)}`;
  const r = await registerPatient(reception.ctx, { lastName: "Sintetik", firstName: `Telegram${n}`, birthDate, sex: "FEMALE", phone }, { confirmNotDuplicate: true }, META);
  if (!r.ok) throw new Error("patient");
  const tenant = (await portalTenant(a.slug))!;
  const { code } = await issuePortalCode(reception.ctx, r.id, { consentMethod: "PAPER_SIGNED" }, META);
  await activatePortalAccount(tenant, { code, birthDate, phone, password: PATIENT_PW, confirmPassword: PATIENT_PW }, META);
  const login = await loginPatient(tenant, phone, PATIENT_PW, META);
  if (!login.ok) throw new Error(login.reason);
  const p = (await validatePatientSession(login.token))!;
  const chatId = BigInt(880_000_000 + Date.now() % 100_000_000 + ++chatSeq);
  const link = await createTelegramLink(p, META);
  expect(await handleTelegramStart(a.tenantId, link.split("start=")[1]!, chatId)).toBe(true);
  const state = (await clinicBotState(a.tenantId))!;
  const doctorCtx = await clinicContext(doctor.login, a.slug);
  return { a, branch: branch!, reception, doctorCtx, otherCtx: await clinicContext(other.login, a.slug), profileId, doctorMembershipId: doctor.membershipId, patientId: r.id, p, chatId, state };
}

/** A visit that has just started (5-minute slot), valid at any hour — see startedSlot. */
async function startedVisit(s: Awaited<ReturnType<typeof setup>>) {
  await saveDoctorProfile(s.a.ctx, s.doctorMembershipId, { specialty: "cardiology", defaultSlotMinutes: 5, acceptsOnlineBooking: false }, META);
  return startedSlot(TZ, 5);
}

const textUpdate = (chatId: bigint, text: string): TgUpdate => ({ update_id: 1, message: { chat: { id: Number(chatId), type: "private" }, from: { id: Number(chatId) }, date: Math.floor(Date.now() / 1000), text } });
const buttonUpdate = (chatId: bigint, data: string): TgUpdate => ({ update_id: 2, callback_query: { id: "cb1", from: { id: Number(chatId) }, data, message: { message_id: 7, chat: { id: Number(chatId), type: "private" } } } });

/** A visit of the doctor with a signed note (the visit can be closed). */
async function visit(s: Awaited<ReturnType<typeof setup>>) {
  const appt = await registerWalkIn(s.reception.ctx, { patientId: s.patientId, doctorProfileId: s.profileId, branchId: s.branch.id }, META);
  const enc = await startVisit(s.doctorCtx, appt, META);
  const note = (await getEncounter(s.doctorCtx, enc, META)).encounter.notes[0]!;
  await signNote(s.doctorCtx, note.id, { complaints: "Synthetic", history: "", examination: "", assessment: "Synthetic", plan: "" }, META);
  return enc;
}

describe("home blood pressure the doctor still sees", () => {
  it("colours readings sent earlier by the home thresholds", () => {
    expect(readingBand({ systolic: 185, diastolic: 100 })).toBe("veryHigh");
    expect(readingBand({ systolic: 138, diastolic: 80 })).toBe("high");
    expect(readingBand({ systolic: 118, diastolic: 76 })).toBe("normal");
    expect(readingBand({ systolic: 85, diastolic: 55 })).toBe("low");
  });
});

describe("Telegram care", () => {
  it("patients no longer send blood pressure: numbers in the bot and the old button store nothing; the portal role cannot write readings", async () => {
    const s = await setup();
    await handleBotUpdate(s.a.tenantId, textUpdate(s.chatId, "142/91 76"), s.state);
    const replies = chatMessages(s.chatId).join("\n");
    expect(replies).toMatch(/savollarga javob bera olmaydi/);
    expect(replies).not.toMatch(/142|91\b|yozib olindi/);

    // The old "send blood pressure" button still on patients' phones brings the current keyboard, without it.
    await handleBotUpdate(s.a.tenantId, textUpdate(s.chatId, "❤️ Bosimni yuborish"), s.state);
    await handleBotUpdate(s.a.tenantId, textUpdate(s.chatId, "❤️ Отправить давление"), s.state);
    const after = chatMessages(s.chatId).slice(-4).join("\n");
    expect(after).toContain("[📋 Menyu]");
    expect(after).not.toMatch(/Bosimni yuborish\]|Yuqori bosimni/);
    await handleBotUpdate(s.a.tenantId, textUpdate(s.chatId, "130"), s.state);

    await visit(s);
    expect(await patientReadings(s.doctorCtx, s.patientId, META)).toEqual([]);
    await expect(patientReadings(s.otherCtx, s.patientId, META)).rejects.toThrow("errors.noCareRelationship");

    // The portal role sees nothing without a patient session and cannot write for others.
    const c = new pg.Client({ host: "localhost", port: Number(process.env.TEST_PG_PORT ?? 54339), user: "itopmed_portal", password: "test-portal", database: "itopmed" });
    await c.connect();
    expect((await c.query(`SELECT count(*)::int AS c FROM "PatientReading"`)).rows[0].c).toBe(0);
    await expect(c.query(`INSERT INTO "PatientReading" (id, "tenantId", "patientId", systolic, diastolic, "measuredAt", source) VALUES (gen_random_uuid(), $1, $2, 120, 80, now(), 'PORTAL')`, [s.a.tenantId, s.patientId])).rejects.toThrow(/row-level security/);
    await expect(c.query(`SELECT count(*) FROM "VisitCheckIn"`)).rejects.toThrow(/permission denied/);
    await c.end();
  });

  it("the menu opens every patient page; buttons, commands, address and phone; questions get where to call", async () => {
    const s = await setup();
    const t = s.a.tenantId;
    await handleBotUpdate(t, textUpdate(s.chatId, "/start"), s.state);
    let out = chatMessages(s.chatId).join("\n");
    for (const page of ["book", "results", "medicines"]) expect(out).toContain(`?next=${page}`);
    expect(out).toContain("callback:visits"); // "My visits" is answered in the chat itself
    expect(out).toContain("[📋 Menyu]"); // the always-visible keyboard
    expect(out).not.toMatch(/Bosim/); // blood pressure is no longer sent through the bot
    expect(out).toContain(`callback:${CONTACTS_CALLBACK}`);

    // No address yet: the bot says so; then the branch's address and phone, from the button, the command and the menu.
    await handleBotUpdate(t, textUpdate(s.chatId, "/contact"), s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/hali kiritilmagan/);
    await withAppContext({ tenantId: t }, (tx) => tx.branch.updateMany({ where: { tenantId: t, id: s.branch.id }, data: { address: "Toshkent, Sintetik ko'chasi 1", phone: "+998711234567" } }));
    for (const ask of ["📍 Manzil va telefon", "📞 Klinika telefoni", "📞 Телефон клиники", "/contact@clinic_bot"]) {
      await handleBotUpdate(t, textUpdate(s.chatId, ask), s.state);
      expect(chatMessages(s.chatId).at(-1)).toMatch(/Sintetik ko'chasi 1[\s\S]*\+998711234567/);
    }
    await handleBotUpdate(t, { update_id: 9, callback_query: { id: "q1", data: CONTACTS_CALLBACK, from: { id: 1 }, message: { message_id: 1, chat: { id: Number(s.chatId), type: "private" } } } }, s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/\+998711234567/);

    // "Menu" button and /help bring the menu back; a written question gets "call the clinic", not silence.
    const before = chatMessages(s.chatId).length;
    await handleBotUpdate(t, textUpdate(s.chatId, "📋 Menyu"), s.state);
    await handleBotUpdate(t, textUpdate(s.chatId, "/help"), s.state);
    await handleBotUpdate(t, textUpdate(s.chatId, "doktor qachon keladi?"), s.state);
    out = chatMessages(s.chatId).slice(before).join("\n");
    expect(out).toContain("?next=book");
    expect(out).toMatch(/savollarga javob bera olmaydi/);
    expect(out).not.toMatch(/qachon keladi/); // never echoed

    // A stranger is greeted in their Telegram app's language; the address is public.
    const stranger = 777_000_000 + (Date.now() % 1_000_000);
    await handleBotUpdate(t, { update_id: 10, message: { chat: { id: stranger, type: "private" }, from: { id: stranger, language_code: "ru" }, text: "/start" } }, s.state);
    expect(chatMessages(BigInt(stranger)).at(-1)).toMatch(/Отправить номер|номер/);
    await handleBotUpdate(t, { update_id: 11, message: { chat: { id: stranger, type: "private" }, from: { id: stranger, language_code: "ru" }, text: "/contact" } }, s.state);
    expect(chatMessages(BigInt(stranger)).at(-1)).toMatch(/адрес и телефон[\s\S]*\+998711234567/);
  });

  it("a missed visit gets an offer to book again, unless the patient already booked", async () => {
    const s = await setup();
    const now = (await startedVisit(s)).toISOString();
    const appt = await bookAppointment(s.reception.ctx, { patientId: s.patientId, doctorProfileId: s.profileId, startsAt: now }, META);
    await markNoShow(s.reception.ctx, appt, META);
    const rows = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "NO_SHOW_REBOOK");
    expect(rows.map((r) => r.channel).sort()).toEqual(["TELEGRAM"]);
    await processDueNotifications(s.a.tenantId);
    const sent = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "NO_SHOW_REBOOK");
    expect(sent.map((r) => r.status)).toEqual(["SENT"]);
    expect(chatMessages(s.chatId).join("\n")).toMatch(/\/p\/[a-z0-9-]+\/book/);

  });

  it("no offer when the patient has already booked again", async () => {
    const s = await setup();
    const now = await startedVisit(s);
    const appt = await bookAppointment(s.reception.ctx, { patientId: s.patientId, doctorProfileId: s.profileId, startsAt: now.toISOString() }, META);
    await markNoShow(s.reception.ctx, appt, META);
    await bookAppointment(s.reception.ctx, { patientId: s.patientId, doctorProfileId: s.profileId, startsAt: new Date(now.getTime() + 2 * 86_400_000).toISOString() }, META);
    await processDueNotifications(s.a.tenantId);
    const rows = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "NO_SHOW_REBOOK");
    expect(rows.map((r) => [r.status, r.lastError])).toEqual([["SKIPPED", "rebooked"]]);
  });

  it("five days after a visit the patient is asked; only their own chat can answer, once; the doctor sees worse first", async () => {
    const s = await setup();
    const enc = await visit(s);
    await finishEncounter(s.doctorCtx, enc, META);
    const askAt = localToInstant(addDays(todayIn(TZ), 5), 10 * 60, TZ);
    const rows = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "VISIT_CHECKIN");
    expect(rows.map((r) => [r.channel, r.dueAt.toISOString()])).toEqual([["TELEGRAM", askAt.toISOString()]]); // never SMS
    expect(await visitCheckIn(s.doctorCtx, s.patientId, enc, META)).toMatchObject({ answer: null });

    await processDueNotifications(s.a.tenantId, { now: new Date(askAt.getTime() + 60_000) });
    const msg = chatMessages(s.chatId).find((m) => m.includes("callback:ci:"))!;
    expect(msg).toBeDefined();
    const checkInId = /callback:ci:([0-9a-f-]{36}):W/.exec(msg)![1]!;

    // A stranger's chat pressing the same button changes nothing.
    await handleBotUpdate(s.a.tenantId, buttonUpdate(999_111_222n, `ci:${checkInId}:B`), s.state);
    expect(await visitCheckIn(s.doctorCtx, s.patientId, enc, META)).toMatchObject({ answer: null });
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `ci:${checkInId}:W`), s.state);
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `ci:${checkInId}:B`), s.state); // second press ignored
    expect(await visitCheckIn(s.doctorCtx, s.patientId, enc, META)).toMatchObject({ answer: "WORSE" });

    expect((await recentCheckIns(s.doctorCtx, META)).map((c) => [c.encounterId, c.answer])).toEqual([[enc, "WORSE"]]);
    expect(await recentCheckIns(s.otherCtx, META)).toEqual([]);
    await expect(recentCheckIns(s.reception.ctx, META)).rejects.toThrow("errors.forbidden");
  });

  it("medicine reminders follow the intake times, never name the medicine, stop with the prescription or the patient's button", async () => {
    const s = await setup();
    const enc = await visit(s);
    const rx = await addPrescription(s.doctorCtx, enc, { drug: "Sintetikol 5 mg", inn: "sintetikol", dose: "1/2 tabletka", frequency: "kuniga 2 marta", times: "08:00, 20:00", durationDays: "3" }, META);
    expect((await listMyMedicines(s.p)).map((m) => [m.drug, m.times])).toEqual([["Sintetikol 5 mg", "08:00, 20:00"]]);

    const now = new Date();
    expect(await scheduleMedicationReminders(s.a.tenantId, now)).toBeGreaterThanOrEqual(2);
    expect(await scheduleMedicationReminders(s.a.tenantId, now)).toBe(0); // idempotent
    const pending = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "MEDICATION_REMINDER").sort((x, y) => +x.dueAt - +y.dueAt);
    expect(pending.every((r) => r.channel === "TELEGRAM")).toBe(true);
    for (const r of pending) expect(["08:00", "20:00"]).toContain(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ }).format(r.dueAt));

    const first = pending[0]!.dueAt;
    await processDueNotifications(s.a.tenantId, { now: new Date(first.getTime() + 60_000) });
    const msgs = chatMessages(s.chatId).filter((m) => m.includes("callback:mr:off"));
    expect(msgs.length).toBe(1);
    expect(msgs[0]).not.toMatch(/sintetikol/i);
    expect(msgs[0]).toMatch(/\/tg\/[a-z0-9-]+\?next=medicines/);

    // The patient stops them: pending ones are dropped, no new ones are queued.
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, "mr:off"), s.state);
    expect((await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "MEDICATION_REMINDER" && r.status === "PENDING")).toEqual([]);
    expect(await scheduleMedicationReminders(s.a.tenantId, new Date(now.getTime() + 86_400_000))).toBe(0);
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, "mr:on"), s.state);
    expect(await scheduleMedicationReminders(s.a.tenantId, new Date(now.getTime() + 86_400_000))).toBeGreaterThan(0);

    // A cancelled prescription stops its reminders at send time.
    await cancelPrescription(s.doctorCtx, rx.id, META);
    const later = (await listNotifications(s.a.ctx)).rows.filter((r) => r.kind === "MEDICATION_REMINDER" && r.status === "PENDING");
    await processDueNotifications(s.a.tenantId, { now: new Date(Math.max(...later.map((r) => +r.dueAt)) + 60_000) });
    const after = await withAppContext({ tenantId: s.a.tenantId }, (tx) => tx.notification.findMany({ where: { id: { in: later.map((r) => r.id) } }, select: { status: true } }));
    expect(after.every((r) => r.status === "SKIPPED")).toBe(true);
    expect(await listMyMedicines(s.p)).toEqual([]);
  });

  it("intake slots cover the course from the day it was written, one per time", () => {
    const createdAt = localToInstant("2026-11-20", 9 * 60, TZ);
    const slots = medicationSlots([{ createdAt, durationDays: 2, times: "08:00, 20:00" }, { createdAt, durationDays: 2, times: "20:00" }], createdAt, new Date(createdAt.getTime() + 5 * 86_400_000), TZ);
    expect(slots.map((d) => `${instantToLocalDate(d, TZ)} ${new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: TZ }).format(d)}`)).toEqual([
      "2026-11-20 20:00",
      "2026-11-21 08:00",
      "2026-11-21 20:00",
    ]);
  });
});

describe("visits in the chat", () => {
  const book = async (s: Awaited<ReturnType<typeof setup>>, days: number, patientId = s.patientId) =>
    bookAppointment(s.reception.ctx, { patientId, doctorProfileId: s.profileId, startsAt: localToInstant(addDays(todayIn(TZ), days), 10 * 60, TZ).toISOString() }, META);
  const find = (s: Awaited<ReturnType<typeof setup>>, id: string) => withAppContext({ tenantId: s.a.tenantId }, (tx) => tx.appointment.findUniqueOrThrow({ where: { id } }));

  it("the reminder asks 'are you coming?'; the answer reaches the desk and goes when the visit moves", async () => {
    const s = await setup();
    const id = await book(s, 3);
    const reminder = (await listNotifications(s.a.ctx)).rows.find((r) => r.kind === "APPOINTMENT_REMINDER")!;
    await processDueNotifications(s.a.tenantId, { now: new Date(reminder.dueAt.getTime() + 1000) });
    const sent = chatMessages(s.chatId).find((m) => m.includes(`callback:vc:${id}`));
    expect(sent).toContain(`callback:vx:${id}`);

    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `vc:${id}`), s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/sizni kutamiz/);
    expect((await listDay(s.reception.ctx, addDays(todayIn(TZ), 3)))[0]!.patientConfirmedAt).not.toBeNull();

    await rescheduleAppointment(s.reception.ctx, id, { startsAt: localToInstant(addDays(todayIn(TZ), 4), 10 * 60, TZ).toISOString() }, META);
    expect((await find(s, id)).patientConfirmedAt).toBeNull();
  });

  it("'I cannot come' asks first, then frees the time; too late or somebody else's visit is never cancelled", async () => {
    const s = await setup();
    const id = await book(s, 3);
    const stranger = s.chatId + 500_000_000n;
    for (const what of ["vc", "vx", "vy"]) await handleBotUpdate(s.a.tenantId, buttonUpdate(stranger, `${what}:${id}`), s.state);
    const other = await setup(); // another clinic's patient, in their own clinic's bot
    await handleBotUpdate(other.a.tenantId, buttonUpdate(other.chatId, `vy:${id}`), other.state);
    expect(await cancelVisit(s.a.tenantId, stranger, id)).toBe("invalid");
    expect(await confirmVisit(s.a.tenantId, stranger, id)).toBe("invalid");
    expect(await find(s, id)).toMatchObject({ status: "BOOKED", patientConfirmedAt: null });

    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `vx:${id}`), s.state);
    expect((await find(s, id)).status).toBe("BOOKED");
    const visit = await find(s, id);
    expect(await cancelVisit(s.a.tenantId, s.chatId, id, new Date(visit.startsAt.getTime() - 60 * 60_000))).toBe("tooLate");
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `vy:${id}`), s.state);
    expect(await find(s, id)).toMatchObject({ status: "CANCELLED", cancellationReason: "PATIENT_REQUEST" });
    expect(chatMessages(s.chatId).at(-1)).toMatch(/Qabul bekor qilindi/);
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, `vc:${id}`), s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/amalda emas/);
  });

  it("'My visits' shows the coming visit and the place in today's queue, without the doctor's name or specialty", async () => {
    const s = await setup();
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, "visits"), s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/yozilgan qabul yoʻq/);

    const first = await registerPatient(s.reception.ctx, { lastName: "Sintetik", firstName: "Birinchi", birthDate: "1980-01-01", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!first.ok) throw new Error("patient");
    await registerWalkIn(s.reception.ctx, { patientId: first.id, doctorProfileId: s.profileId, branchId: s.branch.id }, META);
    await registerWalkIn(s.reception.ctx, { patientId: s.patientId, doctorProfileId: s.profileId, branchId: s.branch.id }, META);
    await handleBotUpdate(s.a.tenantId, textUpdate(s.chatId, "/visits"), s.state);
    const out = chatMessages(s.chatId).at(-1)!;
    expect(out).toMatch(/raqamingiz: 2\. Oldingizda 1 kishi/);
    expect(out).not.toMatch(/Synthetic doctor|[Kk]ardiolog|Birinchi/);
  });

  it("the language chosen in the chat is kept and used from then on; an unknown one is ignored", async () => {
    const s = await setup();
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, "lang:ru"), s.state);
    expect(chatMessages(s.chatId).at(-1)).toMatch(/Мои приёмы и очередь/);
    await handleBotUpdate(s.a.tenantId, buttonUpdate(s.chatId, "lang:xx"), s.state);
    const p = await withAppContext({ tenantId: s.a.tenantId }, (tx) => tx.patient.findUniqueOrThrow({ where: { id: s.patientId }, select: { preferredLocale: true } }));
    expect(p.preferredLocale).toBe("ru");
  });
});
