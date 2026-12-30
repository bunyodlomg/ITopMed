import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { gunzipSync } from "node:zlib";
import { docxLines, nameKey, parsePaperLines, type ImportField, type ParsedPaper } from "@/lib/docx-paper";
import { folderDate, paperDate, personInFileName, personOnPaper, samePerson, sexOnPaper, viewPaper, type Person } from "@/lib/paper-archive";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { lastNumber } from "../clinic/numbering";
import { registerPatient } from "../patients/patients";
import { uuidv7 } from "../security/crypto";
import { instantToLocalDate, localDateToDbDate, localToInstant, todayIn } from "../scheduling/time";
import { sequential } from "../db";
import { withRecordAccess } from "../emr/access";
import { DomainError } from "../tenancy/provisioning";

/**
 * Imports the doctor's earlier Word papers (.docx) into patients' histories. Each file is read on the
 * server (never stored as a file; only its text), matched to a patient by name (any script, usual
 * spelling variants) and birth year, or to the patient it was uploaded for, and kept as an
 * ImportedPaper dated by the paper. The same file twice is a no-op (sha256). With "create missing",
 * a paper for a person not yet in the clinic registers them (name, birth year, sex from the
 * patronymic). Audited by id; the audit never holds the text or the file name.
 */

export const IMPORT_MAX_BYTES = 15 * 1024 * 1024;

export type ImportOutcome =
  | { status: "added"; patientId: string; date: string; created: boolean }
  | { status: "duplicate"; patientId: string }
  | { status: "unreadable" | "noName" | "noPatient" | "noBirthYear" | "ambiguous" | "tooLarge" };

const NO_SECTIONS: Record<ImportField, string> = { complaints: "", history: "", examination: "", dxPrimary: "", dxSecondary: "", dxComplication: "", plan: "" };
/** What a paper gives the next visit sheet: a study's report (ultrasound, echo) gives nothing. */
const sheetSections = (paper: ParsedPaper) => (viewPaper(paper.text).visit || !/утт|узи|эхокардиограф/iu.test(paper.title + paper.text.slice(0, 600)) ? paper.sections : NO_SECTIONS);

const inputSchema = z.object({
  name: z.string().trim().min(1).max(300),
  lastModified: z.number().int().positive().optional(),
  patientId: z.uuid().optional(),
  createMissing: z.boolean().default(false),
});

const sexOf = (middle: string): "MALE" | "FEMALE" | "UNKNOWN" => {
  const m = nameKey(middle);
  return /(ovich|evich|ich|ogli|ugli)$/.test(m) ? "MALE" : /(ovna|evna|ichna|qizi|kizi)$/.test(m) ? "FEMALE" : "UNKNOWN";
};

