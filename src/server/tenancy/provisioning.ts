import "server-only";
import { z } from "zod";
import { Prisma, type TenantStatus } from "@/generated/prisma/client";
import { createClinicSchema, statusReasonSchema, usernameSchema, type CreateClinicInput } from "@/lib/validation";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { platformCan, type PlatformPermission } from "../authz/platform";
import { ROLE_TEMPLATES, SYSTEM_ROLE_KEYS } from "../authz/permissions";
import { platformDb, withPlatform, type Tx } from "../db";
import { DomainError } from "../errors";
import { PRESET_MODULES, clinicPresetSchema } from "../clinic/practice";
import { MODULES, isModuleKey } from "../modules/catalog";
import { passwordSchema } from "../security/password";
import { acceptInvitation } from "./invitations";
import { hashIp, randomToken, sha256Hex, uuidv7 } from "../security/crypto";

export const INVITATION_TTL_HOURS = 72;

// Kept here as a re-export: most services import it from this module.
export { DomainError };

function authorize(actor: PlatformPrincipal, permission: PlatformPermission) {
  if (!platformCan(actor.user.role, permission)) throw new DomainError("errors.forbidden");
}

function audit(tx: Tx, actor: PlatformPrincipal, meta: RequestMeta, e: Omit<Parameters<typeof recordAudit>[1], "actorType" | "actorId">) {
  return recordAudit(tx, { ...e, actorType: "PLATFORM_USER", actorId: actor.user.id, ipHash: hashIp(meta.ip), userAgent: meta.userAgent });
}

const NO_NETWORK = "00000000-0000-0000-0000-000000000000";

/**
 * Which clinics this platform user may see and manage. A network admin only
 * ever reaches the clinics of their own network; everyone else is limited by
 * role permissions alone. Applied in every tenant query and change below.
 */
export function tenantScope(actor: PlatformPrincipal): Prisma.TenantWhereInput {
  if (actor.user.role !== "NETWORK_ADMIN") return {};
  return { networkId: actor.user.networkId ?? NO_NETWORK };
}

/** Clinics outside the actor's scope are reported as not found (no information leak). */
export async function assertTenantInScope(tx: Tx, actor: PlatformPrincipal, tenantId: string) {
  if (actor.user.role !== "NETWORK_ADMIN") return;
  if (!z.uuid().safeParse(tenantId).success) throw new DomainError("errors.notFound");
  const t = await tx.tenant.findFirst({ where: { id: tenantId, ...tenantScope(actor) }, select: { id: true } });
  if (!t) throw new DomainError("errors.notFound");
}

/**
 * Creates a fully isolated clinic workspace in ONE transaction:
 * tenant → main branch → role set from templates → trial subscription →
 * module flags → owner invitation → audit events. Nothing is partially created.
 * The invitation is internal: it is accepted on the server right away with the
 * owner's login and password (createClinicWithOwner). Its raw token is returned
 * for that step only and never persisted, shown or sent anywhere.
 */
