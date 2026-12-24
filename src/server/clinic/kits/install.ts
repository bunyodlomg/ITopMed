import "server-only";
import { createTranslator } from "use-intl/core";
import { Prisma } from "@/generated/prisma/client";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/config";
import { dominantScript, toUzCyrillic } from "@/lib/uz-script";
import type { ClinicContext } from "../../auth/clinic-auth";
import type { RequestMeta } from "../../auth/platform-auth";
import { sequential, type Tx } from "../../db";
import { medicineRow, medicineSchema } from "../../emr/medicines";
import { DomainError } from "../../errors";
import type { ModuleKey } from "../../modules/catalog";
import { uuidv7 } from "../../security/crypto";
import { planModules, writeModule } from "../clinic-modules";
import { auditClinic, inClinic, requirePermission } from "../context";
import { templateSchema } from "../templates";
import { KITS, kitFor, type Kit, type KitService } from "./data";

/**
 * Opens a department of one field in a clinic with everything it works with. Only adds: a service, form or
 * medicine the clinic already has (same code or name) stays exactly as the clinic keeps it, so it is safe
 * to run again and on a clinic that is already working.
 */
export interface KitResult {
  departmentId: string;
  services: number;
  forms: number;
  medicines: number;
  modulesOn: ModuleKey[];
  /** Modules the set works best with that the clinic's plan does not include. */
  modulesMissing: ModuleKey[];
}

const localeOf = (ctx: ClinicContext): Locale => (isLocale(ctx.tenant.defaultLocale) ? ctx.tenant.defaultLocale : DEFAULT_LOCALE);
const norm = (s: string) => s.replace(/['`ʻʼ‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();

/** Placeholders, international marks and Latin medical terms stay as they are on any blank. */
const KEEP = /(\{\{[^}]*\}\}|\b(?:sph|cyl|ax|visus|Qmax|Qave|SpO|HbA1c|Helicobacter pylori|status localis)\b)/;
const cyr = (s: string) =>
  s
    .split(KEEP)
    .map((part, i) => (i % 2 ? part : toUzCyrillic(part.replace(/\bGs\b/g, "Гц"))))
    .join("");
/** A text written in Uzbek Latin, in the script the clinic works in (a Cyrillic blank is left as it is). */
export function forLocale(locale: Locale, text: string): string {
  return (locale === "uz-Cyrl" || locale === "ru") && dominantScript(text) === "latn" ? cyr(text) : text;
}
/** Field lines: the key (first column) is code, the rest is text. */
function fieldsForLocale(locale: Locale, fields: string): string {
  if (dominantScript(fields.split("\n").map((l) => l.split("|").slice(1).join(" ")).join(" ")) !== "latn" || (locale !== "uz-Cyrl" && locale !== "ru")) return fields;
  return fields
    .split("\n")
    .map((l) => {
      const [key, ...rest] = l.split("|");
      return [key, ...rest.map(cyr)].join("|");
    })
    .join("\n");
}
export function serviceName(locale: Locale, s: KitService): string {
  return locale === "ru" ? s.name.ru : locale === "en" ? s.name.en : forLocale(locale, s.name.uz);
}

const nameVariants = (s: KitService) => [s.name.uz, toUzCyrillic(s.name.uz), s.name.ru, s.name.en].map(norm);
function matchService<T extends { code: string; name: string }>(have: T[], s: KitService): T | undefined {
  const names = nameVariants(s);
  return have.find((x) => names.includes(norm(x.name))) ?? have.find((x) => x.code === s.code);
}

/** The clinic's own services that belong to a set (by name or code), for the doctors of that field. */
export async function kitServiceIds(tx: Tx, ctx: ClinicContext, kit: Kit): Promise<string[]> {
  const have = await tx.service.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, select: { id: true, code: true, name: true } });
  return [...new Set(kit.services.map((s) => matchService(have, s)?.id).filter((x): x is string => Boolean(x)))];
}

