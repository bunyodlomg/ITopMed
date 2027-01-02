import "server-only";
import { createTranslator } from "use-intl/core";
import { z } from "zod";
import type { TemplateKind } from "@/generated/prisma/client";
import { DEFAULT_LOCALE, LOCALES, isLocale, type Locale } from "@/i18n/config";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { DomainError } from "../errors";
import { NOTE_SECTIONS } from "../emr/record";
import { SPECIALTIES } from "../scheduling/specialties";
import { uuidv7 } from "../security/crypto";
import { DIAGNOSTIC_KINDS } from "@/lib/diagnostics";
import { toUzLatin } from "@/lib/uz-script";
import { fieldLines, parseFieldLines, parseTemplateContent, unknownPlaceholders, type DiagnosticTemplateContent } from "@/lib/diagnostic-template";
import { SCHEME_TEXTS, parseSchemeContent, parseSchemeLines, schemeLines, type RxSchemeContent, type RxSchemeTexts } from "@/lib/rx-scheme";
import { prescriptionSchema } from "../emr/prescriptions";
import { auditClinic, inClinic, requirePermission } from "./context";

/**
 * Templates the clinic builds itself: note templates (pre-filled visit note
 * sections) and printable documents with placeholders. Generic text only —
 * patient data is filled in at print time from the visit, never stored here.
 */

