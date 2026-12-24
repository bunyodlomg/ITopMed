"use server";

import { deleteClinic } from "@/server/platform/clinic-delete";
import { separateAdmin } from "@/server/platform/clinic-inside";
import { setClinicLogin } from "@/server/platform/clinic-logins";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import type { FormState } from "@/lib/form-state";
import { loginSchema } from "@/lib/validation";
import { LOCALE_COOKIE, isLocale } from "@/i18n/config";
import { toFormState } from "@/server/actions-util";
import { clearAdminCookie, readAdminToken, setAdminSessionCookie } from "@/server/auth/cookies";
import { requirePlatform } from "@/server/auth/guards";
import { loginPlatformUser, logoutPlatform, validatePlatformSession } from "@/server/auth/platform-auth";
import { createNetwork, setTenantNetwork } from "@/server/platform/networks";
import { connectClinicBot, disconnectClinicBot } from "@/server/telegram/clinic-bot";
import { generateMonthlyInvoices, recordClinicPayment, suspendExpiredTrials, suspendOverdueClinics, updateBillingSettings, voidClinicInvoice, voidClinicPayment } from "@/server/platform/billing";
import { updatePlan } from "@/server/platform/plans";
import { createPlatformAccount, setPlatformAccountStatus, setPlatformPassword, type PlatformAccountAction } from "@/server/platform/staff";
import { platformDb } from "@/server/db";
import { requestMeta } from "@/server/http";
import { requestSupportAccess } from "@/server/support/access";
import {
  changeSubscriptionPlan,
  changeTenantStatus,
  createClinicWithOwner,
  extendTrial,
  setTenantModule,
  startBilling,
  type LifecycleAction,
} from "@/server/tenancy/provisioning";

// ───────────── Authentication ─────────────

export async function adminLoginAction(_: FormState, fd: FormData): Promise<FormState> {
  const parsed = loginSchema.safeParse({ username: fd.get("username"), password: fd.get("password") });
  if (!parsed.success) return { message: "auth.invalid", values: { username: String(fd.get("username") ?? "") } };
  const r = await loginPlatformUser(parsed.data.username, parsed.data.password, await requestMeta());
  if (!r.ok) return { message: `auth.${r.reason === "rate_limited" ? "rateLimited" : r.reason}`, values: { username: parsed.data.username } };
  // The console is the SuperAdmin's alone: other platform accounts are signed straight out again.
  const p = await validatePlatformSession(r.token);
  if (p?.user.role !== "SUPER_ADMIN") {
    await logoutPlatform(r.token);
    return { message: "auth.consoleSuperOnly", values: { username: parsed.data.username } };
  }
  await setAdminSessionCookie(r.token);
  if (isLocale(r.locale)) (await cookies()).set(LOCALE_COOKIE, r.locale, { path: "/", maxAge: 31536000, sameSite: "lax" });
  redirect("/admin");
}

export async function adminLogoutAction() {
  await logoutPlatform(await readAdminToken());
  await clearAdminCookie();
  redirect("/admin/login");
}

// ───────────── Clinics ─────────────