/** Templates of a set as the Templates page would save them (checked by the same schema). */
export function kitTemplates(kit: Kit, locale: Locale) {
  const forms = kit.forms.map((f) => ({ source: f.name, input: { kind: "DIAGNOSTIC", name: forLocale(locale, f.name), study: f.study, fieldsText: fieldsForLocale(locale, f.fields), body: forLocale(locale, f.body), conclusion: forLocale(locale, f.conclusion ?? ""), refs: f.refs ?? "" } }));
  const notes = kit.notes.map((n) => ({ source: n.name, input: { kind: "NOTE", name: forLocale(locale, n.name), specialty: kit.key, note: Object.fromEntries(Object.entries(n.sections).map(([k, v]) => [k, forLocale(locale, v ?? "")])) } }));
  const documents = kit.documents.map((d) => ({ source: d.name, input: { kind: "DOCUMENT", name: d.name, specialty: d.specialty ?? "", body: d.body } }));
  return [...forms, ...documents, ...notes].map((t) => ({ source: t.source, ...templateSchema.parse(t.input) }));
}

/** Installs a set inside the caller's clinic transaction. */
export async function installKitIn(tx: Tx, ctx: ClinicContext, kit: Kit, meta: RequestMeta, opts: { modules?: boolean } = {}): Promise<KitResult> {
  const tenantId = ctx.tenant.id;
  const locale = localeOf(ctx);
  // Two clicks at once must not add everything twice.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"kit:" + tenantId}, 0))`;

  const messages = (await import(`../../../../messages/${locale}.json`)).default;
  const t = createTranslator({ locale, messages, namespace: "specialties" });
  const title = t(kit.key as never) as string;

  const departments = await tx.department.findMany({ where: { tenantId, archivedAt: null }, select: { id: true, name: true, specialty: true } });
  let department = departments.find((d) => d.specialty === kit.key) ?? departments.find((d) => norm(d.name) === norm(title));
  if (!department) {
    department = await tx.department.create({ data: { id: uuidv7(), tenantId, name: title, specialty: kit.key }, select: { id: true, name: true, specialty: true } });
  } else if (!department.specialty) await tx.department.update({ where: { id: department.id }, data: { specialty: kit.key }, select: { id: true } });
  const departmentId = department.id;

  // Services: an archived one was put away by the clinic and stays away.
  const have = await tx.service.findMany({ where: { tenantId }, select: { id: true, code: true, name: true, kind: true, departmentId: true, archivedAt: true } });
  const freshServices: Prisma.ServiceCreateManyInput[] = [];
  const idOf = new Map<string, string>();
  const adopt: string[] = [];
  for (const s of kit.services) {
    const found = matchService(have, s);
    if (found) {
      if (found.archivedAt) continue;
      idOf.set(s.code, found.id);
      if (!found.departmentId) adopt.push(found.id);
      continue;
    }
    const id = uuidv7();
    idOf.set(s.code, id);
    // Price 0 = "not set yet": invoicing refuses such services until the clinic sets a price.
    freshServices.push({ id, tenantId, code: s.code, name: serviceName(locale, s), kind: s.kind, durationMinutes: s.minutes, priceMinor: 0n, currency: ctx.tenant.currency, departmentId });
  }
  if (freshServices.length) await tx.service.createMany({ data: freshServices });
  if (adopt.length) await tx.service.updateMany({ where: { tenantId, id: { in: adopt }, departmentId: null }, data: { departmentId } });

  // What the laboratory measures: only for tests that have nothing yet. Norms are the clinic's own to write.
  const tests = kit.services.filter((s) => s.analytes && idOf.has(s.code) && (have.find((h) => h.id === idOf.get(s.code))?.kind ?? "LAB_TEST") === "LAB_TEST");
  if (tests.length) {
    const measured = new Set((await tx.labAnalyte.findMany({ where: { tenantId, serviceId: { in: tests.map((s) => idOf.get(s.code)!) } }, select: { serviceId: true } })).map((x) => x.serviceId));
    const data = tests
      .filter((s) => !measured.has(idOf.get(s.code)!))
      .flatMap((s) => s.analytes!.map((x, sortOrder) => ({ id: uuidv7(), tenantId, serviceId: idOf.get(s.code)!, name: forLocale(locale, x.name), unit: x.unit, sortOrder })));
    if (data.length) await tx.labAnalyte.createMany({ data });
  }

  // Forms, papers and notes; a form opens by itself for the one service it belongs to.
  const existing = new Set((await tx.clinicTemplate.findMany({ where: { tenantId, archivedAt: null }, select: { kind: true, name: true } })).map((x) => `${x.kind}:${norm(x.name)}`));
  const freshForms = kitTemplates(kit, locale)
    .filter((x) => !existing.has(`${x.kind}:${norm(x.name)}`))
    .map(({ source, ...x }) => {
      const owners = kit.services.filter((s) => s.forms?.includes(source));
      return { id: uuidv7(), tenantId, ...x, serviceId: x.kind === "DIAGNOSTIC" && owners.length === 1 ? (idOf.get(owners[0]!.code) ?? null) : null, createdById: ctx.principal.user.id };
    });
  if (freshForms.length) await tx.clinicTemplate.createMany({ data: freshForms });

  const medicineKey = (m: { name: string; strength?: string | null }) => `${norm(m.name)}|${norm(m.strength ?? "")}`;
  let medicines = 0;
  if (kit.medicines.length) {
    const known = new Set((await tx.medicine.findMany({ where: { tenantId, archivedAt: null }, select: { name: true, strength: true } })).map(medicineKey));
    const data = kit.medicines.map((m) => medicineSchema.parse(m)).filter((m) => !known.has(medicineKey(m))).map((m) => ({ id: uuidv7(), tenantId, ...medicineRow(m), createdById: ctx.principal.user.id }));
    if (data.length) await tx.medicine.createMany({ data });
    medicines = data.length;
  }

  const inPlan = await planModules(tx, tenantId);
  const on = new Set((await tx.tenantModule.findMany({ where: { tenantId, enabled: true }, select: { moduleKey: true } })).map((m) => m.moduleKey));
  // The setup assistant decides on modules itself (a one-doctor office stays simple).
  const modulesOn = opts.modules === false ? [] : kit.modules.filter((m) => inPlan.has(m) && !on.has(m));
  for (const m of modulesOn) await writeModule(tx, ctx, m, true);

  const result: KitResult = { departmentId, services: freshServices.length, forms: freshForms.length, medicines, modulesOn, modulesMissing: kit.modules.filter((m) => !inPlan.has(m) && !on.has(m)) };
  await auditClinic(tx, ctx, meta, { action: "clinic.kit_installed", entityType: "Department", entityId: departmentId, metadata: { kit: kit.key, services: result.services, forms: result.forms, medicines, modules: modulesOn } });
  return result;
}

