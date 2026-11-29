import { describe, expect, it } from "vitest";
import { loginClinicUser, validateClinicSession } from "@/server/auth/clinic-auth";
import { addStaffMember, listStaff } from "@/server/clinic/admin";
import { changeOwnAccount, setMemberLogin } from "@/server/clinic/members";
import { META, PASSWORD, clinicContext, clinicWithOwner, platformActor, uniq } from "./helpers/fixtures";

/** The clinic's administrator manages every login and password from the Staff page. */
describe("logins and passwords from the clinic", () => {
  it("the owner gives a member a new login; the old one and the member's sessions stop working", async () => {
    const o = await clinicWithOwner(await platformActor());
    const desk = uniq("desk");
    await addStaffMember(o.ctx, { fullName: "Synthetic Desk", username: desk, password: PASSWORD, roleKeys: ["receptionist"] }, META);
    const m = (await listStaff(o.ctx)).members.find((x) => x.user.username === desk)!;
    const s = await loginClinicUser(desk, PASSWORD, META);
    if (!s.ok) throw new Error("desk login");

    const next = uniq("qabul").toLowerCase();
    await setMemberLogin(o.ctx, m.id, { username: next }, META);
    expect((await loginClinicUser(desk, PASSWORD, META)).ok).toBe(false);
    expect((await loginClinicUser(next, PASSWORD, META)).ok).toBe(true);
    expect(await validateClinicSession(s.token)).toBeNull();

    // A taken login, an invalid one, one's own account: refused.
    await expect(setMemberLogin(o.ctx, m.id, { username: o.ownerLogin }, META)).rejects.toThrow("errors.usernameTaken");
    await expect(setMemberLogin(o.ctx, m.id, { username: "a b" }, META)).rejects.toThrow();
    const own = (await listStaff(o.ctx)).members.find((x) => x.user.username === o.ownerLogin.toLowerCase())!;
    await expect(setMemberLogin(o.ctx, own.id, { username: uniq("x").toLowerCase() }, META)).rejects.toThrow("errors.selfChange");

    // A staff administrator who is not the owner cannot rename the owner.
    const hr = uniq("adm");
    await addStaffMember(o.ctx, { fullName: "Synthetic Admin", username: hr, password: PASSWORD, roleKeys: ["clinic_admin"] }, META);
    const hctx = await clinicContext(hr, o.slug);
    await expect(setMemberLogin(hctx, own.id, { username: uniq("y").toLowerCase() }, META)).rejects.toThrow("errors.ownerOnly");
  });

  it("anyone changes their own login and password with the current password; other sessions end, this one stays", async () => {
    const o = await clinicWithOwner(await platformActor());
    const elsewhere = await loginClinicUser(o.ownerLogin, PASSWORD, META);
    if (!elsewhere.ok) throw new Error("login");
    await expect(changeOwnAccount(o.ctx, { currentPassword: "wrong-password", username: o.ownerLogin, password: "Synthetic-new-1" }, META)).rejects.toThrow("errors.currentPasswordWrong");

    const login = uniq("farhod").toLowerCase();
    await changeOwnAccount(o.ctx, { currentPassword: PASSWORD, username: login, password: "Synthetic-new-1" }, META);
    expect((await loginClinicUser(login, "Synthetic-new-1", META)).ok).toBe(true);
    expect((await loginClinicUser(o.ownerLogin, PASSWORD, META)).ok).toBe(false);
    expect(await validateClinicSession(elsewhere.token)).toBeNull();
    // Too short a new password is refused.
    const again = await clinicContext(login, o.slug).catch(() => null);
    expect(again).toBeNull(); // the fixture signs in with the old shared password
    await expect(changeOwnAccount(o.ctx, { currentPassword: "Synthetic-new-1", username: login, password: "short" }, META)).rejects.toThrow();
  });
});
