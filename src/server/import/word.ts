import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { docxLines, nameKey, parsePaperLines, type ImportField } from "@/lib/docx-paper";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { registerPatient } from "../patients/patients";
import { uuidv7 } from "../security/crypto";
import { instantToLocalDate, localToInstant, todayIn } from "../scheduling/time";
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
      data: { id, tenantId: ctx.tenant.id, patientId: pid, paperDate: localToInstant(date, 12 * 60, tz), title: paper.title, sourceName: input.name, sha256, text: paper.text, ...paper.sections, createdById: ctx.principal.user.id },
      select: { id: true },
    });
    await auditClinic(tx, ctx, meta, { action: "imported_paper.added", entityType: "ImportedPaper", entityId: id, metadata: { patientCreated: created } });
  });
  return { status: "added", patientId: pid, date, created };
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