/** Placeholders a document may use; filled from the visit at print time. */
export const PLACEHOLDERS = [
  "patient.fullName",
  "patient.birthDate",
  "patient.mrn",
  "patient.sex",
  "patient.age",
  "patient.address",
  "visit.date",
  "doctor.fullName",
  "doctor.specialty",
  "clinic.name",
  "clinic.address",
  "clinic.phone",
  "note.complaints",
  "note.history",
  "note.examination",
  "note.assessment",
  "note.plan",
  "diagnoses",
  "diagnoses.primary",
  "diagnoses.secondary",
  "diagnoses.complications",
  "vitals.bp",
  "vitals.pulse",
  "vitals.weight",
  "vitals.height",
  "vitals.spo2",
  "vitals.line",
  "prescriptions",
  "prescriptions.schedule",
  "treatment",
  "labs",
  "visit.nextVisit",
  "doctor.phone",
  "doctor.telegram",
  "today",
  "care.since",
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

/**
 * A blank whose recommendations are the medicines and then the doctor's lines, one under the other
 * ("Тавсия:\n{{prescriptions}}\n{{note.plan}}"), is the doctor's one numbered list: printed as
 * {{treatment}} (medicines written his way, the lines numbered on after them), as on the visit sheet.
 */
export function asOneTreatmentList(content: string): string {
  return content.replace(/\{\{\s*prescriptions\s*\}\}[ \t]*\r?\n[ \t]*\{\{\s*note\.plan\s*\}\}/g, "{{treatment}}");
}

/**
 * Which of a clinic's papers is the visit's own (the one the visit sheet shows): the more of the
 * visit it prints (complaints, examination, diagnosis, recommendations…), the more it is. A
 * certificate prints a little of it, a consent form none.
 */
export function visitPaperScore(content: string): number {
  const keys = new Set([...content.matchAll(/\{\{\s*([a-zA-Z.]+)\s*\}\}/g)].map((m) => m[1]!));
  return ["note.complaints", "note.history", "note.examination", "diagnoses.primary", "diagnoses.secondary", "diagnoses.complications", "treatment", "prescriptions", "note.plan", "visit.date", "vitals.line"].filter((k) => keys.has(k)).length;
}

/**
 * A visit blank in the parts the paper sets apart: `body` (patient, diagnosis, recommendations: the large
 * text) and `sign` (the doctor's line under them, which goes to the foot of the sheet). The tests to take
 * and the doctor's phone and Telegram leave the text: the foot prints them itself, whether the blank
 * foresees them or not. Any other paper stays whole.
 */
export function visitPaperParts(content: string): { body: string; sign: string | null } {
  if (visitPaperScore(content) < 4) return { body: content, sign: null };
  const has = (line: string, keys: string) => new RegExp(`\\{\\{\\s*(?:${keys})\\s*\\}\\}`).test(line);
  const lines = asOneTreatmentList(content).split("\n");
  const plan = lines.findLastIndex((l) => has(l, "treatment|prescriptions|note\\.plan"));
  const out: string[] = [];
  let sign: string | null = null;
  lines.forEach((line, i) => {
    if (has(line, "labs")) {
      // With its own heading ("Topshirilishi kerak bo'lgan tahlillar:").
      if (/^[^{}]*:\s*$/.test(out.at(-1) ?? "") && out.at(-1)!.trim()) out.pop();
    } else if (i > plan && has(line, "doctor\\.fullName") && sign === null) sign = line;
    else if (!(i > plan && has(line, "doctor\\.phone|doctor\\.telegram"))) out.push(line);
  });
  return { body: out.join("\n").trimEnd(), sign };
}

/**
 * Replaces {{placeholder}} with values; unknown placeholders stay visible so
 * mistakes are noticed. A line whose placeholders are ALL known and empty is
 * dropped ("Asorati: {{diagnoses.complications}}" disappears when there is none).
 */
export function renderDocument(content: string, values: Partial<Record<Placeholder, string>>): string {
  const known = (key: string) => (PLACEHOLDERS as readonly string[]).includes(key);
  const re = /\{\{\s*([a-zA-Z.]+)\s*\}\}/g;
  const lines = asOneTreatmentList(content).split("\n");
  // A line whose placeholders all came out empty is left off the paper…
  const empty = lines.map((line) => {
    const keys = [...line.matchAll(re)].map((m) => m[1]!);
    return keys.length > 0 && keys.every((k) => known(k) && !(values[k as Placeholder] ?? "").trim());
  });
  // …and so is a heading on its own line ("Shikoyatlar:") when everything under it was left off.
  const heading = (line: string) => /^\s*[^:{}\d\n]{2,60}:\s*$/.test(line);
  const startsBlock = (line: string) => heading(line) || /^\s*[^:{}\d\n]{2,40}:\s*\S/.test(line);
  const bare = lines.map((line, i) => {
    if (!heading(line)) return false;
    let j = i + 1;
    let under = 0;
    for (; j < lines.length && lines[j]!.trim() && !startsBlock(lines[j]!); j++) {
      if (!empty[j]) return false;
      under++;
    }
    return under > 0;
  });
  return lines
    .flatMap((line, i) => (empty[i] || bare[i] ? [] : [line.replace(re, (m, key: string) => (known(key) ? (values[key as Placeholder] ?? "") : m))]))
    .join("\n")
    .replace(/^(?:[ \t]*\n)+/, "") // the gaps those lines leave: none at the top, one blank line at most between
    .replace(/\n(?:[ \t]*\n){2,}/g, "\n\n");
}

const sectionText = z.string().max(10_000, "validation.tooLong").default("");
export const noteContentSchema = z.object(Object.fromEntries(NOTE_SECTIONS.map((s) => [s, sectionText])) as Record<(typeof NOTE_SECTIONS)[number], typeof sectionText>);
export type NoteContent = z.infer<typeof noteContentSchema>;

export const templateSchema = z
  .object({
    kind: z.enum(["NOTE", "DOCUMENT", "DIAGNOSTIC", "PRESCRIPTION"]),
    name: z.string().trim().min(2, "validation.required").max(120, "validation.tooLong"),
    specialty: z.union([z.literal("").transform(() => undefined), z.enum(SPECIALTIES)]).optional(),
    /** Optional: the service this template belongs to (offered first in visits with it). */
    serviceId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
    body: z.string().max(20_000, "validation.tooLong").default(""),
    note: noteContentSchema.optional(),
    /** DIAGNOSTIC: study type, fields (one per line), default conclusion. */
    study: z.enum(DIAGNOSTIC_KINDS).optional(),
    fieldsText: z.string().max(20_000, "validation.tooLong").default(""),
    conclusion: z.string().max(5_000, "validation.tooLong").default(""),
    /** DIAGNOSTIC: the clinic's reference tables shown beside the blank ("# Title", header, rows; cells by "|"). */
    refs: z.string().max(20_000, "validation.tooLong").default(""),
    /** PRESCRIPTION: one medicine per line, see src/lib/rx-scheme.ts. */
    schemeText: z.string().max(20_000, "validation.tooLong").default(""),
    /** PRESCRIPTION: the diagnosis the medicines are for, and the recommendations after them. */
    dxPrimary: z.string().max(2_000, "validation.tooLong").default(""),
    dxSecondary: z.string().max(2_000, "validation.tooLong").default(""),
    dxComplication: z.string().max(2_000, "validation.tooLong").default(""),
    plan: z.string().max(10_000, "validation.tooLong").default(""),
  })
  .transform((v, c) => {
    if (v.kind === "PRESCRIPTION") {
      const { items, badLines } = parseSchemeLines(v.schemeText);
      // Each line must also be a valid prescription (lengths, intake times, days), so applying it never fails later.
      items.forEach((it, i) => {
        if (!prescriptionSchema.safeParse(it).success) badLines.push(i + 1);
      });
      if (badLines.length) {
        c.addIssue({ code: "custom", message: "validation.templateFieldLines", path: ["schemeText"], params: { lines: [...new Set(badLines)].sort((a, b) => a - b).join(", ") } });
        return z.NEVER;
      }
      const texts: RxSchemeTexts = Object.fromEntries(SCHEME_TEXTS.map((k) => [k, v[k].replace(/\r\n/g, "\n").trim()]).filter(([, x]) => x));
      if ((!items.length && !texts.dxPrimary) || items.length > 30) {
        c.addIssue({ code: "custom", message: items.length ? "validation.tooLong" : "validation.required", path: ["schemeText"] });
        return z.NEVER;
      }
      const content: RxSchemeContent = { items, ...texts };
      return { kind: "PRESCRIPTION" as TemplateKind, name: v.name, specialty: v.specialty ?? null, serviceId: v.serviceId ?? null, content: JSON.stringify(content) };
    }
    if (v.kind === "DIAGNOSTIC") {
      const { fields, badLines } = parseFieldLines(v.fieldsText);
      if (badLines.length) {
        c.addIssue({ code: "custom", message: "validation.templateFieldLines", path: ["fieldsText"], params: { lines: badLines.join(", ") } });
        return z.NEVER;
      }
      if (!fields.length) {
        c.addIssue({ code: "custom", message: "validation.required", path: ["fieldsText"] });
        return z.NEVER;
      }
      if (!v.body.trim()) {
        c.addIssue({ code: "custom", message: "validation.required", path: ["body"] });
        return z.NEVER;
      }
      if (unknownPlaceholders(v.body, fields).length) {
        c.addIssue({ code: "custom", message: "validation.templateUnknownPlaceholders", path: ["body"] });
        return z.NEVER;
      }
      const content: DiagnosticTemplateContent = { study: v.study ?? "OTHER", fields, body: v.body.trim(), ...(v.conclusion.trim() ? { conclusion: v.conclusion.trim() } : {}), ...(v.refs.trim() ? { refs: v.refs.trim() } : {}) };
      return { kind: "DIAGNOSTIC" as TemplateKind, name: v.name, specialty: v.specialty ?? null, serviceId: v.serviceId ?? null, content: JSON.stringify(content) };
    }
    const content = v.kind === "NOTE" ? JSON.stringify(v.note ?? {}) : v.body.trim();
    if (v.kind === "NOTE" ? Object.values(v.note ?? {}).every((x) => !x.trim()) : !content) {
      c.addIssue({ code: "custom", message: "validation.required", path: [v.kind === "NOTE" ? "complaints" : "body"] });
      return z.NEVER;
    }
    return { kind: v.kind as TemplateKind, name: v.name, specialty: v.specialty ?? null, serviceId: v.serviceId ?? null, content };
  });

export function parseNoteContent(content: string): NoteContent {
  try {
    return noteContentSchema.parse(JSON.parse(content));
  } catch {
    return noteContentSchema.parse({});
  }
}

function canUse(ctx: ClinicContext) {
  requirePermission(ctx, "clinic.settings.read", "emr.write", "emr.read", "documents.print");
}

export async function listTemplates(ctx: ClinicContext, opts: { kind?: TemplateKind; specialty?: string | null } = {}) {
  canUse(ctx);
  return inClinic(ctx, (tx) =>
    tx.clinicTemplate.findMany({
      where: {
        tenantId: ctx.tenant.id,
        archivedAt: null,
        ...(opts.kind ? { kind: opts.kind } : {}),
        ...(opts.specialty !== undefined ? { OR: [{ specialty: null }, ...(opts.specialty ? [{ specialty: opts.specialty }] : [])] } : {}),
      },
      orderBy: [{ kind: "asc" }, { name: "asc" }],
    }),
  );
}

/**
 * The templates a doctor sees in a visit: those for every specialty or the
 * doctor's own, and - when a template belongs to a service - only if the visit
 * has that service or the doctor provides it. The visit's own services first.
 */
export async function templatesForVisit(ctx: ClinicContext, visit: { doctorProfileId: string; serviceIds: string[] }) {
  canUse(ctx);
  return inClinic(ctx, async (tx) => {
    const doctor = await tx.doctorProfile.findUnique({ where: { id: visit.doctorProfileId }, select: { specialty: true, services: { select: { serviceId: true } } } });
    const visitServices = new Set(visit.serviceIds);
    const offered = new Set([...visitServices, ...(doctor?.services.map((s) => s.serviceId) ?? [])]);
    const rows = await tx.clinicTemplate.findMany({
      where: { tenantId: ctx.tenant.id, archivedAt: null, OR: [{ specialty: null }, ...(doctor ? [{ specialty: doctor.specialty }] : [])] },
      orderBy: [{ kind: "asc" }, { name: "asc" }],
    });
    return rows
      .filter((t) => !t.serviceId || offered.has(t.serviceId))
      .sort((a, b) => Number(Boolean(b.serviceId && visitServices.has(b.serviceId))) - Number(Boolean(a.serviceId && visitServices.has(a.serviceId))) || Number(Boolean(b.specialty)) - Number(Boolean(a.specialty)));
  });
}

export async function getTemplate(ctx: ClinicContext, id: string) {
  canUse(ctx);
  if (!z.uuid().safeParse(id).success) throw new DomainError("errors.notFound");
  const t = await inClinic(ctx, (tx) => tx.clinicTemplate.findFirst({ where: { id, tenantId: ctx.tenant.id, archivedAt: null } }));
  if (!t) throw new DomainError("errors.notFound");
  return t;
}

/** What a doctor writes for their own work: treatments and visit notes. Papers and study forms are the clinic's. */
const DOCTOR_KINDS: TemplateKind[] = ["PRESCRIPTION", "NOTE"];

/**
 * Whoever manages the clinic changes every template. A doctor makes treatment and note templates and
 * changes those they made themselves; the others they use, or copy into one of their own.
 */
export function mayWriteTemplate(ctx: ClinicContext, kind: TemplateKind, createdById?: string): boolean {
  if (ctx.permissions.has("clinic.settings.manage")) return true;
  return ctx.permissions.has("emr.write") && DOCTOR_KINDS.includes(kind) && (createdById === undefined || createdById === ctx.principal.user.id);
}

/** The same rule as a filter, so that a changed row is one this person may change. */
function writable(ctx: ClinicContext) {
  return ctx.permissions.has("clinic.settings.manage") ? {} : { createdById: ctx.principal.user.id, kind: { in: DOCTOR_KINDS } };
}

export async function saveTemplate(ctx: ClinicContext, id: string | null, raw: unknown, meta: RequestMeta): Promise<string> {
  requirePermission(ctx, "clinic.settings.manage", "emr.write");
  const input = templateSchema.parse(raw);
  if (!mayWriteTemplate(ctx, input.kind)) throw new DomainError("errors.forbidden");
  return inClinic(ctx, async (tx) => {
    if (input.serviceId && !(await tx.service.findFirst({ where: { id: input.serviceId, archivedAt: null }, select: { id: true } }))) throw new DomainError("errors.notFound");
    if (id) {
      if (!z.uuid().safeParse(id).success) throw new DomainError("errors.notFound");
      const r = await tx.clinicTemplate.updateMany({ where: { AND: [{ id, tenantId: ctx.tenant.id, archivedAt: null, kind: input.kind }, writable(ctx)] }, data: { name: input.name, specialty: input.specialty, serviceId: input.serviceId, content: input.content } });
      if (r.count !== 1) throw new DomainError("errors.notFound");
      await auditClinic(tx, ctx, meta, { action: "template.updated", entityType: "ClinicTemplate", entityId: id, metadata: { kind: input.kind } });
      return id;
    }
    const newId = uuidv7();
    await tx.clinicTemplate.create({ data: { id: newId, tenantId: ctx.tenant.id, ...input, createdById: ctx.principal.user.id } });
    await auditClinic(tx, ctx, meta, { action: "template.created", entityType: "ClinicTemplate", entityId: newId, metadata: { kind: input.kind } });
    return newId;
  });
}

export async function archiveTemplate(ctx: ClinicContext, id: string, meta: RequestMeta) {
  requirePermission(ctx, "clinic.settings.manage", "emr.write");
  if (!z.uuid().safeParse(id).success) throw new DomainError("errors.notFound");
  await inClinic(ctx, async (tx) => {
    const r = await tx.clinicTemplate.updateMany({ where: { AND: [{ id, tenantId: ctx.tenant.id, archivedAt: null }, writable(ctx)] }, data: { archivedAt: new Date() } });
    if (r.count !== 1) throw new DomainError("errors.notFound");
    await auditClinic(tx, ctx, meta, { action: "template.archived", entityType: "ClinicTemplate", entityId: id });
  });
}

/** Ready-made templates in the clinic's language (visit summary, referral, certificate, two note templates). Skips names that exist. */
export async function addStandardTemplates(ctx: ClinicContext, meta: RequestMeta): Promise<number> {
  requirePermission(ctx, "clinic.settings.manage");
  const locale: Locale = isLocale(ctx.tenant.defaultLocale) ? ctx.tenant.defaultLocale : DEFAULT_LOCALE;
  const messages = (await import(`../../../messages/${locale}.json`)).default;
  const tr = createTranslator({ locale, messages, namespace: "templates.std" });
  // Catalogs write placeholders as [[name]] ({{…}} is not valid ICU message syntax).
  const t = (key: Parameters<typeof tr>[0]) => tr(key).replace(/\[\[([a-zA-Z.]+)\]\]/g, "{{$1}}");
  const docs: { kind: TemplateKind; name: string; specialty: string | null; content: string }[] = [
    { kind: "DOCUMENT", name: t("summaryName"), specialty: null, content: t("summaryBody") },
    { kind: "DOCUMENT", name: t("referralName"), specialty: null, content: t("referralBody") },
    { kind: "DOCUMENT", name: t("certificateName"), specialty: null, content: t("certificateBody") },
    { kind: "DOCUMENT", name: t("cardioDocName"), specialty: "cardiology", content: t("cardioDocBody") },
    {
      kind: "NOTE",
      name: t("noteGeneralName"),
      specialty: null,
      content: JSON.stringify({ complaints: "", history: t("noteGeneralHistory"), examination: t("noteGeneralExam"), assessment: "", plan: "" }),
    },
    {
      kind: "NOTE",
      name: t("noteCardioName"),
      specialty: "cardiology",
      content: JSON.stringify({ complaints: t("noteCardioComplaints"), history: t("noteCardioHistory"), examination: t("noteCardioExam"), assessment: "", plan: t("noteCardioPlan") }),
    },
  ];
  return inClinic(ctx, async (tx) => {
    const have = await tx.clinicTemplate.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, select: { name: true, kind: true, specialty: true } });
    const existing = new Set(have.map((x) => x.name));
    // A field that already has its own form of that kind (from its department's set) does not get a second one.
    const fresh = docs.filter((d) => !existing.has(d.name) && !(d.specialty && have.some((x) => x.kind === d.kind && x.specialty === d.specialty)));
    if (fresh.length) {
      await tx.clinicTemplate.createMany({ data: fresh.map((d) => ({ id: uuidv7(), tenantId: ctx.tenant.id, ...d, createdById: ctx.principal.user.id })) });
      await auditClinic(tx, ctx, meta, { action: "template.standard_added", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { count: fresh.length } });
    }
    return fresh.length;
  });
}

