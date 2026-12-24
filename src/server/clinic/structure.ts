import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { SPECIALTIES } from "../scheduling/specialties";
import { parseHm } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { addStaffMember } from "./admin";
import { assertBranch, auditClinic, canUseBranch, inClinic, requirePermission } from "./context";
import { kitFor } from "./kits/data";
import { kitServiceIds } from "./kits/install";
import { SECTIONS, sectionUse, type Section } from "./section-use";

/**
 * The owner's one place to build the clinic: which workplaces it has, who works in each, which are really
 * used, and a form that adds a person ready to work (login, role; a doctor also with department, cabinet,
 * services and working hours).
 */

/** Whose workplace a section is, and the module it needs. */
const SECTION_OF: Record<Section, { roles: readonly string[]; module?: string }> = {
  desk: { roles: ["receptionist"] },
  cashier: { roles: ["cashier"], module: "billing" },
  doctor: { roles: ["doctor", "head_doctor"] },
  nurse: { roles: ["nurse"] },
  diagnostics: { roles: ["diagnostics"] },
  laboratory: { roles: ["lab_staff"], module: "laboratory" },
  inventory: { roles: ["pharmacist"], module: "inventory" },
  inpatient: { roles: ["nurse", "doctor"], module: "inpatient" },
};

/** Roles offered in the form, everyday ones first. The owner's own role is given only on the Staff page. */
export const WORKPLACES = ["doctor", "receptionist", "cashier", "nurse", "diagnostics", "lab_staff", "pharmacist", "accountant", "head_doctor", "clinic_admin", "branch_manager", "hr_manager"] as const;

export async function workplaces(ctx: ClinicContext) {
  requirePermission(ctx, "clinic.settings.read");
  const [use, members] = await inClinic(ctx, async (tx) => {
    const u = await sectionUse(tx, ctx.tenant.id);
    const m = await tx.membership.findMany({ where: { tenantId: ctx.tenant.id, status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { user: { select: { fullName: true } }, roles: { select: { role: { select: { key: true } } } } } });
    return [u, m] as const;
  });
  return SECTIONS.map((section) => {
    const s = SECTION_OF[section];
    const u = use.find((x) => x.section === section)!;
    return {
      ...u,
      module: s.module ?? null,
      on: !s.module || ctx.modules.has(s.module as never),
      role: s.roles[0]!,
      people: members.filter((m) => m.roles.some((r) => s.roles.includes(r.role.key))).map((m) => m.user.fullName),
    };
  });
}

export const WORK_DAYS = ["none", "mon_fri", "mon_sat", "every_day"] as const;
const DAYS: Record<(typeof WORK_DAYS)[number], number> = { none: 0, mon_fri: 5, mon_sat: 6, every_day: 7 };

export const workerSchema = z
  .object({
    fullName: z.string(),
    username: z.string(),
    password: z.string(),
    workplace: z.enum(WORKPLACES),
    specialty: z.union([z.literal("").transform(() => undefined), z.enum(SPECIALTIES)]).optional(),
    cabinet: z
      .string()
      .trim()
      .max(40, "validation.tooLong")
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    days: z.enum(WORK_DAYS).default("mon_sat"),
    start: z.string().default("09:00"),
    end: z.string().default("18:00"),
  })
  .superRefine((v, c) => {
    if (v.workplace !== "doctor" && v.workplace !== "head_doctor") return;
    if (!v.specialty) c.addIssue({ code: "custom", message: "validation.required", path: ["specialty"] });
    if (v.days === "none") return;
    const [from, to] = [parseHm(v.start), parseHm(v.end)];
    if (from === null) c.addIssue({ code: "custom", message: "validation.time", path: ["start"] });
    else if (to === null) c.addIssue({ code: "custom", message: "validation.time", path: ["end"] });
    else if (from >= to) c.addIssue({ code: "custom", message: "validation.timeOrder", path: ["end"] });
  });

/** Adds a person ready to work. Everything is checked before the account is made. */
export async function addWorker(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<string> {
  requirePermission(ctx, "staff.manage");
  const v = workerSchema.parse(raw);
  const doctor = v.workplace === "doctor" || v.workplace === "head_doctor";
  if (doctor) requirePermission(ctx, "schedules.manage");
  const tenantId = ctx.tenant.id;
  const branch = doctor && v.days !== "none" ? await inClinic(ctx, async (tx) => (await tx.branch.findMany({ where: { tenantId, archivedAt: null }, orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true } })).find((b) => canUseBranch(ctx, b.id))) : undefined;
  if (doctor && v.days !== "none" && !branch) throw new DomainError("errors.notFound");
  if (branch) assertBranch(ctx, branch.id);

  const username = await addStaffMember(ctx, { fullName: v.fullName, username: v.username, password: v.password, roleKeys: [v.workplace] }, meta);
  if (!doctor) return username;

  await inClinic(ctx, async (tx) => {
    const member = await tx.membership.findFirstOrThrow({ where: { tenantId, user: { username } }, select: { id: true } });
    const kit = kitFor(v.specialty);
    const [departments, services] = await sequential([
      tx.department.findMany({ where: { tenantId, archivedAt: null, specialty: { in: [v.specialty!, ...(kit ? [kit.key] : [])] } }, select: { id: true, specialty: true } }),
      tx.service.findMany({ where: { tenantId, archivedAt: null, departmentId: { not: null } }, select: { id: true, departmentId: true } }),
    ]);
    const department = departments.find((d) => d.specialty === v.specialty) ?? departments[0];
    const profileId = uuidv7();
    await tx.doctorProfile.create({ data: { id: profileId, tenantId, membershipId: member.id, specialty: v.specialty!, departmentId: department?.id, cabinet: v.cabinet } });
    // What the department does is what its doctor does; the list is changed on the doctor's page.
    const ids = new Set(department ? services.filter((s) => s.departmentId === department.id).map((s) => s.id) : []);
    if (department && kit) for (const id of await kitServiceIds(tx, ctx, kit)) ids.add(id);
    if (ids.size) await tx.doctorService.createMany({ data: [...ids].map((serviceId) => ({ tenantId, doctorProfileId: profileId, serviceId })) });
    if (branch) {
      await tx.workSchedule.createMany({
        data: Array.from({ length: DAYS[v.days] }, (_, i) => ({ id: uuidv7(), tenantId, doctorProfileId: profileId, branchId: branch.id, weekday: i + 1, startMinute: parseHm(v.start)!, endMinute: parseHm(v.end)! })),
      });
    }
    await auditClinic(tx, ctx, meta, { action: "doctor_profile.created", entityType: "DoctorProfile", entityId: profileId, metadata: { specialty: v.specialty!, serviceCount: ids.size, days: DAYS[v.days] } });
  });
  return username;
}
