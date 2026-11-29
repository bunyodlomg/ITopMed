/**
 * Clinic administration done on the server for a clinic's owner (e.g. setting a clinic up
 * for go-live without the owner's password): a short list of operations, each run through
 * the same services, permission checks, database guards and audit as in the app.
 *
 *   node tasks.mjs clinic-admin <slug> <ops.json>
 *
 * ops.json, applied in order:
 *   { "op": "role-permissions", "role": "receptionist", "add": ["billing.charge"], "remove": [] }
 *   { "op": "owner-roles", "add": [], "remove": ["cashier"] }        the owner cannot change their own roles in the app
 *   { "op": "remove-member", "login": "old.login" }
 *   { "op": "add-staff", "fullName": "Ism Familiya", "login": "kassa", "roleKeys": ["cashier"] }
 *        a first password is generated and returned once (handed over in person; never stored in clear)
 *   { "op": "purge-patients" }                                         removes every patient (test data before go-live)
 *   { "op": "set-login", "role": "cashier", "newLogin": "kassa1", "password": "…" }
 *        a member's login and/or password, chosen by the clinic. The member is found by "login" or by
 *        "role" (exactly one active member; the owner only for "clinic_owner"). The password is only
 *        in the ops list (stdin); it is stored hashed and never printed. Sessions are signed out.
 *
 * Runs as the clinic's first active owner; a SYSTEM audit event "clinic.server_task" records
 * that a server task did it (operation names only).
 */
import { z } from "zod";
import type { ClinicContext, ClinicPrincipal } from "../../src/server/auth/clinic-auth";
import { resolveClinic } from "../../src/server/auth/clinic-auth";
import type { RequestMeta } from "../../src/server/auth/platform-auth";
import { isPermission, isSystemRoleKey } from "../../src/server/authz/permissions";
import { recordAudit } from "../../src/server/audit";
import { addStaffMember, listStaff } from "../../src/server/clinic/admin";
import { setMemberStatus } from "../../src/server/clinic/members";
import { purgeTestPatients } from "../../src/server/clinic/purge";
import { listRoles, updateRole } from "../../src/server/clinic/roles";
import { platformDb, withAppContext } from "../../src/server/db";
import { hashPassword, passwordSchema, suggestPassword } from "../../src/server/security/password";
import { usernameSchema } from "../../src/lib/validation";

const META: RequestMeta = { ip: "127.0.0.1", userAgent: "itopmed-clinic (server task)", requestId: null };

const perms = z.array(z.string().refine(isPermission, "unknown permission")).default([]);
const roleKeys = z.array(z.string().refine(isSystemRoleKey, "unknown role")).default([]);
export const clinicAdminOpsSchema = z.array(
  z.discriminatedUnion("op", [
    z.object({ op: z.literal("role-permissions"), role: z.string().min(1), add: perms, remove: perms }),
    z.object({ op: z.literal("owner-roles"), add: roleKeys, remove: roleKeys }),
    z.object({ op: z.literal("remove-member"), login: z.string().min(1) }),
    z.object({ op: z.literal("add-staff"), fullName: z.string().min(2), login: z.string().min(3), roleKeys: z.array(z.string()).min(1) }),
    z.object({ op: z.literal("purge-patients") }),
    z
      .object({ op: z.literal("set-login"), login: z.string().min(1).optional(), role: z.string().min(1).optional(), newLogin: usernameSchema.optional(), password: passwordSchema.optional() })
      .refine((o) => Boolean(o.login) !== Boolean(o.role), "set-login: give either login or role")
      .refine((o) => o.newLogin || o.password, "set-login: nothing to change"),
  ]),
);
export type ClinicAdminOp = z.infer<typeof clinicAdminOpsSchema>[number];

/** The clinic context of the clinic's first active owner (no session: a server task). */
async function ownerContext(slug: string): Promise<ClinicContext> {
  const tenant = await platformDb().tenant.findUnique({ where: { slug }, select: { id: true, slug: true, name: true, status: true, defaultLocale: true } });
  if (!tenant) throw new Error(`No clinic with slug ${slug}`);
  const owner = await withAppContext({ tenantId: tenant.id }, (tx) =>
    tx.membership.findFirst({
      where: { tenantId: tenant.id, status: "ACTIVE", roles: { some: { role: { key: "clinic_owner" } } } },
      orderBy: { createdAt: "asc" },
      select: { user: { select: { id: true, username: true, fullName: true, locale: true } } },
    }),
  );
  if (!owner) throw new Error("The clinic has no active owner");
  const principal: ClinicPrincipal = { sessionId: "server-task", user: owner.user, clinics: [{ tenantId: tenant.id, slug: tenant.slug, name: tenant.name, status: tenant.status, defaultLocale: tenant.defaultLocale }] };
  const ctx = await resolveClinic(principal, slug);
  if (!ctx) throw new Error("Clinic not usable (status) or owner inactive");
  return ctx;
}

export type ClinicAdminResult = { op: string; detail: string; password?: string }[];

