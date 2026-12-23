import pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { addStaffMember, createBranch, listStaff } from "@/server/clinic/admin";
import { setMemberStatus } from "@/server/clinic/members";
import { platformDb } from "@/server/db";
import { billingOverview, generateMonthlyInvoices, suspendExpiredTrials, suspendOverdueClinics, updateBillingSettings } from "@/server/platform/billing";
import { listPlans, updatePlan } from "@/server/platform/plans";
import { changeSubscriptionPlan, changeTenantStatus, extendTrial, startBilling } from "@/server/tenancy/provisioning";
import { META, PASSWORD, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

// Synthetic plans, clinics and amounts only.
const DAY = 86_400_000;
const REASON = "Synthetic reason for the test";

async function sql(q: string, args: unknown[]) {
  const c = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await c.connect();
  try {
    await c.query(q, args);
  } finally {
    await c.end();
  }
}

/** A plan of its own, so prices and limits do not touch other tests. */
async function ownPlan() {
  const code = uniq("plan");
  await sql(`INSERT INTO "Plan" (id, code, name, modules, "trialDays", "updatedAt") SELECT gen_random_uuid(), $1, name, modules, 14, now() FROM "Plan" WHERE code = 'enterprise'`, [code]);
  return code;
}

async function setup() {
  const admin = await platformActor();
  const o = await clinicWithOwner(admin);
  const code = await ownPlan();
  await changeSubscriptionPlan(admin, o.tenantId, code, META);
  return { admin, o, code };
}

const plan = (extra: Record<string, unknown> = {}) => ({ price: "500 000", maxUsers: "", maxBranches: "", trialDays: "14", ...extra });
const tenant = (id: string) => platformDb().tenant.findUniqueOrThrow({ where: { id }, include: { subscription: true } });

afterEach(() => sql(`UPDATE "BillingSettings" SET "stopExpiredTrials" = false, "autoSuspend" = true`, []));

describe("from trial to paying clinic", () => {
  it("an activated clinic is billed, and not overdue at once when activated late in the month", async () => {
    const { admin, o, code } = await setup();
    await updatePlan(admin, code, plan(), META);
    const now = new Date("2026-03-28T10:00:00Z");
    await generateMonthlyInvoices(now);
    expect(await platformDb().clinicInvoice.count({ where: { tenantId: o.tenantId } })).toBe(0); // still on trial

    await changeTenantStatus(admin, o.tenantId, "activate", undefined, META);
    expect((await tenant(o.tenantId)).subscription).toMatchObject({ status: "ACTIVE", trialEndsAt: null });
    await generateMonthlyInvoices(now);
    const inv = await platformDb().clinicInvoice.findMany({ where: { tenantId: o.tenantId } });
    expect(inv.map((i) => [i.amountMinor, i.dueDate.toISOString().slice(0, 10)])).toEqual([[50_000_000n, "2026-04-07"]]);
  });

  it("a clinic activated before the fix is listed as not billed until billing is started", async () => {
    const { admin, o } = await setup();
    await sql(`UPDATE "Tenant" SET status = 'ACTIVE' WHERE id = $1`, [o.tenantId]);
    const row = async () => (await billingOverview(admin)).rows.find((r) => r.tenant.id === o.tenantId)!;
    expect((await row()).notBilled).toBe(true);
    await expect(startBilling(await platformActor("SUPPORT"), o.tenantId, META)).rejects.toThrow("errors.forbidden");
    await startBilling(admin, o.tenantId, META);
    expect((await row()).notBilled).toBe(false);
    await expect(startBilling(admin, o.tenantId, META)).rejects.toThrow("errors.invalidTransition");
  });

  it("a finished trial is shown, can be extended, and stops the clinic only when switched on", async () => {
    const { admin, o } = await setup();
    const later = new Date(Date.now() + 15 * DAY);
    expect((await billingOverview(admin, later)).rows.find((r) => r.tenant.id === o.tenantId)!.trialOver).toBe(true);
    expect(await suspendExpiredTrials(later)).toBe(0);
    expect((await tenant(o.tenantId)).status).toBe("TRIAL");

    await updateBillingSettings(admin, { dueDays: "10", suspendAfterDays: "15", autoSuspend: "on", stopExpiredTrials: "on" }, META);
    await expect(extendTrial(admin, o.tenantId, "0", META)).rejects.toThrow("validation.range");
    await extendTrial(admin, o.tenantId, "10", META); // 14 + 10 days
    await suspendExpiredTrials(later);
    expect((await tenant(o.tenantId)).status).toBe("TRIAL");
    await suspendExpiredTrials(new Date(Date.now() + 25 * DAY));
    expect(await tenant(o.tenantId)).toMatchObject({ status: "SUSPENDED", subscription: { status: "SUSPENDED" } });
  });
});

describe("reactivating a clinic that owes money", () => {
  it("gives it a week before automatic suspension may stop it again", async () => {
    const { admin, o, code } = await setup();
    await updatePlan(admin, code, plan(), META);
    await changeTenantStatus(admin, o.tenantId, "activate", undefined, META);
    await generateMonthlyInvoices(new Date(Date.now() - 60 * DAY));
    await suspendOverdueClinics();
    expect((await tenant(o.tenantId)).status).toBe("SUSPENDED");

    await changeTenantStatus(admin, o.tenantId, "reactivate", undefined, META);
    await suspendOverdueClinics();
    expect((await tenant(o.tenantId)).status).toBe("ACTIVE");
    await suspendOverdueClinics(new Date(Date.now() + 8 * DAY));
    expect((await tenant(o.tenantId)).status).toBe("SUSPENDED");
    await expect(changeTenantStatus(admin, o.tenantId, "suspend", REASON, META)).rejects.toThrow("errors.invalidTransition");
  });
});

describe("plan prices and limits", () => {
  it("only the SuperAdmin changes a plan, and a new price for running clinics needs confirmation", async () => {
    const { admin, o, code } = await setup();
    await expect(updatePlan(await platformActor("BILLING"), code, plan(), META)).rejects.toThrow("errors.forbidden");
    await expect(updatePlan(admin, code, plan({ price: "abc" }), META)).rejects.toThrow("validation.amount");
    await expect(updatePlan(admin, code, plan({ maxUsers: "0" }), META)).rejects.toThrow();
    await changeTenantStatus(admin, o.tenantId, "activate", undefined, META);
    await expect(updatePlan(admin, code, plan(), META)).rejects.toThrow("validation.confirmRequired");
    await updatePlan(admin, code, plan({ confirm: "yes", maxUsers: "7" }), META);
    expect((await listPlans(admin)).find((p) => p.code === code)).toMatchObject({ priceMonthlyMinor: 50_000_000n, maxUsers: 7, maxBranches: null, billedClinics: 1 });
  });

  it("the clinic cannot add staff or branches past its plan; raising the limit lets it", async () => {
    const { admin, o, code } = await setup();
    await updatePlan(admin, code, plan({ maxUsers: "2", maxBranches: "1" }), META);
    const add = () => addStaffMember(o.ctx, { fullName: "Synthetic Nurse", username: uniq("n"), password: PASSWORD, roleKeys: ["nurse"] }, META);
    await add();
    await expect(add()).rejects.toThrow("errors.planStaffLimit");
    await expect(createBranch(o.ctx, { name: "Second", address: "", phone: "" }, META)).rejects.toThrow("errors.planBranchLimit");

    // A suspended person frees a place; coming back needs one.
    const nurse = (await listStaff(o.ctx)).members.find((m) => m.id !== o.ctx.membershipId)!;
    await setMemberStatus(o.ctx, nurse.id, "suspend", META);
    await add();
    await expect(setMemberStatus(o.ctx, nurse.id, "reactivate", META)).rejects.toThrow("errors.planStaffLimit");

    await updatePlan(admin, code, plan({ maxUsers: "3", maxBranches: "2" }), META);
    await setMemberStatus(o.ctx, nurse.id, "reactivate", META);
    await createBranch(o.ctx, { name: "Second", address: "", phone: "" }, META);
  });
});
