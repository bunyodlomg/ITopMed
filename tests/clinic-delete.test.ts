import pg from "pg";
import { describe, expect, it } from "vitest";
import { loginClinicUser } from "@/server/auth/clinic-auth";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { saveDoctorProfile } from "@/server/clinic/doctors";
import { installKit } from "@/server/clinic/kits/install";
import { switchableModes } from "@/server/clinic/work-mode";
import { platformDb, withAppContext } from "@/server/db";
import { registerWalkIn } from "@/server/appointments/appointments";
import { startVisit } from "@/server/emr/record";
import { registerPatient } from "@/server/patients/patients";
import { deleteClinic } from "@/server/platform/clinic-delete";
import { clinicInside, separateAdmin } from "@/server/platform/clinic-inside";
import { changeTenantStatus } from "@/server/tenancy/provisioning";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

type Clinic = Awaited<ReturnType<typeof clinicWithOwner>>;

async function visit(o: Clinic) {
  const [branch] = await listBranches(o.ctx);
  const login = uniq("s");
  await addStaffMember(o.ctx, { fullName: "Synthetic Both", username: login, roleKeys: ["doctor", "receptionist"], password: PASSWORD }, META);
  const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === login)!;
  const ctx = await clinicContext(login, o.slug);
  const profileId = await saveDoctorProfile(o.ctx, m.id, { specialty: "cardiology", defaultSlotMinutes: 20, acceptsOnlineBooking: false }, META);
  const p = await registerPatient(ctx, { lastName: "Sintetik", firstName: "Sinov", birthDate: "1970", sex: "MALE" }, { confirmNotDuplicate: true }, META);
  if (!p.ok) throw new Error("patient");
  await startVisit(ctx, await registerWalkIn(ctx, { patientId: p.id, doctorProfileId: profileId, branchId: branch!.id }, META), META);
  return login;
}

const totals = (tenantId: string) =>
  withAppContext({ tenantId }, async (tx) => [await tx.patient.count({ where: { tenantId } }), await tx.encounter.count({ where: { tenantId } }), await tx.membership.count({ where: { tenantId } }), await tx.service.count({ where: { tenantId } })]);

describe("deleting a clinic", () => {
  it("removes one clinic completely and nothing of another; guards stay on; its logins are free again", async () => {
    const actor = await platformActor();
    const a = await clinicWithOwner(actor);
    const b = await clinicWithOwner(actor);
    const staffLogin = await visit(a);
    await visit(b);
    await installKit(a.ctx, "cardiology", META);
    await installKit(b.ctx, "cardiology", META);
    const id = a.ctx.tenant.id;
    const kept = await totals(b.ctx.tenant.id);

    await expect(deleteClinic(await platformActor("PLATFORM_ADMIN"), id, { confirm: a.slug }, META)).rejects.toThrow("errors.forbidden");
    await expect(deleteClinic(actor, id, { confirm: b.slug }, META)).rejects.toThrow("errors.purgeConfirm");
    // It has a patient: archive first.
    await expect(deleteClinic(actor, id, { confirm: a.slug }, META)).rejects.toThrow("errors.archiveFirst");
    expect((await totals(id))[0]).toBe(1);

    await changeTenantStatus(actor, id, "archive", "Synthetic closing", META);
    const r = await deleteClinic(actor, id, { confirm: a.slug.toUpperCase() }, META);
    expect(r).toMatchObject({ patients: 1, accounts: 2 });
    expect(await platformDb().tenant.findUnique({ where: { id } })).toBeNull();
    expect(await totals(b.ctx.tenant.id)).toEqual(kept);
    expect((await clinicContext(b.ownerLogin, b.slug)).tenant.id).toBe(b.ctx.tenant.id);
    await expect(loginClinicUser(staffLogin, PASSWORD, META)).resolves.toMatchObject({ ok: false });
    await addStaffMember(b.ctx, { fullName: "Synthetic Again", username: staffLogin, roleKeys: ["nurse"], password: PASSWORD }, META);

    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      const off = await db.query(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'D'`);
      expect(off.rows).toEqual([]);
      // Nothing with the clinic's id is left in any table but the audit trail.
      const tables = await db.query<{ t: string }>(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenantId' AND table_name <> 'AuditEvent'`);
      expect(tables.rows.length).toBeGreaterThan(50);
      for (const { t } of tables.rows) expect((await db.query(`SELECT count(*)::int AS n FROM "${t}" WHERE "tenantId" = $1`, [id])).rows[0].n, t).toBe(0);
      const log = await db.query(`SELECT metadata FROM "AuditEvent" WHERE "tenantId" = $1 AND action = 'tenant.deleted'`, [id]);
      expect(log.rows).toHaveLength(1);
      expect(log.rows[0].metadata).toMatchObject({ slug: a.slug, patients: 1 });
      // The clinic role cannot call the function at all.
      const grants = await db.query(`SELECT has_function_privilege('itopmed_app', 'platform_delete_clinic(uuid,text,uuid)', 'EXECUTE') AS app, has_function_privilege('itopmed_portal', 'platform_delete_clinic(uuid,text,uuid)', 'EXECUTE') AS portal`);
      expect(grants.rows[0]).toEqual({ app: false, portal: false });
    } finally {
      await db.end();
    }
  });

  it("an empty clinic goes without archiving; an archived one can be brought back instead", async () => {
    const actor = await platformActor();
    const a = await clinicWithOwner(actor);
    await deleteClinic(actor, a.ctx.tenant.id, { confirm: a.slug }, META);
    const b = await clinicWithOwner(actor);
    await changeTenantStatus(actor, b.ctx.tenant.id, "archive", "Synthetic closing", META);
    await changeTenantStatus(actor, b.ctx.tenant.id, "reactivate", undefined, META);
    expect((await platformDb().tenant.findUniqueOrThrow({ where: { id: b.ctx.tenant.id } })).archivedAt).toBeNull();
  });
});