export async function installKit(ctx: ClinicContext, specialty: string, meta: RequestMeta): Promise<KitResult> {
  requirePermission(ctx, "clinic.settings.manage");
  const kit = KITS.find((k) => k.key === specialty);
  if (!kit) throw new DomainError("errors.invalidInput");
  return inClinic(ctx, (tx) => installKitIn(tx, ctx, kit, meta));
}

/** Every set with whether the clinic has that department, who works in it and what is in it. */
export async function listKits(ctx: ClinicContext) {
  requirePermission(ctx, "clinic.settings.read");
  const locale = localeOf(ctx);
  const [departments, doctors] = await inClinic(ctx, (tx) =>
    sequential([
      tx.department.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, specialty: true, _count: { select: { services: { where: { archivedAt: null } } } } } }),
      tx.doctorProfile.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, membership: { status: "ACTIVE" } }, select: { specialty: true, departmentId: true, membership: { select: { user: { select: { fullName: true } } } } } }),
    ] as const),
  );
  const kits = KITS.map((k) => ({
    key: k.key,
    services: k.services.map((s) => serviceName(locale, s)),
    forms: k.forms.map((f) => forLocale(locale, f.name)),
    notes: k.notes.length,
    medicines: k.medicines.length,
    modules: k.modules,
    installed: departments.some((d) => d.specialty === k.key),
  }));
  return {
    kits,
    departments: departments.map((d) => ({
      id: d.id,
      name: d.name,
      specialty: d.specialty,
      services: d._count.services,
      doctors: doctors.filter((x) => (x.departmentId ? x.departmentId === d.id : d.specialty !== null && kitFor(x.specialty)?.key === d.specialty)).map((x) => x.membership.user.fullName),
    })),
  };
}