export async function runClinicAdmin(slug: string, raw: unknown): Promise<ClinicAdminResult> {
  const ops = clinicAdminOpsSchema.parse(raw);
  const out: ClinicAdminResult = [];
  for (const op of ops) {
    // Fresh context each time: an earlier operation may have changed roles or permissions.
    const ctx = await ownerContext(slug);
    if (op.op === "role-permissions") {
      const role = (await listRoles(ctx)).find((r) => r.key === op.role || r.name === op.role);
      if (!role) throw new Error(`No role ${op.role}`);
      const next = new Set(role.permissions.map((p) => p.permission));
      for (const p of op.add) next.add(p);
      for (const p of op.remove) next.delete(p);
      await updateRole(ctx, role.id, { name: role.name ?? "", permissions: [...next] }, META);
      out.push({ op: op.op, detail: `${role.key}: +${op.add.join(",") || "-"} -${op.remove.join(",") || "-"}` });
    } else if (op.op === "owner-roles") {
      const detail = await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, async (tx) => {
        const roles = await tx.role.findMany({ where: { tenantId: ctx.tenant.id, key: { in: [...op.add, ...op.remove] } }, select: { id: true, key: true } });
        const id = (k: string) => {
          const r = roles.find((x) => x.key === k);
          if (!r) throw new Error(`No role ${k}`);
          return r.id;
        };
        if (op.remove.includes("clinic_owner")) throw new Error("The owner role is not removed by this task");
        if (op.remove.length) await tx.membershipRole.deleteMany({ where: { membershipId: ctx.membershipId, roleId: { in: op.remove.map(id) } } });
        if (op.add.length) await tx.membershipRole.createMany({ data: op.add.map((k) => ({ tenantId: ctx.tenant.id, membershipId: ctx.membershipId, roleId: id(k) })), skipDuplicates: true });
        await recordAudit(tx, { tenantId: ctx.tenant.id, actorType: "SYSTEM", action: "membership.access_changed", entityType: "Membership", entityId: ctx.membershipId, metadata: { added: op.add, removed: op.remove, by: "server-task" } });
        return `+${op.add.join(",") || "-"} -${op.remove.join(",") || "-"}`;
      });
      out.push({ op: op.op, detail });
    } else if (op.op === "remove-member") {
      const m = (await listStaff(ctx)).members.find((x) => x.user.username === op.login);
      if (!m) throw new Error(`No staff member with login ${op.login}`);
      if (m.status === "REMOVED") {
        out.push({ op: op.op, detail: `${op.login}: already removed` });
        continue;
      }
      await setMemberStatus(ctx, m.id, "remove", META);
      out.push({ op: op.op, detail: op.login });
    } else if (op.op === "add-staff") {
      const password = suggestPassword();
      await addStaffMember(ctx, { fullName: op.fullName, username: op.login, password, roleKeys: op.roleKeys }, META);
      out.push({ op: op.op, detail: `${op.login} (${op.roleKeys.join(", ")})`, password });
    } else if (op.op === "set-login") {
      out.push({ op: op.op, detail: await setLogin(ctx, op) });
    } else {
      const c = await purgeTestPatients(ctx, { confirm: ctx.tenant.slug }, META);
      out.push({ op: op.op, detail: `patients ${c.patients}, visits ${c.appointments}, encounters ${c.encounters}, invoices ${c.invoices}` });
    }
  }
  const ctx = await ownerContext(slug);
  await withAppContext({ tenantId: ctx.tenant.id }, (tx) =>
    recordAudit(tx, { tenantId: ctx.tenant.id, actorType: "SYSTEM", action: "clinic.server_task", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { ops: ops.map((o) => o.op) } }),
  );
  return out;
}

/**
 * A member's own account row, changed as that member (RLS lets a user update only their own row,
 * so no wider grant is needed): login and/or password, failed sign-ins cleared, every session
 * signed out. Only for someone who works in this clinic alone (the login is global). Audited
 * without the values.
 */
async function setLogin(ctx: ClinicContext, op: Extract<ClinicAdminOp, { op: "set-login" }>): Promise<string> {
  const members = (await listStaff(ctx)).members.filter((m) => m.status === "ACTIVE");
  const isOwner = (m: (typeof members)[number]) => m.roles.some((r) => r.role.key === "clinic_owner");
  const found = op.login
    ? members.filter((m) => m.user.username === op.login!.trim().toLowerCase())
    : members.filter((m) => m.roles.some((r) => r.role.key === op.role) && (op.role === "clinic_owner" || !isOwner(m)));
  if (found.length !== 1) throw new Error(`set-login: ${found.length} active members match ${op.login ? `login ${op.login}` : `role ${op.role}`} (${found.map((m) => m.user.username).join(", ") || "none"})`);
  const m = found[0]!;
  const userId = m.user.id;
  const from = m.user.username;
  const login = op.newLogin && op.newLogin !== from ? op.newLogin : undefined;
  if (login) {
    const taken = await withAppContext({ tenantId: ctx.tenant.id, userId }, (tx) => tx.$queryRaw<{ taken: boolean }[]>`SELECT app_username_taken(${login}) AS taken`);
    if (taken[0]?.taken) throw new Error(`set-login: login ${login} is already taken`);
  }
  const hash = op.password ? await hashPassword(op.password) : undefined;
  await withAppContext({ tenantId: ctx.tenant.id, userId }, async (tx) => {
    const elsewhere = await tx.membership.count({ where: { userId, tenantId: { not: ctx.tenant.id }, status: { not: "REMOVED" } } });
    if (elsewhere) throw new Error(`set-login: ${from} also works in another clinic; change it there by its administrator`);
    await tx.user.update({
      where: { id: userId },
      data: { ...(login ? { username: login } : {}), ...(hash ? { passwordHash: hash, telegramId: null, telegramLinkedAt: null } : {}), failedLoginCount: 0, lockedUntil: null },
    });
    await tx.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await recordAudit(tx, { tenantId: ctx.tenant.id, actorType: "SYSTEM", action: "membership.login_set", entityType: "Membership", entityId: m.id, metadata: { loginChanged: Boolean(login), signInReset: Boolean(hash), by: "server-task" } });
  });
  return `${from} -> ${login ?? from}${hash ? " (new password)" : ""}`;
}