/** The ready-made set's texts in every language, per template name: what "untouched" looks like. */
let standardTexts: Promise<Map<string, { kind: TemplateKind; sections: Record<string, Set<string>> }[]>> | null = null;
function loadStandardTexts() {
  standardTexts ??= (async () => {
    const lineSet = (s: string) => new Set(s.replace(/\[\[([a-zA-Z.]+)\]\]/g, "{{$1}}").split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const byName = new Map<string, { kind: TemplateKind; sections: Record<string, Set<string>> }[]>();
    const add = (name: string, kind: TemplateKind, sections: Record<string, string>) => {
      const list = byName.get(name) ?? [];
      list.push({ kind, sections: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, lineSet(v)])) });
      byName.set(name, list);
    };
    for (const locale of LOCALES) {
      const std = ((await import(`../../../messages/${locale}.json`)).default as { templates: { std: Record<string, string> } }).templates.std;
      add(std.summaryName!, "DOCUMENT", { body: std.summaryBody! });
      add(std.referralName!, "DOCUMENT", { body: std.referralBody! });
      add(std.certificateName!, "DOCUMENT", { body: std.certificateBody! });
      add(std.cardioDocName!, "DOCUMENT", { body: std.cardioDocBody! });
      add(std.noteGeneralName!, "NOTE", { history: std.noteGeneralHistory!, examination: std.noteGeneralExam! });
      add(std.noteCardioName!, "NOTE", { complaints: std.noteCardioComplaints!, history: std.noteCardioHistory!, examination: std.noteCardioExam!, plan: std.noteCardioPlan! });
    }
    return byName;
  })();
  return standardTexts;
}

