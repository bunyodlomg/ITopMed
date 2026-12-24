import { describe, expect, it } from "vitest";
import type { PlatformPrincipal } from "@/server/auth/platform-auth";
import { applyPendingSetup } from "@/server/clinic/practice";
import { listServices } from "@/server/clinic/resources";
import { listTemplates } from "@/server/clinic/templates";
import { platformDb } from "@/server/db";
import { createNetwork, listNetworks, setTenantNetwork } from "@/server/platform/networks";
import { createPlatformAccount } from "@/server/platform/staff";
import { uuidv7 } from "@/server/security/crypto";
import { listGrantsForPlatform } from "@/server/support/access";
import { suggestPassword } from "@/server/security/password";
import { changeTenantStatus, createClinicWithOwner, getTenantDetail, listTenants, platformOverview } from "@/server/tenancy/provisioning";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

function clinicForm(extra: Record<string, string> = {}) {
  const slug = uniq("kardio");
  return {
    slug,
    raw: {
      name: `Synthetic Cardio ${slug}`,
      slug,
      defaultLocale: "uz-Latn",
      timezone: "Asia/Tashkent",
      planCode: "enterprise",
      ownerFullName: "Synthetic Cardiologist",
      ownerUsername: uniq("owner"),
      taxId: "",
      contactPhone: "",
      practiceType: "SOLO_PRACTICE",
      focusSpecialty: "cardiology",
      ownerIsDoctor: "on",
      ownerFrontDesk: "on",
      ownerPassword: PASSWORD,
      ...extra,
    },
  };
}

/** A network admin as it looks after sign-in (synthetic). */
async function networkAdmin(networkId: string): Promise<PlatformPrincipal> {
  const id = uuidv7();
  const username = uniq("netadmin");
  await platformDb().platformUser.create({ data: { id, username, fullName: "Synthetic Network Admin", role: "NETWORK_ADMIN", networkId, status: "ACTIVE" } });
  return { sessionId: "test", user: { id, username, fullName: "Synthetic Network Admin", role: "NETWORK_ADMIN", locale: "en", networkId } };
}

describe("clinic created ready for its field", () => {
  it("owner account with the admin's password; cardiology office finished on the owner's first visit", async () => {
    const admin = await platformActor();
    const { slug, raw } = clinicForm();
    const r = await createClinicWithOwner(admin, raw, META);

    const before = await platformDb().tenant.findUniqueOrThrow({ where: { id: r.tenantId }, include: { modules: true } });
    expect(before.practiceType).toBe("SOLO_PRACTICE");
    expect(before.modules.find((m) => m.moduleKey === "dental")?.enabled).toBe(false); // solo office stays simple
    expect(before.modules.find((m) => m.moduleKey === "laboratory")?.enabled).toBe(false);

    // The owner signs in with exactly the password the admin set.
    const ctx = await clinicContext(raw.ownerUsername, slug);
    expect(await applyPendingSetup(ctx, META)).toBe(true);
    expect(await applyPendingSetup(ctx, META)).toBe(false); // once

    const fresh = await clinicContext(raw.ownerUsername, slug);
    expect(fresh.roleKeys).toEqual(expect.arrayContaining(["clinic_owner", "doctor", "receptionist", "cashier"]));
    const codes = (await listServices(fresh)).map((s) => s.code);
    expect(codes).toEqual(expect.arrayContaining(["CARD-CONSULT", "ECG", "CARD-ECHO", "CARD-HOLTER"]));
    expect((await listTemplates(fresh)).length).toBe(20); // the cardiology set's 16 and four general ones
    expect(fresh.modules.has("laboratory")).toBe(false); // the set does not switch on what a solo office left out
  });

  it("a taken owner login is refused before anything is created; the existing account keeps its password", async () => {
    const admin = await platformActor();
    const first = clinicForm();
    await createClinicWithOwner(admin, first.raw, META);
    const second = clinicForm({ ownerUsername: first.raw.ownerUsername, ownerPassword: "Other-Passw0rd-123" });
    await expect(createClinicWithOwner(admin, second.raw, META)).rejects.toThrow("errors.usernameTaken");
    expect(await platformDb().tenant.findUnique({ where: { slug: second.slug } })).toBeNull();
    await expect(clinicContext(first.raw.ownerUsername, first.slug)).resolves.toBeTruthy(); // old password still works
  });

  it("weak owner passwords are refused before anything is created", async () => {
    const admin = await platformActor();
    const { slug, raw } = clinicForm({ ownerPassword: "short1" });
    await expect(createClinicWithOwner(admin, raw, META)).rejects.toThrow();
    expect(await platformDb().tenant.findUnique({ where: { slug } })).toBeNull();
  });

  it("suggested passwords meet the policy", () => {
    for (let i = 0; i < 20; i++) expect(suggestPassword()).toMatch(/^[a-z]{4}[2-9]{4}$/);
  });
});