describe("the SuperAdmin sees the clinic and separates its admin", () => {
  it("shows who and what the owner made, without patients", async () => {
    const actor = await platformActor();
    const o = await clinicWithOwner(actor);
    await installKit(o.ctx, "cardiology", META);
    await visit(o);
    const v = await clinicInside(actor, o.ctx.tenant.id);
    expect(v.people.map((p) => p.roleKeys.slice().sort())).toEqual([["clinic_owner"], ["doctor", "receptionist"]]);
    expect(v.departments).toHaveLength(1);
    expect(v.counts).toMatchObject({ services: 13, priced: 0, templates: 16, medicines: 40, patients: 1 });
    expect(v.use.find((u) => u.section === "doctor")!.count30d).toBe(1);
    expect(v.changes.map((c) => c.action)).toContain("clinic.kit_installed");
    expect(JSON.stringify(v)).not.toContain("Sintetik");
    await expect(clinicInside(await platformActor("PLATFORM_ADMIN"), o.ctx.tenant.id)).rejects.toThrow("errors.forbidden");
  });

  it("the doctor keeps every other role and loses the Admin switch; the new admin has the owner's rights", async () => {
    const actor = await platformActor();
    const o = await clinicWithOwner(actor);
    const tenantId = o.ctx.tenant.id;
    await withAppContext({ tenantId }, async (tx) => {
      const roles = await tx.role.findMany({ where: { tenantId, key: { in: ["doctor", "head_doctor", "receptionist"] } }, select: { id: true } });
      await tx.membershipRole.createMany({ data: roles.map((r) => ({ tenantId, membershipId: o.ctx.membershipId, roleId: r.id })) });
    });
    const before = await clinicContext(o.ownerLogin, o.slug);
    expect(switchableModes(before)).toHaveLength(2);

    const username = uniq("admin");
    await expect(separateAdmin(actor, tenantId, o.ctx.membershipId, { fullName: "Synthetic Admin", username: o.ownerLogin, password: PASSWORD }, META)).rejects.toThrow("errors.usernameTaken");
    await expect(separateAdmin(await platformActor("PLATFORM_ADMIN"), tenantId, o.ctx.membershipId, { fullName: "Synthetic Admin", username, password: PASSWORD }, META)).rejects.toThrow("errors.forbidden");
    await separateAdmin(actor, tenantId, o.ctx.membershipId, { fullName: "Synthetic Admin", username, password: PASSWORD }, META);

    const doctor = await clinicContext(o.ownerLogin, o.slug);
    expect(doctor.roleKeys.slice().sort()).toEqual(["doctor", "head_doctor", "receptionist"]);
    expect(switchableModes(doctor).length).toBeLessThan(2);
    expect(doctor.permissions.has("clinic.settings.manage")).toBe(false);
    for (const p of ["emr.write", "queue.manage", "patients.create", "prescriptions.write"] as const) expect(doctor.permissions.has(p), p).toBe(true);
    const admin = await clinicContext(username, o.slug);
    expect(admin.roleKeys).toEqual(["clinic_owner"]);
    expect(admin.permissions.has("staff.manage") && admin.permissions.has("finance.reports")).toBe(true);
    // Once separated there is nothing to separate.
    await expect(separateAdmin(actor, tenantId, o.ctx.membershipId, { fullName: "Synthetic Admin", username: uniq("admin"), password: PASSWORD }, META)).rejects.toThrow("errors.invalidTransition");
  });
});
