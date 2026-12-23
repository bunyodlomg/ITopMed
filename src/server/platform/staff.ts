import "server-only";
import { z } from "zod";
import { PlatformRole } from "@/generated/prisma/client";
import { personNameSchema, usernameSchema } from "@/lib/validation";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { platformCan } from "../authz/platform";
import { withPlatform, type Tx } from "../db";
import { DomainError } from "../errors";
import { hashIp, uuidv7 } from "../security/crypto";
import { hashPassword, passwordSchema } from "../security/password";

function authorize(actor: PlatformPrincipal) {
  if (!platformCan(actor.user.role, "staff.manage")) throw new DomainError("errors.forbidden");
}

function audit(tx: Tx, actor: PlatformPrincipal, meta: RequestMeta, e: { action: string; entityType: string; entityId: string; metadata?: Record<string, string | number | boolean> }) {
  return recordAudit(tx, { ...e, actorType: "PLATFORM_USER", actorId: actor.user.id, ipHash: hashIp(meta.ip), userAgent: meta.userAgent });
}

export const platformAccountSchema = z
  .object({
    fullName: personNameSchema,
    username: usernameSchema,
    password: passwordSchema,
    role: z.enum(PlatformRole, "validation.required"),
    /** Required for NETWORK_ADMIN (the one network they manage); never set for other roles. */
    networkId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
  })
  .refine((v) => (v.role === "NETWORK_ADMIN") === Boolean(v.networkId), { message: "validation.required", path: ["networkId"] });

/**
 * Creates a console account (an ITop Med employee or a network admin). The
 * super admin sets the login and first password and hands them over in person;
 * the person then links Telegram (@ITopMedBot) for sign-in. No email anywhere.
 * Only SUPER_ADMIN (staff.manage). The password is never stored in plain text,
 * logged or put in a URL.
 */
export async function createPlatformAccount(actor: PlatformPrincipal, raw: unknown, meta: RequestMeta): Promise<{ id: string; username: string }> {
  authorize(actor);
  const input = platformAccountSchema.parse(raw);
  const passwordHash = await hashPassword(input.password);
  const id = uuidv7();
  await withPlatform(async (tx) => {
    if (await tx.platformUser.findUnique({ where: { username: input.username }, select: { id: true } })) throw new DomainError("errors.usernameTaken");
    if (input.networkId && !(await tx.network.findFirst({ where: { id: input.networkId, archivedAt: null }, select: { id: true } }))) throw new DomainError("errors.notFound");
    await tx.platformUser.create({
      data: { id, username: input.username, fullName: input.fullName, passwordHash, role: input.role, networkId: input.networkId ?? null, status: "ACTIVE" },
    });
    await audit(tx, actor, meta, {
      action: "platform.staff.created",
      entityType: "PlatformUser",
      entityId: id,
      metadata: { role: input.role, via: "console", ...(input.networkId ? { networkId: input.networkId } : {}) },
    });
  });
  return { id, username: input.username };
}

export type PlatformAccountAction = "disable" | "enable";

/**
 * Blocks or restores another console account. A blocked account cannot sign in
 * and its open sessions end at once. You cannot block your own account, and the
 * last active SUPER_ADMIN can never be blocked (so the console is never locked
 * out of). Only SUPER_ADMIN (staff.manage). Audited.
 */
export async function setPlatformAccountStatus(actor: PlatformPrincipal, targetId: string, action: PlatformAccountAction, meta: RequestMeta): Promise<void> {
  authorize(actor);
  if (targetId === actor.user.id) throw new DomainError("errors.platformSelf");
  await withPlatform(async (tx) => {
    const target = await tx.platformUser.findUnique({ where: { id: targetId }, select: { id: true, role: true, status: true } });
    if (!target) throw new DomainError("errors.notFound");
    const next = action === "enable" ? "ACTIVE" : "DISABLED";
    if (target.status === next) return;
    if (action === "disable" && target.role === "SUPER_ADMIN") {
      const others = await tx.platformUser.count({ where: { role: "SUPER_ADMIN", status: "ACTIVE", id: { not: targetId } } });
      if (others === 0) throw new DomainError("errors.lastSuperAdmin");
    }
    await tx.platformUser.update({ where: { id: targetId }, data: { status: next, ...(action === "enable" ? { failedLoginCount: 0, lockedUntil: null } : {}) } });
    // Blocking takes effect at once: end the person's open sessions.
    if (action === "disable") await tx.platformSession.updateMany({ where: { platformUserId: targetId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(tx, actor, meta, { action: action === "enable" ? "platform.staff.enabled" : "platform.staff.disabled", entityType: "PlatformUser", entityId: targetId });
  });
}

export const platformPasswordSchema = z.object({ password: passwordSchema });

/**
 * Sets another console account's password (the person forgot theirs). All of
 * their open sessions end and the Telegram sign-in link is removed, so the new
 * password takes the account back. You cannot change your own here (use your
 * own security page). Only SUPER_ADMIN. The password is never stored in clear,
 * logged or put in a URL. Audited.
 */
export async function setPlatformPassword(actor: PlatformPrincipal, targetId: string, raw: unknown, meta: RequestMeta): Promise<void> {
  authorize(actor);
  if (targetId === actor.user.id) throw new DomainError("errors.platformSelf");
  const { password } = platformPasswordSchema.parse(raw);
  const passwordHash = await hashPassword(password);
  await withPlatform(async (tx) => {
    const target = await tx.platformUser.findUnique({ where: { id: targetId }, select: { id: true } });
    if (!target) throw new DomainError("errors.notFound");
    await tx.platformUser.update({ where: { id: targetId }, data: { passwordHash, telegramId: null, telegramLinkedAt: null, failedLoginCount: 0, lockedUntil: null } });
    await tx.platformSession.updateMany({ where: { platformUserId: targetId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(tx, actor, meta, { action: "platform.staff.password_set", entityType: "PlatformUser", entityId: targetId });
  });
}
