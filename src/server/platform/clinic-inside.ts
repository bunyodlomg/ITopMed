import "server-only";
import { z } from "zod";
import { usernameSchema } from "@/lib/validation";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { sectionUse } from "../clinic/section-use";
import { sequential, withAppContext, withPlatform } from "../db";
import { DomainError } from "../errors";
import { hashIp, randomToken, sha256Hex, uuidv7 } from "../security/crypto";
import { passwordSchema } from "../security/password";
import { acceptInvitation } from "../tenancy/invitations";

/**
 * What the owner has built inside a clinic, for the SuperAdmin: people, departments, services, forms,
 * the workplaces in use and the latest changes. Set-up and counts only: no patient, no clinical text,
 * no money of the clinic (the platform never reads those).
 */

function requireSuperAdmin(actor: PlatformPrincipal) {
  if (actor.user.role !== "SUPER_ADMIN") throw new DomainError("errors.forbidden");
}
const uuid = z.uuid();

/** Changes the owner makes to the clinic itself (never what was done with a patient). */
const BUILD_ACTIONS = ["clinic.", "membership.", "invitation.", "role.", "department.", "room.", "branch.", "service.", "pricing.", "template.", "doctor", "schedule.", "screen.", "module.", "tenant."];

export async function clinicInside(actor: PlatformPrincipal, tenantId: string) {
  requireSuperAdmin(actor);
  if (!uuid.safeParse(tenantId).success) throw new DomainError("errors.notFound");
  return withAppContext({ tenantId }, async (tx) => {
    const active = { tenantId, archivedAt: null };
    const [members, departments, rooms, services, priced, templates, medicines, beds, patients, changes] = await sequential([
      tx.membership.findMany({
        where: { tenantId, status: { in: ["ACTIVE", "SUSPENDED"] } },
        orderBy: { createdAt: "asc" },
        select: { id: true, status: true, createdAt: true, user: { select: { fullName: true, username: true, lastLoginAt: true } }, roles: { select: { role: { select: { key: true } } } }, doctorProfile: { select: { specialty: true } } },
      }),
      tx.department.findMany({ where: active, orderBy: { name: "asc" }, select: { id: true, name: true, _count: { select: { services: { where: { archivedAt: null } }, doctors: true } } } }),
      tx.room.count({ where: active }),
      tx.service.count({ where: active }),
      tx.service.count({ where: { ...active, priceMinor: { gt: 0 } } }),
      tx.clinicTemplate.groupBy({ by: ["kind"], where: active, _count: { _all: true } }),
      tx.medicine.count({ where: active }),
      tx.bed.count({ where: active }),
      tx.patient.count({ where: { tenantId } }),
      tx.auditEvent.findMany({
        where: { tenantId, OR: BUILD_ACTIONS.map((p) => ({ action: { startsWith: p } })), NOT: { action: { startsWith: "clinic.patient_files" } } },
        orderBy: { createdAt: "desc" },
        take: 12,
        select: { id: true, action: true, actorType: true, actorId: true, createdAt: true },
      }),
    ]);
    const use = await sectionUse(tx, tenantId);
    const names = new Map((await tx.membership.findMany({ where: { tenantId }, select: { userId: true, user: { select: { fullName: true } } } })).map((m) => [m.userId, m.user.fullName]));
    return {
      people: members.map((m) => ({ id: m.id, name: m.user.fullName, login: m.user.username, active: m.status === "ACTIVE", lastLoginAt: m.user.lastLoginAt, specialty: m.doctorProfile?.specialty ?? null, roleKeys: m.roles.map((r) => r.role.key) })),
      departments: departments.map((d) => ({ id: d.id, name: d.name, services: d._count.services, doctors: d._count.doctors })),
      counts: { rooms, services, priced, templates: templates.reduce((n, x) => n + x._count._all, 0), medicines, beds, patients },
      use,
      changes: changes.map((c) => ({ id: c.id, action: c.action, at: c.createdAt, by: c.actorType === "USER" && c.actorId ? (names.get(c.actorId) ?? null) : null, actorType: c.actorType })),
    };
  });
}

const OWNER_ROLES = ["clinic_owner", "clinic_admin"];
const CARE_ROLES = ["doctor", "head_doctor"];

export const separateAdminSchema = z.object({
  fullName: z.string().trim().min(2, "validation.required").max(120, "validation.tooLong"),
  username: usernameSchema,
  password: passwordSchema,
});

/**
 * One person who is both the clinic's admin and its doctor becomes two accounts: a new admin account
 * (its own login and password, all the owner's rights) and the doctor's own, which keeps every other
 * role - so the doctor's program shows the doctor's work only. The new account is created first: if
 * the second step fails the clinic still has its owner and nothing is lost. The doctor stays signed in.
 */
export async function separateAdmin(actor: PlatformPrincipal, tenantId: string, membershipId: string, raw: unknown, meta: RequestMeta): Promise<{ username: string }> {
  requireSuperAdmin(actor);
  if (!uuid.safeParse(tenantId).success || !uuid.safeParse(membershipId).success) throw new DomainError("errors.notFound");
  const input = separateAdminSchema.parse(raw);
  await withAppContext({ tenantId }, async (tx) => {
    const m = await tx.membership.findFirst({ where: { id: membershipId, tenantId, status: "ACTIVE" }, select: { roles: { select: { role: { select: { key: true } } } } } });
    if (!m) throw new DomainError("errors.notFound");
    const keys = m.roles.map((r) => r.role.key);
    if (!keys.some((k) => OWNER_ROLES.includes(k)) || !keys.some((k) => CARE_ROLES.includes(k))) throw new DomainError("errors.invalidTransition");
    const taken = await tx.$queryRaw<{ taken: boolean }[]>`SELECT app_username_taken(${input.username}) AS taken`;
    if (taken[0]?.taken) throw new DomainError("errors.usernameTaken");
  });

  const audit = { tenantId, actorType: "PLATFORM_USER" as const, actorId: actor.user.id, ipHash: hashIp(meta.ip), userAgent: meta.userAgent };
  const token = randomToken();
  const invitationId = uuidv7();
  await withPlatform(async (tx) => {
    await tx.invitation.create({
      data: { id: invitationId, tenantId, fullName: input.fullName, roleKeys: ["clinic_owner"], tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + 10 * 60_000), invitedByPlatformUserId: actor.user.id },
    });
    await recordAudit(tx, { ...audit, action: "invitation.created", entityType: "Invitation", entityId: invitationId, metadata: { roles: ["clinic_owner"] } });
  });
  await acceptInvitation(token, { fullName: input.fullName, username: input.username, password: input.password, confirmPassword: input.password }, meta);

  await withAppContext({ tenantId }, async (tx) => {
    await tx.membershipRole.deleteMany({ where: { tenantId, membershipId, role: { key: { in: OWNER_ROLES } } } });
    const left = await tx.membershipRole.findMany({ where: { tenantId, membershipId }, select: { role: { select: { key: true } } } });
    await recordAudit(tx, { ...audit, action: "membership.admin_separated", entityType: "Membership", entityId: membershipId, metadata: { roles: left.map((r) => r.role.key), by: "platform" } });
  });
  return { username: input.username };
}