export async function provisionClinic(actor: PlatformPrincipal, raw: unknown, meta: RequestMeta) {
  authorize(actor, "tenants.create");
  const input: CreateClinicInput = createClinicSchema.parse(raw);
  // A clinic type chosen on the form = preset; API callers without one keep the plan defaults.
  const hasPreset = typeof raw === "object" && raw !== null && "practiceType" in raw;
  const preset = clinicPresetSchema.parse(raw);
  const rawNetwork = (raw as { networkId?: unknown } | null)?.networkId;
  const requestedNetwork = typeof rawNetwork === "string" && rawNetwork ? rawNetwork : null;
  // A network admin always creates inside their own network; others may pick one.
  const networkId = actor.user.role === "NETWORK_ADMIN" ? (actor.user.networkId ?? null) : requestedNetwork;
  if (actor.user.role === "NETWORK_ADMIN" && !networkId) throw new DomainError("errors.forbidden");
  if (networkId && !z.uuid().safeParse(networkId).success) throw new DomainError("errors.invalidInput");
  const token = randomToken();
  const tenantId = uuidv7();
  const now = new Date();

  try {
    await withPlatform(async (tx) => {
      const plan = await tx.plan.findFirst({ where: { code: input.planCode, isActive: true } });
      if (!plan) throw new DomainError("errors.planNotFound");
      if (networkId && !(await tx.network.findFirst({ where: { id: networkId, archivedAt: null }, select: { id: true } }))) throw new DomainError("errors.notFound");

      const trial = plan.trialDays > 0;
      await tx.tenant.create({
        data: {
          id: tenantId,
          slug: input.slug,
          name: input.name,
          legalName: input.legalName,
          taxId: input.taxId,
          status: trial ? "TRIAL" : "ACTIVE",
          defaultLocale: input.defaultLocale,
          timezone: input.timezone,
          contactPhone: input.contactPhone,
          address: input.address,
          createdById: actor.user.id,
          activatedAt: trial ? null : now,
          networkId,
          ...(hasPreset ? { practiceType: preset.practiceType, setupPreset: preset as Prisma.InputJsonValue } : {}),
        },
      });

      await tx.branch.create({
        data: { id: uuidv7(), tenantId, name: input.name, address: input.address, phone: input.contactPhone, isMain: true },
      });

      for (const key of SYSTEM_ROLE_KEYS) {
        const roleId = uuidv7();
        await tx.role.create({ data: { id: roleId, tenantId, key, isSystem: true } });
        await tx.rolePermission.createMany({ data: ROLE_TEMPLATES[key].map((permission) => ({ tenantId, roleId, permission })) });
      }

      await tx.subscription.create({
        data: {
          id: uuidv7(),
          tenantId,
          planId: plan.id,
          status: trial ? "TRIALING" : "ACTIVE",
          trialEndsAt: trial ? new Date(now.getTime() + plan.trialDays * 86_400_000) : null,
          currentPeriodStart: now,
        },
      });

      await tx.tenantModule.createMany({
        // Optional modules follow the clinic type (a dental clinic gets the dental chart, a solo office stays simple), within the plan.
        data: MODULES.map((m) => ({
          tenantId,
          moduleKey: m.key,
          enabled: m.core || (hasPreset ? (PRESET_MODULES[preset.practiceType] as readonly string[]).includes(m.key) : m.defaultOn) && plan.modules.includes(m.key),
          updatedById: actor.user.id,
        })),
      });

      const invitationId = uuidv7();
      await tx.invitation.create({
        data: {
          id: invitationId,
          tenantId,
          fullName: input.ownerFullName,
          roleKeys: ["clinic_owner"],
          tokenHash: sha256Hex(token),
          expiresAt: new Date(now.getTime() + INVITATION_TTL_HOURS * 3_600_000),
          invitedByPlatformUserId: actor.user.id,
        },
      });

      await audit(tx, actor, meta, { tenantId, action: "tenant.created", entityType: "Tenant", entityId: tenantId, metadata: { slug: input.slug, plan: plan.code, ...(hasPreset ? { practiceType: preset.practiceType } : {}), ...(networkId ? { networkId } : {}) } });
      await audit(tx, actor, meta, { tenantId, action: "invitation.created", entityType: "Invitation", entityId: invitationId, metadata: { roles: ["clinic_owner"] } });
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DomainError("errors.slugTaken");
    throw e;
  }

  return { tenantId, slug: input.slug, inviteToken: token, ownerFullName: input.ownerFullName };
}

export const ownerAccessSchema = z.object({
  /** The owner's login (no email anywhere: accounts are identified by login). */
  ownerUsername: usernameSchema,
  ownerPassword: passwordSchema,
});

/**
 * Creates the clinic and its owner account in one step: the platform admin
 * sets the owner's login and first password and hands them over in person;
 * the owner then links Telegram (sign-in and password reset by the clinic's
 * bot). Internally it is the same invitation, accepted at once on the server,
 * so the clinic-side rules (RLS, audit) are unchanged. The password is never
 * stored in plain text, logged, or put in a URL.
 */
export async function createClinicWithOwner(actor: PlatformPrincipal, raw: unknown, meta: RequestMeta) {
  const access = ownerAccessSchema.parse(raw);
  // Checked before the clinic exists, so a taken login does not leave a half-made clinic behind.
  if (await platformDb().user.findUnique({ where: { username: access.ownerUsername }, select: { id: true } })) {
    throw new DomainError("errors.usernameTaken");
  }
  const r = await provisionClinic(actor, raw, meta);
  await acceptInvitation(r.inviteToken, { fullName: r.ownerFullName, username: access.ownerUsername, password: access.ownerPassword, confirmPassword: access.ownerPassword }, meta);
  await withPlatform((tx) => audit(tx, actor, meta, { tenantId: r.tenantId, action: "tenant.owner_account_created", entityType: "Tenant", entityId: r.tenantId, metadata: { by: "platform" } }));
  return { tenantId: r.tenantId, slug: r.slug };
}

/** Days a reactivated clinic has to pay before automatic suspension may stop it again. */
export const REACTIVATION_GRACE_DAYS = 7;

export type LifecycleAction = "activate" | "suspend" | "reactivate" | "archive";

const TRANSITIONS: Record<LifecycleAction, { from: TenantStatus[]; to: TenantStatus; needsReason: boolean }> = {
  activate: { from: ["TRIAL"], to: "ACTIVE", needsReason: false },
  suspend: { from: ["TRIAL", "ACTIVE"], to: "SUSPENDED", needsReason: true },
  // Also brings an archived clinic back: archiving deletes nothing.
  reactivate: { from: ["SUSPENDED", "ARCHIVED"], to: "ACTIVE", needsReason: false },
  archive: { from: ["TRIAL", "ACTIVE", "SUSPENDED"], to: "ARCHIVED", needsReason: true },
};

/**
 * Tenant lifecycle. Suspension and archival take effect on the very next
 * request of every clinic user, because the clinic guard checks tenant status.
 * Archival never deletes data: retention rules apply (docs/SECURITY-AND-PRIVACY.md).
 */
export async function changeTenantStatus(actor: PlatformPrincipal, tenantId: string, action: LifecycleAction, reasonRaw: string | undefined, meta: RequestMeta) {
  authorize(actor, "tenants.lifecycle");
  const rule = TRANSITIONS[action];
  const reason = rule.needsReason ? statusReasonSchema.parse(reasonRaw ?? "") : undefined;
  await withPlatform(async (tx) => {
    await assertTenantInScope(tx, actor, tenantId);
    const t = await tx.tenant.findUnique({ where: { id: tenantId } });
    if (!t) throw new DomainError("errors.notFound");
    if (!rule.from.includes(t.status)) throw new DomainError("errors.invalidTransition");
    const now = new Date();
    await tx.tenant.update({
      where: { id: tenantId },
      data: {
        status: rule.to,
        ...(action === "activate" || action === "reactivate" ? { activatedAt: t.activatedAt ?? now, suspendedAt: null, suspensionReason: null, archivedAt: null } : {}),
        ...(action === "suspend" ? { suspendedAt: now, suspensionReason: reason } : {}),
        ...(action === "archive" ? { archivedAt: now } : {}),
      },
    });
    if (action === "suspend") await tx.subscription.updateMany({ where: { tenantId }, data: { status: "SUSPENDED" } });
    // An activated clinic is a paying one: its subscription leaves the trial, so invoices are issued.
    if (action === "activate") await tx.subscription.updateMany({ where: { tenantId, status: "TRIALING" }, data: { status: "ACTIVE", trialEndsAt: null } });
    if (action === "reactivate") {
      await tx.subscription.updateMany({ where: { tenantId, status: "SUSPENDED" }, data: { status: "ACTIVE", trialEndsAt: null } });
      // Otherwise the hourly job would stop a clinic that still owes money again at once.
      await tx.subscription.updateMany({ where: { tenantId }, data: { graceUntil: new Date(now.getTime() + REACTIVATION_GRACE_DAYS * 86_400_000) } });
    }
    // The reason is free text written by staff; it is kept on the tenant record, not in audit metadata.
    await audit(tx, actor, meta, { tenantId, action: `tenant.${action}`, entityType: "Tenant", entityId: tenantId, metadata: { from: t.status, to: rule.to } });
  });
}

/** Starts billing of a clinic that is active while its subscription is still a trial (activated before this was one step). */
export async function startBilling(actor: PlatformPrincipal, tenantId: string, meta: RequestMeta) {
  authorize(actor, "subscriptions.manage");
  await withPlatform(async (tx) => {
    await assertTenantInScope(tx, actor, tenantId);
    const r = await tx.subscription.updateMany({ where: { tenantId, status: "TRIALING", tenant: { status: "ACTIVE" } }, data: { status: "ACTIVE", trialEndsAt: null } });
    if (r.count !== 1) throw new DomainError("errors.invalidTransition");
    await audit(tx, actor, meta, { tenantId, action: "subscription.billing_started", entityType: "Tenant", entityId: tenantId });
  });
}

const extendTrialSchema = z.coerce.number().int("validation.range").min(1, "validation.range").max(90, "validation.range");

/** Gives a clinic on trial more days, counted from today or from the current end, whichever is later. */
export async function extendTrial(actor: PlatformPrincipal, tenantId: string, daysRaw: unknown, meta: RequestMeta) {
  authorize(actor, "subscriptions.manage");
  const parsed = extendTrialSchema.safeParse(daysRaw);
  if (!parsed.success) throw new DomainError("validation.range");
  await withPlatform(async (tx) => {
    await assertTenantInScope(tx, actor, tenantId);
    const sub = await tx.subscription.findFirst({ where: { tenantId, status: "TRIALING", tenant: { status: "TRIAL" } } });
    if (!sub) throw new DomainError("errors.invalidTransition");
    const from = Math.max(Date.now(), sub.trialEndsAt?.getTime() ?? 0);
    await tx.subscription.update({ where: { tenantId }, data: { trialEndsAt: new Date(from + parsed.data * 86_400_000) } });
    await audit(tx, actor, meta, { tenantId, action: "subscription.trial_extended", entityType: "Subscription", entityId: sub.id, metadata: { days: parsed.data } });
  });
}

export async function setTenantModule(actor: PlatformPrincipal, tenantId: string, moduleKey: string, enabled: boolean, meta: RequestMeta) {
  authorize(actor, "modules.manage");
  if (!isModuleKey(moduleKey)) throw new DomainError("errors.invalidInput");
  if (MODULES.find((m) => m.key === moduleKey)?.core && !enabled) throw new DomainError("errors.coreModule");
  await withPlatform(async (tx) => {
    await assertTenantInScope(tx, actor, tenantId);
    await tx.tenantModule.upsert({
      where: { tenantId_moduleKey: { tenantId, moduleKey } },
      create: { tenantId, moduleKey, enabled, updatedById: actor.user.id },
      update: { enabled, updatedById: actor.user.id },
    });
    await audit(tx, actor, meta, { tenantId, action: enabled ? "module.enabled" : "module.disabled", entityType: "TenantModule", entityId: moduleKey });
  });
}

export async function changeSubscriptionPlan(actor: PlatformPrincipal, tenantId: string, planCode: string, meta: RequestMeta) {
  authorize(actor, "subscriptions.manage");
  await withPlatform(async (tx) => {
    const plan = await tx.plan.findFirst({ where: { code: planCode, isActive: true } });
    if (!plan) throw new DomainError("errors.planNotFound");
    const sub = await tx.subscription.findUnique({ where: { tenantId } });
    if (!sub) throw new DomainError("errors.notFound");
    await tx.subscription.update({ where: { tenantId }, data: { planId: plan.id } });
    await audit(tx, actor, meta, { tenantId, action: "subscription.plan_changed", entityType: "Subscription", entityId: sub.id, metadata: { plan: plan.code } });
  });
}

/** Read models for the platform console. Only non-clinical, aggregate data. */
export async function listTenants(actor: PlatformPrincipal, opts: { q?: string; status?: TenantStatus } = {}) {
  authorize(actor, "tenants.read");
  const q = opts.q?.trim();
  return platformDb().tenant.findMany({
    where: {
      ...tenantScope(actor),
      ...(opts.status ? { status: opts.status } : {}),
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { slug: { contains: q.toLowerCase() } }] } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 200,
    omit: { logoDataUrl: true }, // up to 300 KB each, not shown in the list
    include: {
      subscription: { include: { plan: { select: { code: true, name: true } } } },
      network: { select: { id: true, name: true } },
      _count: { select: { memberships: true, branches: true } },
    },
  });
}

export async function getTenantDetail(actor: PlatformPrincipal, tenantId: string) {
  authorize(actor, "tenants.read");
  const db = platformDb();
  if (!z.uuid().safeParse(tenantId).success) return null;
  const tenant = await db.tenant.findFirst({
    where: { id: tenantId, ...tenantScope(actor) },
    include: {
      subscription: { include: { plan: true } },
      modules: true,
      network: { select: { id: true, name: true } },
      branches: { orderBy: { createdAt: "asc" } },
      _count: { select: { memberships: true, branches: true, roles: true } },
    },
  });
  return tenant;
}

export async function platformOverview(actor: PlatformPrincipal) {
  authorize(actor, "tenants.read");
  const db = platformDb();
  const scope = tenantScope(actor);
  const inScope = actor.user.role === "NETWORK_ADMIN" ? { tenant: scope } : {};
  const [byStatus, users, branches, pendingInvites] = await Promise.all([
    db.tenant.groupBy({ by: ["status"], where: scope, _count: { _all: true } }),
    db.membership.count({ where: { status: "ACTIVE", ...inScope } }),
    db.branch.count({ where: { archivedAt: null, ...inScope } }),
    db.invitation.count({ where: { status: "PENDING", expiresAt: { gt: new Date() }, ...inScope } }),
  ]);
  const counts = Object.fromEntries(byStatus.map((r) => [r.status, r._count._all])) as Partial<Record<TenantStatus, number>>;
  return { counts, users, branches, pendingInvites };
}