/**
 * Templates of the ready-made set the clinic never changed (the same name and
 * every line taken from that set, in any language, an older shorter version
 * included). A clinic that brought its own blanks (e.g. from its Word files)
 * works from those; the untouched starters only add look-alike buttons.
 */
export async function untouchedStarterIds(rows: { id: string; kind: TemplateKind; name: string; content: string }[]): Promise<Set<string>> {
  const std = await loadStandardTexts();
  const out = new Set<string>();
  for (const r of rows) {
    const candidates = (std.get(r.name.trim()) ?? []).filter((c) => c.kind === r.kind);
    if (!candidates.length) continue;
    let sections: Record<string, string>;
    if (r.kind === "NOTE") {
      try {
        sections = JSON.parse(r.content) as Record<string, string>;
      } catch {
        continue;
      }
    } else sections = { body: r.content };
    const subset = (c: (typeof candidates)[number]) =>
      Object.entries(sections).every(([k, v]) =>
        String(v ?? "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .every((l) => c.sections[k]?.has(l)),
      );
    if (candidates.some(subset)) out.add(r.id);
  }
  return out;
}

// ───────────── Template files (export / import) ─────────────

/**
 * A clinic's templates as one JSON file, so they can be backed up, moved to
 * another clinic, or prepared from the clinic's own paper/Word forms and loaded
 * at once. Multi-line texts may be written as arrays of lines (easier to read
 * and review); the clinic's own wording and norms are kept exactly as given.
 */
export const TEMPLATE_FILE_FORMAT = "itopmed.templates";
const lines = z.union([z.string(), z.array(z.string())]).optional().transform((v) => (Array.isArray(v) ? v.join("\n") : (v ?? "")));
const fileEntry = z.object({
  kind: z.enum(["NOTE", "DOCUMENT", "DIAGNOSTIC", "PRESCRIPTION"]),
  name: z.string(),
  specialty: z.string().optional(),
  study: z.string().optional(),
  fields: lines,
  body: lines,
  conclusion: lines,
  refs: lines,
  scheme: lines,
  dxPrimary: lines,
  dxSecondary: lines,
  dxComplication: lines,
  plan: lines,
  note: z.record(z.string(), lines).optional(),
});
const templateFile = z.object({ format: z.literal(TEMPLATE_FILE_FORMAT), version: z.literal(1), templates: z.array(z.unknown()).max(200) });
export type TemplateFileEntry = z.input<typeof fileEntry>;

export interface ImportResult {
  created: number;
  /** Existing templates of the same name and kind given the file's text (only when asked to replace). */
  updated: number;
  /** Names that already exist in the clinic (left untouched). */
  skipped: string[];
  /** Entries that are not valid templates (with the reason's message key). */
  invalid: { name: string; message: string }[];
}

/**
 * A template file read the way the Templates page checks templates: what each entry would be
 * stored as, and the entries that are not valid templates. Throws on a file that is not one.
 */
export function readTemplateFile(json: string): { ready: { kind: TemplateKind; name: string; specialty: string | null; content: string }[]; invalid: ImportResult["invalid"] } {
  if (json.length > 10_000_000) throw new DomainError("errors.fileTooLarge");
  let file: z.infer<typeof templateFile>;
  try {
    file = templateFile.parse(JSON.parse(json));
  } catch {
    throw new DomainError("errors.templateFileInvalid");
  }
  const result: Pick<ImportResult, "invalid"> = { invalid: [] };
  const ready: { kind: TemplateKind; name: string; specialty: string | null; content: string }[] = [];
  const seen = new Set<string>();
  for (const raw of file.templates) {
    const e = fileEntry.safeParse(raw);
    const name = e.success ? e.data.name.trim() : String((raw as { name?: unknown })?.name ?? "?").slice(0, 120);
    if (!e.success) {
      result.invalid.push({ name, message: "errors.invalidInput" });
      continue;
    }
    const t = templateSchema.safeParse({
      kind: e.data.kind,
      name: e.data.name,
      specialty: e.data.specialty ?? "",
      study: e.data.study,
      fieldsText: e.data.fields,
      body: e.data.body,
      conclusion: e.data.conclusion,
      refs: e.data.refs,
      schemeText: e.data.scheme,
      dxPrimary: e.data.dxPrimary,
      dxSecondary: e.data.dxSecondary,
      dxComplication: e.data.dxComplication,
      plan: e.data.plan,
      ...(e.data.note ? { note: e.data.note } : {}),
    });
    if (!t.success) {
      result.invalid.push({ name, message: t.error.issues[0]?.message ?? "errors.invalidInput" });
      continue;
    }
    if (seen.has(t.data.name)) continue;
    seen.add(t.data.name);
    ready.push({ kind: t.data.kind, name: t.data.name, specialty: t.data.specialty, content: t.data.content });
  }
  return { ready, invalid: result.invalid };
}

/**
 * Adds the file's templates. A name the clinic already has is left as it is, unless `replace`:
 * then a template of the same name and kind takes the file's text (a newer version of the same
 * pack). It keeps its id and its service; results already written keep their own copy of the blank.
 */
export async function importTemplates(ctx: ClinicContext, json: string, meta: RequestMeta, opts: { replace?: boolean } = {}): Promise<ImportResult> {
  requirePermission(ctx, "clinic.settings.manage");
  const { ready, invalid } = readTemplateFile(json);
  const result: ImportResult = { created: 0, updated: 0, skipped: [], invalid };
  return inClinic(ctx, async (tx) => {
    const rows = await tx.clinicTemplate.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, select: { id: true, name: true, kind: true, content: true } });
    const existing = new Map(rows.map((x) => [x.name, x]));
    const fresh = ready.filter((d) => !existing.has(d.name));
    if (fresh.length) await tx.clinicTemplate.createMany({ data: fresh.map((d) => ({ id: uuidv7(), tenantId: ctx.tenant.id, ...d, createdById: ctx.principal.user.id })) });
    result.created = fresh.length;
    for (const d of ready) {
      const old = existing.get(d.name);
      if (!old) continue;
      if (opts.replace && old.kind === d.kind && old.content !== d.content) {
        await tx.clinicTemplate.update({ where: { id: old.id }, data: { content: d.content } });
        result.updated++;
      } else result.skipped.push(d.name);
    }
    await auditClinic(tx, ctx, meta, { action: "template.imported", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { created: fresh.length, updated: result.updated, skipped: result.skipped.length, invalid: result.invalid.length } });
    return result;
  });
}