export async function importWordPaper(ctx: ClinicContext, raw: unknown, bytes: Uint8Array, meta: RequestMeta): Promise<ImportOutcome> {
  requirePermission(ctx, "emr.write");
  const input = inputSchema.parse(raw);
  if (input.createMissing) requirePermission(ctx, "patients.create");
  if (bytes.length > IMPORT_MAX_BYTES) return { status: "tooLarge" };
  const lines = docxLines(bytes);
  if (!lines || !lines.some((l) => l.trim())) return { status: "unreadable" };
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const tz = ctx.tenant.timezone;
  const paper = parsePaperLines(lines, input.name.replace(/\.docx$/i, ""));

  const existing = await inClinic(ctx, (tx) => tx.importedPaper.findFirst({ where: { tenantId: ctx.tenant.id, sha256 }, select: { patientId: true } }));
  if (existing) return { status: "duplicate", patientId: existing.patientId };

  let patientId = input.patientId ?? null;
  let created = false;
  if (patientId) {
    const ok = await inClinic(ctx, (tx) => tx.patient.findFirst({ where: { id: patientId!, tenantId: ctx.tenant.id }, select: { id: true } }));
    if (!ok) throw new DomainError("errors.notFound");
  } else {
    if (!paper.name) return { status: "noName" };
    const last = nameKey(paper.name.lastName);
    const first = nameKey(paper.name.firstName);
    const people = await inClinic(ctx, (tx) => tx.patient.findMany({ where: { tenantId: ctx.tenant.id }, select: { id: true, lastName: true, firstName: true, birthDate: true } }));
    const byName = people.filter((p) => nameKey(p.lastName) === last && nameKey(p.firstName) === first);
    const matches = paper.birthYear ? byName.filter((p) => !p.birthDate || p.birthDate.getUTCFullYear() === paper.birthYear) : byName;
    if (matches.length > 1) return { status: "ambiguous" };
    if (matches.length === 1) patientId = matches[0]!.id;
    else if (!input.createMissing) return { status: "noPatient" };
    else if (!paper.birthYear) return { status: "noBirthYear" };
    else {
      const reg = await registerPatient(
        ctx,
        { lastName: paper.name.lastName, firstName: paper.name.firstName, middleName: paper.name.middleName, birthDate: String(paper.birthYear), sex: sexOf(paper.name.middleName) },
        { confirmNotDuplicate: true },
        meta,
      );
      if (!reg.ok) return { status: "noPatient" };
      patientId = reg.id;
      created = true;
    }
  }

  // The paper's own date; else the file's date; never in the future.
  const today = todayIn(tz);
  let date = paper.date ?? (input.lastModified ? instantToLocalDate(new Date(input.lastModified), tz) : today);
  if (date > today) date = today;
  const id = uuidv7();
  const pid = patientId!;
  await inClinic(ctx, async (tx) => {
    await tx.importedPaper.create({
      data: { id, tenantId: ctx.tenant.id, patientId: pid, paperDate: localToInstant(date, 12 * 60, tz), title: paper.title, sourceName: input.name, sha256, text: paper.text, ...sheetSections(paper), createdById: ctx.principal.user.id },
      select: { id: true },
    });
    await auditClinic(tx, ctx, meta, { action: "imported_paper.added", entityType: "ImportedPaper", entityId: id, metadata: { patientCreated: created } });
  });
  return { status: "added", patientId: pid, date, created };
}

// ───────────── A whole archive (a .zip or a folder of thousands of papers) ─────────────

export const BATCH_MAX = 60;
const BATCH_MAX_GZIP = 6 * 1024 * 1024;
const BATCH_MAX_JSON = 24 * 1024 * 1024;

const batchSchema = z.object({
  createMissing: z.boolean().default(false),
  papers: z
    .array(
      z.object({
        /** The file's place in the archive: "2025-йил/03.2025-й/14.03.2025-й/….docx". */
        path: z.string().trim().min(1).max(600),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        lines: z.array(z.string().max(20_000)).max(4000),
        lastModified: z.number().int().positive().optional(),
        /** The person's answer when the paper and its file name do not agree. */
        use: z.enum(["paper", "file"]).optional(),
      }),
    )
    .min(1)
    .max(BATCH_MAX),
});

type Named = { name: string; birthYear: number | null };
export type BatchOutcome =
  | { status: "added"; patientId: string; created: boolean }
  | { status: "duplicate"; patientId: string }
  | { status: "unreadable" | "noName" | "noPatient" | "noBirthYear" | "ambiguous" }
  | { status: "mismatch"; paper: Named; file: Named };

const named = (p: Person): Named => ({ name: [p.lastName, p.firstName, p.middleName].filter(Boolean).join(" "), birthYear: p.birthYear });
const personKey = (p: { lastName: string; firstName: string }, year: number) => `${nameKey(p.lastName)}|${nameKey(p.firstName)}|${year}`;

/** The body of a batch request: gzipped JSON (a poor line carries a tenth of the size); never unpacked past a limit. */
export function readBatch(body: Uint8Array): unknown {
  if (body.length > BATCH_MAX_GZIP) throw new DomainError("errors.invalidInput");
  try {
    return JSON.parse(gunzipSync(body, { maxOutputLength: BATCH_MAX_JSON }).toString("utf8"));
  } catch {
    throw new DomainError("errors.invalidInput");
  }
}

/**
 * One batch of a doctor's archive, already read to lines on the doctor's computer (the Word files
 * themselves, over a gigabyte with their logos, are not sent). The patient is taken from the paper and
 * from the file name: when the two name different people the paper is not guessed onto anybody, it comes
 * back as "mismatch" for a person to decide. The day is the folder's, else the paper's, else the file's.
 * One transaction: a batch goes in whole or not at all, and sending it again adds nothing twice.
 */
