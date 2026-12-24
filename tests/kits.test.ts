import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KITS, kitFor } from "@/server/clinic/kits/data";
import { installKit, kitTemplates, listKits } from "@/server/clinic/kits/install";
import { setClinicModule } from "@/server/clinic/practice";
import { createService, setServiceArchived } from "@/server/clinic/resources";
import { addWorker, workplaces } from "@/server/clinic/structure";
import { withAppContext } from "@/server/db";
import { medicineSchema } from "@/server/emr/medicines";
import { SPECIALTIES } from "@/server/scheduling/specialties";
import { parseTemplateContent } from "@/lib/diagnostic-template";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

const spec = JSON.parse(readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8"));

const inside = (tenantId: string) =>
  withAppContext({ tenantId }, async (tx) => ({
    departments: await tx.department.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" } }),
    services: await tx.service.findMany({ where: { tenantId }, orderBy: { code: "asc" } }),
    templates: await tx.clinicTemplate.findMany({ where: { tenantId, archivedAt: null }, orderBy: { name: "asc" } }),
    medicines: await tx.medicine.count({ where: { tenantId } }),
    analytes: await tx.labAnalyte.count({ where: { tenantId } }),
  }));

describe("sets of a field: content", () => {
  it("the cardiology set is the working centre's own program: every form, note, paper, service and medicine", () => {
    const kit = kitFor("cardiology")!;
    const neutral = (s: string) => s.replace("PHILIPS ClearVue 550", "____________");
    expect(kit.forms.map((f) => [f.name, f.study, f.fields, f.body, f.conclusion, f.refs])).toEqual(
      spec.diagnosticTemplates.map((t: Record<string, string>) => [t.name, t.study, t.fields, neutral(t.body!), t.conclusion, t.refs]),
    );
    expect(kit.notes).toEqual(spec.noteTemplates.map((n: { name: string; sections: unknown }) => ({ name: n.name, sections: n.sections })));
    expect(kit.documents).toEqual(spec.documentTemplates);
    expect(kit.medicines).toEqual(spec.medicines);
    expect(kit.services.map((s) => s.name.uz).sort()).toEqual(spec.priceList.map((l: string) => l.replace(/ — [\d ]+$/, "")).sort());
    // Each form opens for the same service as there.
    for (const t of spec.diagnosticTemplates) expect(kit.services.filter((s) => s.forms?.includes(t.name)).map((s) => s.name.uz), t.name).toEqual(t.service ? [t.service] : []);
  });

  it("nothing in the sets names the centre, its people, its devices or its prices", () => {
    const all = JSON.stringify(KITS);
    expect(all).not.toMatch(/farhod|фарҳод|фарход|philips|medservis|\+998|100 000/i);
  });

  it("every set is complete and valid in every language", () => {
    const codes = new Map<string, string>();
    for (const kit of KITS) {
      expect(SPECIALTIES).toContain(kit.key);
      expect(new Set(kit.services.map((s) => s.code)).size).toBe(kit.services.length);
      expect(kit.services.length, kit.key).toBeGreaterThan(1);
      expect(kit.forms.length + kit.notes.length + kit.services.filter((s) => s.analytes).length, kit.key).toBeGreaterThan(0);
      for (const s of kit.services) {
        // One code means one service in all sets.
        expect(codes.get(s.code) ?? s.name.uz).toBe(s.name.uz);
        codes.set(s.code, s.name.uz);
        for (const f of s.forms ?? []) expect(kit.forms.map((x) => x.name), `${kit.key}: ${f}`).toContain(f);
        for (const a of s.analytes ?? []) expect(a.name && a.unit, `${s.code} ${a.name}`).toBeTruthy();
      }
      for (const locale of ["uz-Latn", "uz-Cyrl", "ru", "en"] as const) {
        const list = kitTemplates(kit, locale);
        expect(list).toHaveLength(kit.forms.length + kit.notes.length + kit.documents.length);
        for (const t of list.filter((x) => x.kind === "DIAGNOSTIC")) expect(parseTemplateContent(t.content)!.fields.length).toBeGreaterThan(0);
      }
      kit.medicines.forEach((m) => medicineSchema.parse(m));
    }
    // A Cyrillic clinic gets Cyrillic blanks; keys and international marks stay.
    const eye = kitTemplates(kitFor("ophthalmology")!, "uz-Cyrl").find((t) => t.kind === "DIAGNOSTIC")!;
    expect(eye.name).toMatch(/^Кўз текшируви/);
    expect(eye.content).toMatch(/sph \{\{odSph\}\}/);
  });
});

describe("the owner builds the clinic", () => {
  it("opens a cardiology department, runs it again without doubles, and adds a doctor ready to work", async () => {
    const o = await clinicWithOwner(await platformActor());
    const r = await installKit(o.ctx, "cardiology", META);
    expect(r).toMatchObject({ services: 13, forms: 16, medicines: 40 });
    const first = await inside(o.ctx.tenant.id);
    expect(first.departments).toMatchObject([{ specialty: "cardiology", id: r.departmentId }]);
    expect(first.services.every((s) => s.departmentId === r.departmentId && s.priceMinor === 0n)).toBe(true);
    expect(first.analytes).toBe(21);
    const echo = first.templates.find((t) => t.name === "Трансторакал эхокардиография текшируви")!;
    expect(echo.serviceId).toBe(first.services.find((s) => s.code === "CARD-ECHO")!.id);

    // Twice at the same time, then once more: nothing is doubled.
    await Promise.all([installKit(o.ctx, "cardiology", META), installKit(o.ctx, "cardiology", META)]);
    const again = await inside(o.ctx.tenant.id);
    expect([again.departments.length, again.services.length, again.templates.length, again.medicines, again.analytes]).toEqual([1, 13, 16, 40, 21]);

    // A second field shares what is there already.
    const us = await installKit(o.ctx, "radiology", META);
    expect(us).toMatchObject({ services: 3, forms: 1, medicines: 0 });

    const username = uniq("dr");
    const fresh = await clinicContext(o.ownerLogin, o.slug);
    await addWorker(fresh, { fullName: "Synthetic Doctor", username, password: PASSWORD, workplace: "doctor", specialty: "cardiology", cabinet: "3", days: "mon_fri", start: "08:30", end: "17:00" }, META);
    const doctor = await clinicContext(username, o.slug);
    expect(doctor.roleKeys).toEqual(["doctor"]);
    const profile = await withAppContext({ tenantId: o.ctx.tenant.id }, (tx) => tx.doctorProfile.findFirstOrThrow({ where: { membershipId: doctor.membershipId }, include: { schedules: true, services: true } }));
    expect(profile).toMatchObject({ specialty: "cardiology", departmentId: r.departmentId, cabinet: "3" });
    expect(profile.schedules.map((s) => s.weekday).sort()).toEqual([1, 2, 3, 4, 5]);
    expect(profile.services).toHaveLength(13);

    const list = await listKits(fresh);
    expect(list.departments.find((d) => d.specialty === "cardiology")).toMatchObject({ services: 13, doctors: ["Synthetic Doctor"] });
    expect(list.kits.filter((k) => k.installed).map((k) => k.key).sort()).toEqual(["cardiology", "radiology"]);
    expect((await workplaces(fresh)).find((p) => p.section === "doctor")!.people).toEqual(["Synthetic Doctor"]);
  });

  it("leaves what the clinic has alone: prices, names, archived services; respects the plan", async () => {
    const o = await clinicWithOwner(await platformActor());
    const own = await createService(o.ctx, { code: "MY-ECHO", name: "ehokg (TRANSTORAKAL)", kind: "IMAGING", durationMinutes: 40, price: "150000", currency: "UZS" }, META);
    const gone = await createService(o.ctx, { code: "ECG", name: "EKG", kind: "PROCEDURE", durationMinutes: 10, price: "30000", currency: "UZS" }, META);
    await setServiceArchived(o.ctx, gone, true, META);
    await withAppContext({ tenantId: o.ctx.tenant.id }, (tx) => tx.tenantModule.updateMany({ where: { tenantId: o.ctx.tenant.id }, data: { enabled: false } }));
    const r = await installKit(o.ctx, "cardiology", META);
    expect(r.services).toBe(11);
    expect(r.modulesOn.length + r.modulesMissing.length).toBe(3);
    for (const m of r.modulesMissing) await expect(setClinicModule(o.ctx, m, true, META)).rejects.toThrow("errors.moduleNotInPlan");
    const s = (await inside(o.ctx.tenant.id)).services;
    expect(s.find((x) => x.id === own)).toMatchObject({ code: "MY-ECHO", name: "ehokg (TRANSTORAKAL)", priceMinor: 15000000n, durationMinutes: 40 });
    expect(s.find((x) => x.id === gone)!.archivedAt).not.toBeNull();
  });

  it("only those who run the clinic; mistakes are caught before an account is made; another clinic is untouched", async () => {
    const actor = await platformActor();
    const o = await clinicWithOwner(actor);
    const other = await clinicWithOwner(actor);
    const username = uniq("cash");
    await addWorker(o.ctx, { fullName: "Synthetic Cashier", username, password: PASSWORD, workplace: "cashier" }, META);
    const cashier = await clinicContext(username, o.slug);
    await expect(installKit(cashier, "cardiology", META)).rejects.toThrow("errors.forbidden");
    await expect(addWorker(cashier, { fullName: "X Y", username: uniq("x"), password: PASSWORD, workplace: "nurse" }, META)).rejects.toThrow("errors.forbidden");
    await expect(workplaces(cashier)).rejects.toThrow("errors.forbidden");
    await expect(installKit(o.ctx, "no-such-field", META)).rejects.toThrow("errors.invalidInput");
    const bad = uniq("dr");
    const doctor = { fullName: "Synthetic Doctor", username: bad, password: PASSWORD, workplace: "doctor", specialty: "cardiology" };
    await expect(addWorker(o.ctx, { ...doctor, specialty: "" }, META)).rejects.toThrow();
    await expect(addWorker(o.ctx, { ...doctor, start: "18:00", end: "09:00" }, META)).rejects.toThrow();
    await expect(addWorker(o.ctx, { ...doctor, workplace: "clinic_owner" }, META)).rejects.toThrow();
    await addWorker(o.ctx, doctor, META); // the login is still free: nothing was half-made
    await installKit(o.ctx, "dentistry", META);
    expect((await inside(other.ctx.tenant.id)).departments).toHaveLength(0);
  });
});
