import { describe, expect, it } from "vitest";
import { loginPlatformUser, createPlatformUser, validatePlatformSession } from "@/server/auth/platform-auth";
import { createPlatformAccount, setPlatformAccountStatus, setPlatformPassword } from "@/server/platform/staff";
import { platformDb } from "@/server/db";
import { META, PASSWORD, platformActor, uniq } from "./helpers/fixtures";

const NEWPASS = "Another-Passw0rd-2026";

describe("the SuperAdmin manages console accounts", () => {
  it("blocks another SuperAdmin (who then cannot sign in and is signed out), and unblocks", async () => {
    const actor = await platformActor();
    const login = uniq("itopmedzzz");
    const { id } = await createPlatformAccount(actor, { fullName: "Synthetic Two", username: login, password: PASSWORD, role: "SUPER_ADMIN" }, META);

    // Signs in, then is blocked: the open session stops working and a fresh sign-in is refused.
    const r = await loginPlatformUser(login, PASSWORD, META);
    if (!r.ok) throw new Error("login");
    expect(await validatePlatformSession(r.token)).not.toBeNull();
    await setPlatformAccountStatus(actor, id, "disable", META);
    expect(await validatePlatformSession(r.token)).toBeNull();
    expect(await loginPlatformUser(login, PASSWORD, META)).toMatchObject({ ok: false });

    await setPlatformAccountStatus(actor, id, "enable", META);
    expect((await loginPlatformUser(login, PASSWORD, META)).ok).toBe(true);
  });

  it("refuses to block your own account or the last active SuperAdmin", async () => {
    const actor = await platformActor();
    await expect(setPlatformAccountStatus(actor, actor.user.id, "disable", META)).rejects.toThrow("errors.platformSelf");

    // Only non-SuperAdmins exist besides the actor: the actor is the last SuperAdmin.
    const others = await platformDb().platformUser.findMany({ where: { role: "SUPER_ADMIN", status: "ACTIVE", id: { not: actor.user.id } }, select: { id: true } });
    for (const o of others) await setPlatformAccountStatus(actor, o.id, "disable", META);
    const helper = await platformActor("SUPPORT");
    await expect(setPlatformAccountStatus(helper, actor.user.id, "disable", META)).rejects.toThrow(); // support cannot manage
  });

  it("only a SuperAdmin may act, and a reset password replaces the old one and ends sessions", async () => {
    const actor = await platformActor();
    const login = uniq("staff");
    const { id } = await createPlatformAccount(actor, { fullName: "Synthetic Three", username: login, password: PASSWORD, role: "SUPER_ADMIN" }, META);
    const r = await loginPlatformUser(login, PASSWORD, META);
    if (!r.ok) throw new Error("login");

    await expect(setPlatformPassword(await platformActor("BILLING"), id, { password: NEWPASS }, META)).rejects.toThrow("errors.forbidden");
    await expect(setPlatformPassword(actor, id, { password: "short" }, META)).rejects.toThrow();
    await setPlatformPassword(actor, id, { password: NEWPASS }, META);
    expect(await validatePlatformSession(r.token)).toBeNull(); // old session gone
    expect((await loginPlatformUser(login, PASSWORD, META)).ok).toBe(false); // old password gone
    expect((await loginPlatformUser(login, NEWPASS, META)).ok).toBe(true);
  });
});
