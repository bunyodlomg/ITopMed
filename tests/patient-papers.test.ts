import pg from "pg";
import { describe, expect, it } from "vitest";
import { registerWalkIn } from "@/server/appointments/appointments";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { getLetterhead, saveLetterhead } from "@/server/clinic/branding";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { addPrescription } from "@/server/emr/prescriptions";
import { recordVitals, startVisit } from "@/server/emr/record";
import { keepPaperForPatient } from "@/server/papers/keep";
import { registerPatient } from "@/server/patients/patients";
import { activatePortalAccount, loginPatient, portalTenant, validatePatientSession } from "@/server/portal/auth";
import { listMyPapers, myPaperPdf } from "@/server/portal/papers";
import { issuePortalCode } from "@/server/portal/staff";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/**
 * "My papers": a printed paper is kept as a PDF for the patient's portal (where the QR code on the
 * paper leads); the patient sees only their own copies; the platform role never sees them. Also the
 * pulse rhythm reading and the clinic's Telegram channel link printed on the paper. Synthetic data.
 */
const PATIENT_PW = "Bemor-Parol-2026x";
const owner = () => new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });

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
  const profileId = await saveDoctorProfile(a.ctx, doctor.membershipId, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const tenant = (await portalTenant(a.slug))!;
  const patient = async (first: string) => {
    const p = await registerPatient(reception.ctx, { lastName: "Sintetik", firstName: first, birthDate: "1960-05-06", sex: "MALE" }, { confirmNotDuplicate: true }, META);
    if (!p.ok) throw new Error("patient");
    return p.id;
  };
  const visit = async (patientId: string) => {
    const appt = await registerWalkIn(reception.ctx, { patientId, doctorProfileId: profileId, branchId: branch!.id }, META);
    return startVisit(doctor.ctx, appt, META);
  };
  const portal = async (patientId: string, phone: string) => {
    const { code } = await issuePortalCode(reception.ctx, patientId, { consentMethod: "PAPER_SIGNED" }, META);
    await activatePortalAccount(tenant, { code, birthDate: "1960-05-06", phone, password: PATIENT_PW, confirmPassword: PATIENT_PW }, META);
    const login = await loginPatient(tenant, phone, PATIENT_PW, META);
    if (!login.ok) throw new Error(`portal login: ${login.reason}`);
    return (await validatePatientSession(login.token))!;
  };
  return { a, doctor, reception, patient, visit, portal };
}

describe("visit paper measurements", () => {
  it("the pulse rhythm is kept as regular (0) or irregular (1), nothing else", async () => {
    const s = await setup();
    const pid = await s.patient("Ritm");
    const enc = await s.visit(pid);
    await recordVitals(s.doctor.ctx, pid, { PULSE_RHYTHM: "1", HEART_RATE: "92" }, META, { encounterId: enc });
    await expect(recordVitals(s.doctor.ctx, pid, { PULSE_RHYTHM: "2" }, META, { encounterId: enc })).rejects.toThrow();
    await expect(recordVitals(s.doctor.ctx, pid, { PULSE_RHYTHM: "0.5" }, META, { encounterId: enc })).rejects.toThrow();
  });

  it("the Telegram channel link is completed from @name and only t.me links are accepted", async () => {
    const s = await setup();
    await saveLetterhead(s.a.ctx, { channelUrl: "@namuna_kanal" }, META);
    expect((await getLetterhead(s.a.ctx)).channelUrl).toBe("https://t.me/namuna_kanal");
    await saveLetterhead(s.a.ctx, { channelUrl: "t.me/boshqa_kanal" }, META);
    expect((await getLetterhead(s.a.ctx)).channelUrl).toBe("https://t.me/boshqa_kanal");
    await expect(saveLetterhead(s.a.ctx, { channelUrl: "https://example.test/kanal" }, META)).rejects.toThrow();
    await expect(saveLetterhead(s.doctor.ctx, { channelUrl: "@x_kanal" }, META)).rejects.toThrow("errors.forbidden");
    await saveLetterhead(s.a.ctx, { channelUrl: "" }, META);
    expect((await getLetterhead(s.a.ctx)).channelUrl).toBeNull();
  });
});

