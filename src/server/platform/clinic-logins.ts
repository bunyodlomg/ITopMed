import "server-only";
import { z } from "zod";
import { usernameSchema } from "@/lib/validation";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { withAppContext } from "../db";
import { DomainError } from "../errors";
import { hashIp } from "../security/crypto";
import { hashPassword, passwordSchema } from "../security/password";

/**
 * The SuperAdmin sets a clinic member's login and/or password from the console - for when nobody
 * in the clinic can sign in any more (the owner's password is lost). Only the account row is
 * touched (no clinical data is read); the change is written to the CLINIC's audit trail with the
 * SuperAdmin as actor, so the clinic sees it, and the member's sessions are signed out.
 */

function requireSuperAdmin(actor: PlatformPrincipal) {
  if (actor.user.role !== "SUPER_ADMIN") throw new DomainError("errors.forbidden");
}

const uuid = z.uuid();

export interface ClinicLogin {
  membershipId: string;
  fullName: string;
  username: string;
  roleKeys: string[];
}

/** Active members of a clinic: name, login and role keys (nothing else). */
export async function listClinicLogins(actor: PlatformPrincipal, tenantId: string): Promise<ClinicLogin[]> {
  requireSuperAdmin(actor);
  if (!uuid.safeParse(tenantId).success) throw new DomainError("errors.notFound");
  const rows = await withAppContext({ tenantId }, (tx) =>
    tx.membership.findMany({
      where: { tenantId, status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
      select: { id: true, user: { select: { fullName: true, username: true } }, roles: { select: { role: { select: { key: true } } } } },
    }),
  );
  return rows.map((m) => ({ membershipId: m.id, fullName: m.user.fullName, username: m.user.username, roleKeys: m.roles.map((r) => r.role.key) }));
}

export const clinicLoginSchema = z.object({
  username: usernameSchema,
  password: z.union([z.literal(""), passwordSchema]).default(""),
});

export async function setClinicLogin(actor: PlatformPrincipal, tenantId: string, membershipId: string, raw: unknown, meta: RequestMeta): Promise<void> {
  requireSuperAdmin(actor);
  if (!uuid.safeParse(tenantId).success || !uuid.safeParse(membershipId).success) throw new DomainError("errors.notFound");
  const input = clinicLoginSchema.parse(raw);
  const m = await withAppContext({ tenantId }, (tx) =>
    tx.membership.findFirst({ where: { id: membershipId, tenantId, status: { not: "REMOVED" } }, select: { id: true, user: { select: { id: true, username: true } } } }),
  );
  if (!m) throw new DomainError("errors.notFound");
  const userId = m.user.id;
  const login = input.username !== m.user.username ? input.username : undefined;
  const hash = input.password ? await hashPassword(input.password) : undefined;
  if (!login && !hash) return;
  // As that member: RLS lets an account row be changed only by its own user, so no wider grant is needed.
  await withAppContext({ tenantId, userId }, async (tx) => {
    const elsewhere = await tx.membership.count({ where: { userId, tenantId: { not: tenantId }, status: { not: "REMOVED" } } });
    if (elsewhere) throw new DomainError("errors.passwordOtherClinics");
    if (login) {
      const taken = await tx.$queryRaw<{ taken: boolean }[]>`SELECT app_username_taken(${login}) AS taken`;
      if (taken[0]?.taken) throw new DomainError("errors.usernameTaken");
    }
    await tx.user.update({
      where: { id: userId },
      data: { ...(login ? { username: login } : {}), ...(hash ? { passwordHash: hash, telegramId: null, telegramLinkedAt: null } : {}), failedLoginCount: 0, lockedUntil: null },
    });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await recordAudit(tx, {
      tenantId,
      actorType: "PLATFORM_USER",
      actorId: actor.user.id,
      action: "membership.login_set",
      entityType: "Membership",
      entityId: m.id,
      ipHash: hashIp(meta.ip),
      userAgent: meta.userAgent,
      metadata: { loginChanged: Boolean(login), signInReset: Boolean(hash), by: "platform" },
    });
  });
}