describe("networks and network admins", () => {
  it("a network admin sees and manages only their network's clinics", async () => {
    const admin = await platformActor();
    const networkId = await createNetwork(admin, { name: `Synthetic Network ${uniq("n")}` }, META);
    const inside = await clinicWithOwner(admin);
    const outside = await clinicWithOwner(admin);
    await setTenantNetwork(admin, inside.tenantId, networkId, META);

    const na = await networkAdmin(networkId);
    const ids = (await listTenants(na)).map((t) => t.id);
    expect(ids).toContain(inside.tenantId);
    expect(ids).not.toContain(outside.tenantId);
    expect(await getTenantDetail(na, outside.tenantId)).toBeNull();
    await expect(changeTenantStatus(na, outside.tenantId, "suspend", "Synthetic reason", META)).rejects.toThrow("errors.notFound");
    // Support-access requests of another network's clinic are not theirs to read either.
    await expect(listGrantsForPlatform(na, outside.tenantId)).rejects.toThrow("errors.notFound");
    expect(await listGrantsForPlatform(na, inside.tenantId)).toEqual([]);
    await changeTenantStatus(na, inside.tenantId, "suspend", "Synthetic reason", META);
    expect((await platformOverview(na)).counts.SUSPENDED).toBe(1);

    // Clinics a network admin creates always land in their network, whatever the form says.
    const { raw } = clinicForm({ networkId: uuidv7() });
    const r = await createClinicWithOwner(na, raw, META);
    expect((await platformDb().tenant.findUniqueOrThrow({ where: { id: r.tenantId } })).networkId).toBe(networkId);

    // No network management, no staff management.
    await expect(listNetworks(na)).rejects.toThrow("errors.forbidden");
    await expect(createPlatformAccount(na, { username: uniq("x"), fullName: "X Y", role: "SUPPORT", password: PASSWORD }, META)).rejects.toThrow("errors.forbidden");
  });

  it("the super admin appoints a network admin with a password; the role requires a network", async () => {
    const admin = await platformActor();
    const networkId = await createNetwork(admin, { name: `Synthetic Network ${uniq("n")}` }, META);
    const username = uniq("netadmin");
    const r = await createPlatformAccount(admin, { username, fullName: "Synthetic Franchise Owner", role: "NETWORK_ADMIN", networkId, password: PASSWORD }, META);
    expect(r.username).toBe(username);
    const u = await platformDb().platformUser.findUniqueOrThrow({ where: { username } });
    expect(u.email).toBeNull();
    expect(u.role).toBe("NETWORK_ADMIN");
    expect(u.networkId).toBe(networkId);
    await expect(createPlatformAccount(admin, { username: uniq("n2"), fullName: "No Network", role: "NETWORK_ADMIN", password: PASSWORD }, META)).rejects.toThrow();
    await expect(createPlatformAccount(admin, { username: uniq("n3"), fullName: "Support With Network", role: "SUPPORT", networkId, password: PASSWORD }, META)).rejects.toThrow();
    await expect(createPlatformAccount(admin, { username, fullName: "Same Login", role: "SUPPORT", password: PASSWORD }, META)).rejects.toThrow("errors.usernameTaken");
  });

  it("the Network table is closed to clinics", async () => {
    const admin = await platformActor();
    const c = await clinicWithOwner(admin);
    const { withAppContext } = await import("@/server/db");
    await expect(withAppContext({ tenantId: c.tenantId, userId: c.ctx.principal.user.id }, (tx) => tx.$queryRawUnsafe(`SELECT count(*) FROM "Network"`))).rejects.toThrow(/permission denied/);
  });
});