describe("patient papers in the portal", () => {
  it("a printed paper is kept once per paper, and only its patient can open it", async () => {
    const s = await setup();
    const mine = await s.patient("Birinchi");
    const other = await s.patient("Ikkinchi");
    const enc = await s.visit(mine);
    await addPrescription(s.doctor.ctx, enc, { drug: "Sintetik dori 5 mg", dose: "1 tabletka", frequency: "kuniga 1 mahal", durationDays: "10" }, META);

    expect(await keepPaperForPatient(s.doctor.ctx, { kind: "prescription", encounterId: enc }, META)).toBe(true);
    expect(await keepPaperForPatient(s.doctor.ctx, { kind: "prescription", encounterId: enc }, META)).toBe(true); // reprint replaces
    // Never throws: an unknown paper is simply not kept.
    expect(await keepPaperForPatient(s.doctor.ctx, { kind: "prescription", encounterId: "01a00000-0000-7000-8000-000000000000" }, META)).toBe(false);

    const pMine = await s.portal(mine, "+998901110001");
    const pOther = await s.portal(other, "+998901110002");
    const list = await listMyPapers(pMine);
    expect(list).toHaveLength(1);
    expect(list[0]!.kind).toBe("prescription");
    const pdf = await myPaperPdf(pMine, list[0]!.id, META);
    expect(Buffer.from(pdf!.pdf).subarray(0, 5).toString()).toBe("%PDF-");
    // The whole font is embedded (a fontkit subset of Noto Sans loses most letters in every viewer).
    expect(pdf!.pdf.length).toBeGreaterThan(500_000);

    expect(await listMyPapers(pOther)).toEqual([]);
    expect(await myPaperPdf(pOther, list[0]!.id, META)).toBeNull();
    expect(await myPaperPdf(pMine, "not-a-uuid", META)).toBeNull();

    // Another clinic's patient never sees it either.
    const t = await setup();
    const stranger = await t.portal(await t.patient("Begona"), "+998901110001");
    expect(await listMyPapers(stranger)).toEqual([]);
    expect(await myPaperPdf(stranger, list[0]!.id, META)).toBeNull();

    const c = owner();
    await c.connect();
    // Opening is audited by id only (a doctor's copy goes through the record read, audited there).
    const audit = await c.query(`SELECT "entityId" FROM "AuditEvent" WHERE "tenantId" = $1 AND action = 'portal.paper_opened'`, [s.a.tenantId]);
    expect(audit.rows.map((r) => r.entityId)).toEqual([list[0]!.id]);
    const priv = await c.query(
      `SELECT has_table_privilege('itopmed_platform', '"PatientPaper"', 'SELECT') AS platform,
              has_table_privilege('itopmed_portal', '"PatientPaper"', 'UPDATE') AS portal_update,
              has_column_privilege('itopmed_portal', '"PatientPaper"', 'refKey', 'SELECT') AS portal_refkey`,
    );
    await c.end();
    expect(priv.rows[0]).toEqual({ platform: false, portal_update: false, portal_refkey: false });
  });

  it("nothing is kept when the clinic does not use the patient portal", async () => {
    const s = await setup();
    const pid = await s.patient("Portalsiz");
    const enc = await s.visit(pid);
    await addPrescription(s.doctor.ctx, enc, { drug: "Sintetik dori", dose: "1", frequency: "1", durationDays: "5" }, META);
    const ctx = { ...s.doctor.ctx, modules: new Set([...s.doctor.ctx.modules].filter((m) => m !== "patient_portal")) };
    expect(await keepPaperForPatient(ctx, { kind: "prescription", encounterId: enc }, META)).toBe(false);
  });
});