export async function createClinicAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.create");
  let result: Awaited<ReturnType<typeof createClinicWithOwner>>;
  try {
    result = await createClinicWithOwner(actor, Object.fromEntries(fd.entries()), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin/clinics");
  // The password is never put in the URL: the admin typed or copied it on the form.
  redirect(`/admin/clinics/${result.tenantId}?created=ready`);
}

export async function tenantStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.lifecycle");
  const tenantId = String(fd.get("tenantId"));
  const action = String(fd.get("lifecycle")) as LifecycleAction;
  if (!["activate", "suspend", "reactivate", "archive"].includes(action)) return { message: "errors.invalidInput" };
  try {
    await changeTenantStatus(actor, tenantId, action, String(fd.get("reason") ?? ""), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, message: "admin.clinicDetail.statusChanged", nonce: Date.now() };
}

export async function moduleAction(fd: FormData) {
  const actor = await requirePlatform("modules.manage");
  const tenantId = String(fd.get("tenantId"));
  await setTenantModule(actor, tenantId, String(fd.get("moduleKey")), fd.get("enabled") === "true", await requestMeta());
  revalidatePath(`/admin/clinics/${tenantId}`);
}

export async function planAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  const tenantId = String(fd.get("tenantId"));
  try {
    await changeSubscriptionPlan(actor, tenantId, String(fd.get("planCode")), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, message: "admin.clinicDetail.saved", nonce: Date.now() };
}

/** The clinic's own Telegram bot (notifications, Mini App, website sign-in). Tokens are never echoed back. */
export async function clinicBotAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  try {
    if (fd.get("op") === "disconnect") await disconnectClinicBot(actor, tenantId, await requestMeta());
    else await connectClinicBot(actor, tenantId, { token: fd.get("token") }, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, nonce: Date.now() };
}

/** A clinic member's login and/or password, set by the SuperAdmin (e.g. the owner's password is lost). */
export async function clinicLoginAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  try {
    await setClinicLogin(actor, tenantId, String(fd.get("membershipId") ?? ""), { username: fd.get("username"), password: fd.get("password") ?? "" }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, message: "admin.clinicLogins.saved", nonce: Date.now() };
}

/** The clinic's admin gets a login of their own; the doctor keeps the doctor's program only. */
export async function separateAdminAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  let r: Awaited<ReturnType<typeof separateAdmin>>;
  try {
    r = await separateAdmin(actor, tenantId, String(fd.get("membershipId") ?? ""), { fullName: fd.get("fullName"), username: fd.get("username"), password: fd.get("password") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, message: "admin.inside.separated", messageValues: { username: r.username }, nonce: Date.now() };
}

/** Deletes a clinic with everything in it (SuperAdmin; its address typed to confirm). */
export async function deleteClinicAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("tenants.lifecycle");
  try {
    await deleteClinic(actor, String(fd.get("tenantId") ?? ""), { confirm: fd.get("confirm") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin", "layout");
  redirect("/admin/clinics?deleted=1");
}

// ───────────── Billing of clinics (SuperAdmin) ─────────────

export async function recordPaymentAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  try {
    await recordClinicPayment(actor, tenantId, { amount: fd.get("amount"), method: fd.get("method"), receivedOn: fd.get("receivedOn"), note: fd.get("note") ?? "" }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  revalidatePath("/admin");
  return { ok: true, message: "admin.billing.paymentSaved", nonce: Date.now() };
}

export async function voidBillingEntryAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  if (fd.get("confirm") !== "yes") return { message: "validation.confirmRequired", nonce: Date.now() };
  let tenantId: string;
  try {
    const id = String(fd.get("id") ?? "");
    tenantId = fd.get("kind") === "invoice" ? await voidClinicInvoice(actor, id, await requestMeta()) : await voidClinicPayment(actor, id, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  revalidatePath("/admin");
  return { ok: true, message: "admin.billing.voided", nonce: Date.now() };
}

export async function billingSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  try {
    await updateBillingSettings(actor, { dueDays: fd.get("dueDays"), suspendAfterDays: fd.get("suspendAfterDays"), autoSuspend: fd.get("autoSuspend"), stopExpiredTrials: fd.get("stopExpiredTrials") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin/billing");
  revalidatePath("/admin");
  return { ok: true, message: "admin.billing.settingsSaved", nonce: Date.now() };
}

/** A plan's price, limits and trial length. */
export async function planSettingsAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  try {
    await updatePlan(
      actor,
      String(fd.get("code") ?? ""),
      { price: fd.get("price"), maxUsers: fd.get("maxUsers") ?? "", maxBranches: fd.get("maxBranches") ?? "", trialDays: fd.get("trialDays"), confirm: fd.get("confirm") },
      await requestMeta(),
    );
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin/billing");
  revalidatePath("/admin");
  return { ok: true, message: "admin.plans.saved", nonce: Date.now() };
}

export async function extendTrialAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  try {
    await extendTrial(actor, tenantId, fd.get("days"), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  revalidatePath("/admin");
  return { ok: true, message: "admin.plans.trialExtended", nonce: Date.now() };
}

export async function startBillingAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  const tenantId = String(fd.get("tenantId") ?? "");
  try {
    await startBilling(actor, tenantId, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  revalidatePath("/admin");
  return { ok: true, message: "admin.plans.billingStarted", nonce: Date.now() };
}

/** Runs the monthly job now (it also runs hourly in the worker): invoices, then automatic suspensions. */
export async function runBillingNowAction(): Promise<FormState> {
  const actor = await requirePlatform("subscriptions.manage");
  if (actor.user.role !== "SUPER_ADMIN") return { message: "errors.forbidden" };
  const invoices = await generateMonthlyInvoices();
  const suspended = (await suspendOverdueClinics()) + (await suspendExpiredTrials());
  revalidatePath("/admin/billing");
  revalidatePath("/admin");
  return { ok: true, message: "admin.billing.ran", messageValues: { invoices, suspended }, nonce: Date.now() };
}

// ───────────── Platform staff ─────────────

export async function createStaffAccountAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("staff.manage");
  let r: Awaited<ReturnType<typeof createPlatformAccount>>;
  try {
    r = await createPlatformAccount(
      actor,
      { fullName: fd.get("fullName"), username: fd.get("username"), password: fd.get("password"), role: fd.get("role"), networkId: fd.get("networkId") ?? "" },
      await requestMeta(),
    );
  } catch (e) {
    return toFormState(e, fd); // password fields are never echoed back (SENSITIVE_FIELDS)
  }
  revalidatePath("/admin/staff");
  return { ok: true, message: "admin.staff.created", messageValues: { username: r.username }, nonce: Date.now() };
}

export async function platformStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("staff.manage");
  const action = String(fd.get("op")) as PlatformAccountAction;
  if (!["disable", "enable"].includes(action)) return { message: "errors.invalidInput" };
  try {
    await setPlatformAccountStatus(actor, String(fd.get("id") ?? ""), action, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath("/admin/staff");
  return { ok: true, message: action === "enable" ? "admin.staff.enabled" : "admin.staff.disabled", nonce: Date.now() };
}

export async function platformPasswordAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("staff.manage");
  try {
    await setPlatformPassword(actor, String(fd.get("id") ?? ""), { password: fd.get("password") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin/staff");
  return { ok: true, message: "admin.staff.passwordSet", nonce: Date.now() };
}

// ───────────── Audit ─────────────

export async function verifyAuditAction(): Promise<FormState> {
  await requirePlatform("audit.read");
  const rows = await platformDb().$queryRaw<{ checked: bigint; first_broken_seq: bigint | null }[]>`SELECT * FROM audit_verify_chain(NULL)`;
  const r = rows[0];
  if (!r) return { message: "errors.generic" };
  if (r.first_broken_seq !== null) return { message: "admin.audit.chainBroken", messageValues: { seq: Number(r.first_broken_seq) }, nonce: Date.now() };
  return { ok: true, message: "admin.audit.chainOk", messageValues: { count: Number(r.checked) }, nonce: Date.now() };
}

// ───────────── Support access ─────────────

export async function supportRequestAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("support.request_access");
  const tenantId = String(fd.get("tenantId"));
  try {
    await requestSupportAccess(
      actor,
      tenantId,
      { scope: fd.get("scope"), durationMinutes: fd.get("durationMinutes"), reason: fd.get("reason"), ticketRef: fd.get("ticketRef") ?? "" },
      await requestMeta(),
    );
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/clinics/${tenantId}`);
  return { ok: true, message: "admin.support.requested", nonce: Date.now() };
}

export async function createNetworkAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("networks.manage");
  let id: string;
  try {
    id = await createNetwork(actor, Object.fromEntries(fd.entries()), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath("/admin/networks");
  redirect(`/admin/networks/${id}?created=1`);
}

export async function tenantNetworkAction(_: FormState, fd: FormData): Promise<FormState> {
  const actor = await requirePlatform("networks.manage");
  const networkId = String(fd.get("networkId") ?? "");
  const tenantId = String(fd.get("tenantId") ?? "");
  const remove = fd.get("op") === "remove";
  try {
    await setTenantNetwork(actor, tenantId, remove ? null : networkId, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/admin/networks/${networkId}`);
  return { ok: true, message: remove ? "admin.networks.clinicRemoved" : "admin.networks.clinicAdded", nonce: Date.now() };
}