export async function importPaperBatch(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<BatchOutcome[]> {
  requirePermission(ctx, "emr.write");
  const parsed = batchSchema.safeParse(raw);
  if (!parsed.success) throw new DomainError("errors.invalidInput");
  const input = parsed.data;
  if (input.createMissing) requirePermission(ctx, "patients.create");
  const tenantId = ctx.tenant.id;
  const userId = ctx.principal.user.id;
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);

  return inClinic(ctx, async (tx) => {
    // One import at a time per clinic, and no other registration takes the same record number.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"mrn:" + tenantId}, 0))`;
    const known = new Map((await tx.importedPaper.findMany({ where: { tenantId, sha256: { in: input.papers.map((p) => p.sha256) } }, select: { sha256: true, patientId: true } })).map((p) => [p.sha256, p.patientId]));
    const people = new Map<string, Set<string>>();
    const know = (key: string, id: string) => people.set(key, (people.get(key) ?? new Set<string>()).add(id));
    for (const p of await tx.patient.findMany({ where: { tenantId, status: { not: "MERGED" } }, select: { id: true, lastName: true, firstName: true, birthDate: true } })) know(personKey(p, p.birthDate.getUTCFullYear()), p.id);

    const newPatients: { id: string; tenantId: string; mrn: string; lastName: string; firstName: string; middleName: string | null; birthDate: Date; birthYearOnly: boolean; sex: "MALE" | "FEMALE" | "UNKNOWN"; createdById: string }[] = [];
    const newPapers: ({ id: string; tenantId: string; patientId: string; paperDate: Date; title: string; sourceName: string; sha256: string; text: string; createdById: string } & Record<ImportField, string>)[] = [];
    let number: number | null = null;

    const one = async (item: (typeof input.papers)[number]): Promise<BatchOutcome> => {
      const there = known.get(item.sha256);
      if (there) return { status: "duplicate", patientId: there };
      if (!item.lines.some((l) => l.trim())) return { status: "unreadable" };
      const onPaper = personOnPaper(item.lines);
      const inName = personInFileName(item.path);
      if (onPaper && inName && !item.use && !samePerson(onPaper, inName)) return { status: "mismatch", paper: named(onPaper), file: named(inName) };
      const [first, second] = item.use === "file" ? [inName, null] : item.use === "paper" ? [onPaper, null] : [onPaper ?? inName, onPaper ? inName : null];
      if (!first) return { status: "noName" };
      const year = first.birthYear ?? (item.use ? (onPaper?.birthYear ?? inName?.birthYear) : second?.birthYear) ?? null;
      if (!year) return { status: "noBirthYear" };
      if (year < 1880 || year > Number(today.slice(0, 4))) return { status: "noBirthYear" };
      // The spelling on the paper, then the one in the file name (one person written two ways).
      const keys = [first, second].filter((p) => p !== null).map((p) => personKey(p, year));
      const found = keys.map((k) => people.get(k)).find((s) => s?.size);
      if (found && found.size > 1) return { status: "ambiguous" };
      let patientId = found ? [...found][0]! : null;
      let created = false;
      if (!patientId) {
        if (!input.createMissing) return { status: "noPatient" };
        number ??= await lastNumber(tx, "Patient", tenantId, "P-");
        number += 1;
        patientId = uuidv7();
        created = true;
        newPatients.push({
          id: patientId,
          tenantId,
          mrn: `P-${String(number).padStart(6, "0")}`,
          lastName: first.lastName.slice(0, 80),
          firstName: first.firstName.slice(0, 80),
          middleName: first.middleName.slice(0, 80) || null,
          birthDate: localDateToDbDate(`${year}-01-01`),
          birthYearOnly: true,
          sex: sexOnPaper(item.lines, item.path, first),
          createdById: userId,
        });
        for (const k of keys) know(k, patientId);
      }
      const fileName = item.path.split("/").at(-1)!;
      const paper = parsePaperLines(item.lines, fileName.replace(/\.docx$/i, ""));
      let date = folderDate(item.path) ?? paperDate(item.lines) ?? (item.lastModified ? instantToLocalDate(new Date(item.lastModified), tz) : today);
      if (date > today) date = today;
      const title = viewPaper(paper.text, [ctx.tenant.name]).title || paper.title;
      newPapers.push({ id: uuidv7(), tenantId, patientId, paperDate: localToInstant(date, 12 * 60, tz), title: title.slice(0, 200), sourceName: item.path.slice(-300), sha256: item.sha256, text: paper.text, ...sheetSections(paper), createdById: userId });
      known.set(item.sha256, patientId);
      return { status: "added", patientId, created };
    };

    const outcomes: BatchOutcome[] = [];
    for (const item of input.papers) outcomes.push(await one(item));
    if (newPatients.length) await tx.patient.createMany({ data: newPatients });
    if (newPapers.length) await tx.importedPaper.createMany({ data: newPapers });
    for (const p of newPatients) await auditClinic(tx, ctx, meta, { action: "patient.created", entityType: "Patient", entityId: p.id, metadata: { imported: true } });
    for (const p of newPapers) await auditClinic(tx, ctx, meta, { action: "imported_paper.added", entityType: "ImportedPaper", entityId: p.id, metadata: { batch: true } });
    return outcomes;
  });
}

