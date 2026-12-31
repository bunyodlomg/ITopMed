import fs from "node:fs";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { usualDayStart } from "@/server/clinic/doctors";
import { applyPendingSetup } from "@/server/clinic/practice";
import { addWorker } from "@/server/clinic/structure";
import { withAppContext } from "@/server/db";
import { createClinicWithOwner } from "@/server/tenancy/provisioning";
import { META, PASSWORD, clinicContext, platformActor, uniq } from "./helpers/fixtures";

const SQL = fs.readFileSync("prisma/migrations/20261231120000_farhod_day_starts_at_eight/migration.sql", "utf8");

async function officeWithDoctor() {
  const slug = uniq("kardio");
  const ownerUsername = uniq("owner");
  await createClinicWithOwner(
    await platformActor(),
    { name: `Synthetic ${slug}`, slug, defaultLocale: "uz-Latn", timezone: "Asia/Tashkent", planCode: "enterprise", ownerFullName: "Synthetic Cardiologist", ownerUsername, ownerPassword: PASSWORD, taxId: "", contactPhone: "", practiceType: "SOLO_PRACTICE", focusSpecialty: "cardiology", ownerIsDoctor: "on", ownerFrontDesk: "on" },
    META,
  );
  const first = await clinicContext(ownerUsername, slug);
  expect(await usualDayStart(first)).toBe("09:00"); // no hours yet
  await applyPendingSetup(first, META);
  return clinicContext(ownerUsername, slug);
}

const hours = (tenantId: string, own: string) =>
  withAppContext({ tenantId }, async (tx) => {
    const rows = await tx.workSchedule.findMany({ where: { tenantId }, include: { doctor: { select: { membershipId: true } } }, orderBy: [{ weekday: "asc" }, { startMinute: "asc" }] });
    const view = (mine: boolean) => rows.filter((r) => (r.doctor.membershipId === own) === mine).map((r) => [r.weekday, r.startMinute, r.endMinute]);
    return { owner: view(true), others: view(false) };
  });

describe("the owner-doctor's day starts at 8:00", () => {
  it("moves only the standard 9:00 of that clinic's owner; the forms then offer 8:00", async () => {
    const [o, other] = [await officeWithDoctor(), await officeWithDoctor()];
    await addWorker(o, { fullName: "Synthetic Doctor", username: uniq("dr"), password: PASSWORD, workplace: "doctor", specialty: "cardiology", days: "mon_fri", start: "09:00", end: "13:00" }, META);
    // Monday was set by hand to 10:00.
    await withAppContext({ tenantId: o.tenant.id }, (tx) => tx.workSchedule.updateMany({ where: { tenantId: o.tenant.id, weekday: 1, doctor: { membershipId: o.membershipId } }, data: { startMinute: 600 } }));

    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    expect(SQL).toContain("'farhod-medservis'");
    const run = await db.query(SQL.replace("'farhod-medservis'", `'${o.tenant.slug}'`)).finally(() => db.end());
    expect(run.rowCount).toBe(4);

    const after = await hours(o.tenant.id, o.membershipId);
    expect(after.owner).toEqual([[1, 600, 1080], ...[2, 3, 4, 5].map((d) => [d, 480, 1080])]);
    expect(after.others).toEqual([1, 2, 3, 4, 5].map((d) => [d, 540, 780]));
    expect((await hours(other.tenant.id, other.membershipId)).owner).toEqual([1, 2, 3, 4, 5].map((d) => [d, 540, 1080]));

    expect(await usualDayStart(other)).toBe("09:00");
    await withAppContext({ tenantId: o.tenant.id }, (tx) => tx.workSchedule.deleteMany({ where: { tenantId: o.tenant.id, doctor: { membershipId: { not: o.membershipId } } } }));
    expect(await usualDayStart(o)).toBe("08:00");
  });
});
