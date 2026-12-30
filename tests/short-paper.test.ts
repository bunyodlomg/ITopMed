import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ShortPaperFoot } from "@/components/visit-paper-parts";
import { shortVitalRows, vitalRows } from "@/lib/vital-norms";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { setMyPaperOption } from "@/server/clinic/paper-options";
import { importPriceList } from "@/server/clinic/price-list";
import { listServices } from "@/server/clinic/resources";
import { saveTemplate } from "@/server/clinic/templates";
import { startVisit } from "@/server/emr/record";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { buildPaper, paperTranslator } from "@/server/papers/build";
import { doctorContact, patientPart } from "@/server/papers/visit-values";
import { deskCheckIn } from "@/server/reception/desk";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// The short visit paper a doctor may choose (synthetic data).
const BLANK =
  "Бемор: {{patient.fullName}}, {{patient.birthDate}}      Сана: {{visit.date}}\n\nШикояти: {{note.complaints}}\n{{note.examination}}\n\nТашхис: {{diagnoses.primary}}\n\nТавсия:\n{{prescriptions}}\n{{note.plan}}\n\nВрач: {{doctor.fullName}}          ______________\n{{doctor.phone}}";

describe("the short visit paper", () => {
  it("keeps blood pressure, pulse and saturation of the measurements", () => {
    const v: Record<string, number> = { SYSTOLIC_BP: 150, DIASTOLIC_BP: 90, HEART_RATE: 80, PULSE_RHYTHM: 1, SPO2: 96, TEMPERATURE: 36.6, WEIGHT: 80, HEIGHT: 170, BLOOD_GLUCOSE: 5 };
    expect(shortVitalRows(vitalRows((k) => v[k], "MALE")).map((r) => r.key)).toEqual(["bp", "pulse", "spo2"]);
  });

  it("splits the patient from the rest, whatever the blank", () => {
    expect(patientPart("Bemor: A\nSana: 1\n\nTashxis: B\n\nTavsiya:")).toEqual(["Bemor: A\nSana: 1", "Tashxis: B\n\nTavsiya:"]);
    expect(patientPart("Bemor: A\nTashxis: B")).toEqual(["Bemor: A", "Tashxis: B"]);
    expect(patientPart("Bemor: A")).toEqual(["Bemor: A", ""]);
  });

  it("the foot: a line, the name, the phone with both marks; the QR codes carry no wording", () => {
    const doctor = { specialty: "cardiology", contactPhone: "+998 90 000 00 00", contactTelegram: "@synthetic_dr", paperName: "Ф.Н. Намунов", phoneMessengers: true, membership: { user: { fullName: "Synthetic Doctor" } } };
    const foot = (contact: NonNullable<ReturnType<typeof doctorContact>>) => renderToStaticMarkup(createElement(ShortPaperFoot, { contact, ink: "#0a2a66", papers: { qr: "data:," }, channel: null, t: (k: string) => k }));
    const html = foot(doctorContact(doctor, "uz-Cyrl")!);
    expect(html.indexOf("border-b")).toBeLessThan(html.indexOf("Ф.Н. Намунов"));
    expect(html.indexOf("WhatsApp")).toBeLessThan(html.indexOf("+998 90 000 00 00"));
    expect(html.replace(/<[^>]*>/g, "")).toBe("Ф.Н. Намунов+998 90 000 00 00");
    // Without the tick nothing is claimed about the phone.
    const plain = foot(doctorContact({ ...doctor, phoneMessengers: false }, "uz-Cyrl")!);
    expect(plain).not.toContain("WhatsApp");
    expect(plain).toContain("@synthetic_dr");
  });

  it("is each doctor's own choice: complaints and examination leave the paper, diagnosis and advice stay", async () => {
    const o = await clinicWithOwner(await platformActor());
    await importPriceList(o.ctx, { text: "Kardiolog ko'ruvi 100 ming" }, META);
    const login = uniq("s");
    await addStaffMember(o.ctx, { fullName: "Synthetic doctor", username: login, roleKeys: ["doctor", "receptionist", "cashier"], password: PASSWORD }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
    const profile = { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false, contactPhone: "+998900000000", phoneMessengers: true };
    const profileId = await saveDoctorProfile(o.ctx, m.id, profile, META);
    const ctx = await clinicContext(login, o.slug);
    const [branch] = await listBranches(o.ctx);
    const [service] = await listServices(o.ctx);
    const r = await deskCheckIn(ctx, { lastName: "Sintetik", firstName: "Qisqa", birthDate: "1964", sex: "MALE", doctorProfileId: profileId, branchId: branch!.id, serviceIds: [service!.id], payMode: "debt" }, META);
    if (!r.ok) throw new Error("duplicate");
    const encounterId = await startVisit(ctx, r.appointmentId, META);
    await saveVisitSheet(ctx, encounterId, { complaints: "SHIKOYATMATNI", history: "", examination: "KORIKMATNI", plan: "MASLAHATMATNI", dxPrimary: "TASHXISMATNI", dxSecondary: "", dxComplication: "", nextVisitDate: "" }, false, META);
    const templateId = await saveTemplate(o.ctx, null, { kind: "DOCUMENT", name: "Synthetic blank", body: BLANK }, META);
    const { t, locale } = await paperTranslator("uz-Cyrl", "uz-Cyrl");
    const text = async () => JSON.stringify((await buildPaper(ctx, { kind: "document", encounterId, templateId }, t, META, locale)).paper.blocks);

    const full = await text();
    for (const w of ["SHIKOYATMATNI", "KORIKMATNI", "MASLAHATMATNI", "TASHXISMATNI"]) expect(full).toContain(w);
    await setMyPaperOption(ctx, "short", true, META);
    const short = await text();
    for (const w of ["SHIKOYATMATNI", "KORIKMATNI", "Шикояти"]) expect(short).not.toContain(w);
    for (const w of ["MASLAHATMATNI", "TASHXISMATNI", "Telegram, WhatsApp"]) expect(short).toContain(w);
  });
});