/** The clinic's active templates as a template file (no patient data: templates never hold any). */
export async function exportTemplates(ctx: ClinicContext, meta: RequestMeta): Promise<{ format: string; version: 1; templates: TemplateFileEntry[] }> {
  requirePermission(ctx, "clinic.settings.manage");
  return inClinic(ctx, async (tx) => {
    const rows = await tx.clinicTemplate.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, orderBy: [{ kind: "asc" }, { name: "asc" }] });
    await auditClinic(tx, ctx, meta, { action: "template.exported", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { count: rows.length } });
    const split = (text: string) => text.split(/\r?\n/);
    const templates = rows.map((r): TemplateFileEntry => {
      const base = { kind: r.kind, name: r.name, ...(r.specialty ? { specialty: r.specialty } : {}) };
      if (r.kind === "DIAGNOSTIC") {
        const c = parseTemplateContent(r.content);
        return c ? { ...base, study: c.study, fields: split(fieldLines(c.fields)), body: split(c.body), ...(c.conclusion ? { conclusion: split(c.conclusion) } : {}), ...(c.refs ? { refs: split(c.refs) } : {}) } : { ...base, body: split(r.content) };
      }
      if (r.kind === "PRESCRIPTION") {
        const c = parseSchemeContent(r.content);
        return { ...base, ...Object.fromEntries(SCHEME_TEXTS.flatMap((k) => (c[k] ? [[k, split(c[k])]] : []))), scheme: split(schemeLines(c)) };
      }
      if (r.kind === "NOTE") return { ...base, note: Object.fromEntries(Object.entries(parseNoteContent(r.content)).filter(([, v]) => v.trim()).map(([k, v]) => [k, split(v)])) };
      return { ...base, body: split(r.content) };
    });
    return { format: TEMPLATE_FILE_FORMAT, version: 1, templates };
  });
}

