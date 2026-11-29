import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runClinicAdmin } from "../scripts/lib/clinic-admin";
import { createClinicFromSpec } from "../scripts/lib/create-clinic";
import { addStaffMember, listBranches, listStaff } from "@/server/clinic/admin";
import { listDoctors } from "@/server/clinic/doctors";
import { listServices } from "@/server/clinic/resources";
import { addExtraServices, deskCheckIn } from "@/server/reception/desk";
import { loginClinicUser, resolveClinic, validateClinicSession } from "@/server/auth/clinic-auth";
import { platformDb, withAppContext } from "@/server/db";
import { META, PASSWORD, clinicContext, platformActor, uniq } from "./helpers/fixtures";

describe("server task: the owner's administration (go-live of a three-person clinic)", () => {
  it("roles, the owner's own roles, staff out and in, test patients removed — audited, through the app's rules", async () => {
    await platformActor();
    const slug = uniq("farhodadm").toLowerCase();
    const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8"));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "itm-spec-")), "spec.json");
    fs.writeFileSync(file, JSON.stringify({ ...spec, name: "Synthetic Farhod", slug }));
    fs.copyFileSync(path.join("scripts/deploy/clinics", spec.logoFile), path.join(path.dirname(file), spec.logoFile));
    const owner = uniq("owner");
    await createClinicFromSpec(file, owner, "Synthetic Owner Doctor", PASSWORD);
    const octx = await clinicContext(owner, slug);
    const oldDesk = uniq("old");
    await addStaffMember(octx, { fullName: "Synthetic Old Desk", username: oldDesk, password: PASSWORD, roleKeys: ["receptionist", "cashier"] }, META);
    const [branch] = await listBranches(octx);
    const doctorProfileId = (await listDoctors(octx)).find((d) => d.profile)!.profile!.id;
    const services = await listServices(octx);
    const r = await deskCheckIn(octx, { lastName: "Sintetik", firstName: "Sinov", birthDate: "1970", sex: "MALE", doctorProfileId, branchId: branch!.id, serviceIds: [services[0]!.id], payMode: "debt" }, META);
    expect(r.ok).toBe(true);

    const qabul = uniq("qabul");
    const kassa = uniq("kassa");
    const out = await runClinicAdmin(slug, [
      { op: "role-permissions", role: "receptionist", add: ["billing.charge", "vitals.write"] },
      { op: "owner-roles", remove: ["cashier"] },
      { op: "remove-member", login: oldDesk },
      { op: "add-staff", fullName: "Synthetic Qabulxona", login: qabul, roleKeys: ["receptionist"] },
      { op: "add-staff", fullName: "Synthetic Kassa", login: kassa, roleKeys: ["cashier"] },
      { op: "purge-patients" },
    ]);
    expect(out.map((o) => o.op)).toEqual(["role-permissions", "owner-roles", "remove-member", "add-staff", "add-staff", "purge-patients"]);
    expect(out[5]!.detail).toContain("patients 1");

    // New staff sign in with the printed first passwords.
    const qPass = out[3]!.password!;
    const kPass = out[4]!.password!;
    expect((await loginClinicUser(qabul, qPass, META)).ok).toBe(true);
    expect((await loginClinicUser(kassa, kPass, META)).ok).toBe(true);
    expect((await loginClinicUser(oldDesk, PASSWORD, META)).ok).toBe(true); // the account exists, but not in this clinic any more
    const staffNow = (await listStaff(octx)).members;
    expect(staffNow.find((m) => m.user.username === oldDesk)?.status).toBe("REMOVED");

    // The owner: doctor + admin, no till — an extra service from the visit goes to the cashier unpaid.
    const after = await clinicContext(owner, slug);
    expect(after.roleKeys).toEqual(expect.arrayContaining(["clinic_owner", "doctor", "head_doctor"]));
    expect(after.roleKeys).not.toContain("cashier");
    expect(after.permissions.has("billing.payment")).toBe(false);
    const ql = await loginClinicUser(qabul, qPass, META);
    if (!ql.ok) throw new Error("qabul login");
    const q = (await resolveClinic((await validateClinicSession(ql.token))!, slug))!;
    expect([q.permissions.has("billing.charge"), q.permissions.has("vitals.write"), q.permissions.has("emr.read")]).toEqual([true, true, false]);
    const r2 = await deskCheckIn(q, { lastName: "Sintetik", firstName: "Ikki", birthDate: "1980", sex: "FEMALE", doctorProfileId, branchId: branch!.id, serviceIds: [services[0]!.id], SYSTOLIC_BP: "130" }, META);
    if (!r2.ok) throw new Error("duplicate");
    expect(r2.vitalsSaved).toBe(true);
    const inv = await addExtraServices(after, { patientId: r2.patientId, branchId: branch!.id, serviceIds: [services[1]!.id], payMode: "full", method: "CASH" }, META);
    const paid = await withAppContext({ tenantId: after.tenant.id, userId: after.principal.user.id }, (tx) => tx.invoice.findUniqueOrThrow({ where: { id: inv }, select: { paidMinor: true, status: true } }));
    expect(paid).toEqual({ paidMinor: 0n, status: "ISSUED" });

    // Queue numbers start again at 1 after the purge (the first patient today is now #1).
    expect(r2.queueNumber).toBe(1);
    const audit = await platformDb().$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "AuditEvent" WHERE "tenantId" = ${after.tenant.id}::uuid AND action = 'clinic.server_task'`;
    expect(Number(audit[0]!.n)).toBe(1);
    // Unknown permissions or roles are refused before anything runs.
    await expect(runClinicAdmin(slug, [{ op: "role-permissions", role: "receptionist", add: ["everything"] }])).rejects.toThrow();
  });

  it("set-login: the clinic's chosen logins and passwords for owner, desk and till; sessions out; audited without values", async () => {
    await platformActor();
    const slug = uniq("setlogin").toLowerCase();
    const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8"));
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "itm-spec-")), "spec.json");
    fs.writeFileSync(file, JSON.stringify({ ...spec, name: "Synthetic SetLogin", slug }));
    fs.copyFileSync(path.join("scripts/deploy/clinics", spec.logoFile), path.join(path.dirname(file), spec.logoFile));
    const owner = uniq("owner");
    await createClinicFromSpec(file, owner, "Synthetic Owner Doctor", PASSWORD);
    const octx = await clinicContext(owner, slug);
    const desk = uniq("desk");
    const till = uniq("till");
    await addStaffMember(octx, { fullName: "Synthetic Desk", username: desk, password: PASSWORD, roleKeys: ["receptionist"] }, META);
    await addStaffMember(octx, { fullName: "Synthetic Till", username: till, password: PASSWORD, roleKeys: ["cashier"] }, META);
    const oldSession = await loginClinicUser(desk, PASSWORD, META);
    if (!oldSession.ok) throw new Error("desk login");

    const [o2, d2, t2] = [uniq("ownernew").toLowerCase(), uniq("desknew").toLowerCase(), uniq("tillnew").toLowerCase()];
    const out = await runClinicAdmin(slug, [
      { op: "set-login", role: "clinic_owner", newLogin: o2, password: "Synthetic-owner-1" },
      // The owner also holds the receptionist role; "role" picks the one non-owner member.
      { op: "set-login", role: "receptionist", newLogin: d2, password: "Synthetic-desk-1" },
      { op: "set-login", login: till, newLogin: t2, password: "Synthetic-till-1" },
    ]);
    expect(out.map((o) => o.detail)).toEqual([`${owner.toLowerCase()} -> ${o2} (new password)`, `${desk.toLowerCase()} -> ${d2} (new password)`, `${till.toLowerCase()} -> ${t2} (new password)`]);
    expect(JSON.stringify(out)).not.toContain("Synthetic-");

    for (const [login, pw] of [[o2, "Synthetic-owner-1"], [d2, "Synthetic-desk-1"], [t2, "Synthetic-till-1"]]) expect((await loginClinicUser(login!, pw!, META)).ok).toBe(true);
    expect((await loginClinicUser(desk, PASSWORD, META)).ok).toBe(false);
    expect(await validateClinicSession(oldSession.token)).toBeNull();
    // The owner keeps the clinic (same account, same roles).
    const ol = await loginClinicUser(o2, "Synthetic-owner-1", META);
    if (!ol.ok) throw new Error("owner login");
    expect((await resolveClinic((await validateClinicSession(ol.token))!, slug))!.roleKeys).toContain("clinic_owner");

    const tenantId = octx.tenant.id;
    const rows = await platformDb().$queryRaw<{ metadata: unknown }[]>`SELECT metadata FROM "AuditEvent" WHERE "tenantId" = ${tenantId}::uuid AND action = 'membership.login_set'`;
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toMatch(/Synthetic-|desknew|tillnew|ownernew/i);

    // Refused before anything changes: a taken login, an ambiguous or unknown member, a short password.
    await expect(runClinicAdmin(slug, [{ op: "set-login", login: d2, newLogin: t2 }])).rejects.toThrow("already taken");
    await expect(runClinicAdmin(slug, [{ op: "set-login", role: "doctor", password: "Synthetic-x-12" }])).rejects.toThrow("active members match");
    await expect(runClinicAdmin(slug, [{ op: "set-login", login: t2, password: "short" }])).rejects.toThrow();
    expect((await loginClinicUser(t2, "Synthetic-till-1", META)).ok).toBe(true);
  });
});