/** Everything on the patient's "Papers" tab, under the medical-record rules (never break-the-glass; audited as a record view). */
export async function patientPapers(ctx: ClinicContext, patientId: string, meta: RequestMeta) {
  return withRecordAccess(ctx, patientId, meta, {}, async (tx) => {
    const tenantId = ctx.tenant.id;
    const [patient, papers, visits, studies] = await sequential([
      tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true } }),
      tx.importedPaper.findMany({ where: { tenantId, patientId }, select: { id: true, paperDate: true, title: true, sourceName: true, text: true }, orderBy: [{ paperDate: "desc" }, { id: "desc" }], take: 500 }),
      tx.encounter.findMany({ where: { tenantId, patientId, status: "CLOSED" }, select: { id: true, startedAt: true }, orderBy: { startedAt: "desc" }, take: 200 }),
      tx.diagnosticResult.findMany({ where: { tenantId, patientId, enteredInErrorAt: null }, select: { id: true, title: true, performedAt: true }, orderBy: { performedAt: "desc" }, take: 200 }),
    ]);
    return { patient, papers, visits, studies };
  });
}

/** How many earlier papers the patient has (the number on the "Papers" tab). */
export async function countImportedPapers(ctx: ClinicContext, patientId: string): Promise<number> {
  if (!ctx.permissions.has("emr.read")) return 0;
  return inClinic(ctx, (tx) => tx.importedPaper.count({ where: { tenantId: ctx.tenant.id, patientId } }));
}

/** The patient's imported papers, newest first (record history; grouped by year / month / day on screen). */
export async function listImportedPapers(ctx: ClinicContext, patientId: string) {
  if (!ctx.permissions.has("emr.read")) return [];
  return inClinic(ctx, (tx) =>
    tx.importedPaper.findMany({
      where: { tenantId: ctx.tenant.id, patientId },
      select: { id: true, paperDate: true, title: true, sourceName: true, text: true },
      orderBy: { paperDate: "desc" },
      take: 500,
    }),
  );
}

/** The newest imported paper before a visit, as visit sheet values ("from the last paper" carries it over). */
export async function latestImportedSheet(ctx: ClinicContext, patientId: string, before: Date) {
  if (!ctx.permissions.has("emr.write")) return null;
  return inClinic(ctx, (tx) =>
    tx.importedPaper.findFirst({
      where: { tenantId: ctx.tenant.id, patientId, paperDate: { lt: before } },
      orderBy: { paperDate: "desc" },
      select: { paperDate: true, complaints: true, history: true, examination: true, dxPrimary: true, dxSecondary: true, dxComplication: true, plan: true } satisfies Record<ImportField | "paperDate", true>,
    }),
  );
}

/** The doctor removes a wrongly matched or unwanted imported paper. */
export async function deleteImportedPaper(ctx: ClinicContext, id: string, meta: RequestMeta) {
  requirePermission(ctx, "emr.write");
  if (!z.uuid().safeParse(id).success) throw new DomainError("errors.notFound");
  await inClinic(ctx, async (tx) => {
    const n = await tx.importedPaper.deleteMany({ where: { id, tenantId: ctx.tenant.id } });
    if (!n.count) throw new DomainError("errors.notFound");
    await auditClinic(tx, ctx, meta, { action: "imported_paper.deleted", entityType: "ImportedPaper", entityId: id });
  });
}