/** The blank is the visit's own paper (diagnosis, treatment), not a consent or a certificate. */
export function isVisitPaper(content: string): boolean {
  return visitPaperScore(content) >= 4;
}

/**
 * The papers of one visit, as the doctor works them: the clinic's own blanks first (the untouched
 * ready-made ones only when the clinic has none of its own), the visit paper (the blank carrying the
 * diagnosis and the treatment) leading; the built-in visit summary only when the clinic has no paper
 * of its own for it. The desk prints the same: the visit paper first, the rest under "More".
 */
export async function visitPapers<T extends { id: string; kind: TemplateKind; name: string; content: string; createdAt: Date }>(templates: T[], summaryTitle: string) {
  const starters = await untouchedStarterIds(templates);
  const ownFirst = <U extends { id: string }>(list: U[]) => {
    const own = list.filter((x) => !starters.has(x.id));
    return own.length ? own : list;
  };
  const allDocs = templates.filter((x) => x.kind === "DOCUMENT");
  const sorted = ownFirst(allDocs).sort((a, b) => visitPaperScore(b.content) - visitPaperScore(a.content) || +b.createdAt - +a.createdAt);
  const visitDoc = sorted.find((d) => visitPaperScore(d.content) >= 4) ?? null;
  // One paper per name: "Ma'lumotnoma" and "Маълумотнома" (a ready-made blank and the doctor's own copy in
  // the other script) are the same paper twice in the list; the one in the visit paper's script is kept.
  const cyrillic = visitDoc ? CYRILLIC.test(visitDoc.name) : allDocs.some((d) => !starters.has(d.id) && CYRILLIC.test(d.name));
  const docs: T[] = [];
  for (const d of [...sorted].sort((a, b) => Number(CYRILLIC.test(b.name) === cyrillic) - Number(CYRILLIC.test(a.name) === cyrillic))) {
    if (!docs.some((x) => samePaperName(x.name, d.name))) docs.push(d);
  }
  docs.sort((a, b) => sorted.indexOf(a) - sorted.indexOf(b));
  const showSummary = (allDocs.every((d) => starters.has(d.id)) || !visitDoc) && !allDocs.some((d) => samePaperName(d.name, summaryTitle));
  return { starters, ownFirst, docs, visitDoc, showSummary };
}

const CYRILLIC = /[Ѐ-ӿ]/;

/** The same paper name in either Uzbek script ("Qabul xulosasi" = "Қабул хулосаси"), case and apostrophes aside. */
export function samePaperName(a: string, b: string): boolean {
  const key = (s: string) => toUzLatin(s).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+|[ʻʼ]/gu, ""); // ʻ ʼ are letters to Unicode
  return key(a) === key(b);
}
