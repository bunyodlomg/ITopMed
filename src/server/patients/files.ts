import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DIAGNOSTIC_FILE_MAX_BYTES, sniffFileType } from "@/lib/diagnostics";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import type { Tx } from "../db";
import { DomainError } from "../errors";
import { withRecordAccess } from "../emr/access";
import { uuidv7 } from "../security/crypto";

/**
 * Photos and PDFs in the patient's card: results from another laboratory,
 * ultrasound pictures, old discharge papers. Staff add them, or the patient
 * sends them to the clinic's Telegram bot. They are clinical: reading follows
 * the record's access rules and is audited. The front desk may add a file (the
 * patient hands the paper over there) and sees only what it added itself.
 * Nothing is deleted: a wrong file is taken off the list.
 */
export const PATIENT_FILE_KINDS = ["LAB", "IMAGE", "OTHER"] as const;
export type PatientFileKind = (typeof PATIENT_FILE_KINDS)[number];
const MAX_PER_PATIENT = 500;

const uuid = z.uuid();

export interface PatientFileRow {
  id: string;
  kind: PatientFileKind;
  title: string;
  mimeType: string;
  source: "STAFF" | "TELEGRAM";
  createdAt: Date;
  /** Added by the signed-in person (they may take it off again). */
  mine: boolean;
}

export const canAddPatientFile = (ctx: ClinicContext) => ctx.permissions.has("emr.write") || ctx.permissions.has("patients.update");

/** Stores one file (from staff or the bot): checks the size and the real type from the bytes. */
export async function storePatientFile(
  tx: Tx,
  a: { tenantId: string; patientId: string; kind: PatientFileKind; title: string; name: string; bytes: Uint8Array; source: "STAFF" | "TELEGRAM"; uploadedById: string | null },
): Promise<{ id: string; mime: string; duplicate: boolean }> {
  if (a.bytes.length === 0 || a.bytes.length > DIAGNOSTIC_FILE_MAX_BYTES) throw new DomainError("errors.fileTooLarge");
  const mime = sniffFileType(a.bytes);
  if (!mime) throw new DomainError("errors.fileType");
  const sha256 = createHash("sha256").update(a.bytes).digest("hex");
  // The same photo sent twice is one file.
  const same = await tx.patientFile.findFirst({ where: { patientId: a.patientId, sha256, removedAt: null }, select: { id: true } });
  if (same) return { id: same.id, mime, duplicate: true };
  if ((await tx.patientFile.count({ where: { patientId: a.patientId } })) >= MAX_PER_PATIENT) throw new DomainError("errors.tooManyFiles");
  const id = uuidv7();
  await tx.patientFile.create({
    data: {
      id,
      tenantId: a.tenantId,
      patientId: a.patientId,
      kind: a.kind,
      title: a.title.trim().replace(/\s+/g, " ").slice(0, 200),
      fileName: a.name.replace(/[\\/]|\p{Cc}/gu, "_").trim().slice(-200) || "file",
      mimeType: mime,
      sizeBytes: a.bytes.length,
      sha256,
      content: Buffer.from(a.bytes),
      source: a.source,
      uploadedById: a.uploadedById,
    },
    select: { id: true },
  });
  return { id, mime, duplicate: false };
}

export async function addPatientFile(ctx: ClinicContext, patientId: string, f: { kind: string; title: string; name: string; bytes: Uint8Array }, meta: RequestMeta): Promise<string> {
  if (!canAddPatientFile(ctx)) throw new DomainError("errors.forbidden");
  if (!uuid.safeParse(patientId).success) throw new DomainError("errors.notFound");
  const kind = z.enum(PATIENT_FILE_KINDS).safeParse(f.kind);
  if (!kind.success) throw new DomainError("errors.invalidInput");
  const save = async (tx: Tx) => {
    const p = await tx.patient.findUnique({ where: { id: patientId }, select: { status: true } });
    if (!p || p.status !== "ACTIVE") throw new DomainError("errors.notFound");
    const r = await storePatientFile(tx, { tenantId: ctx.tenant.id, patientId, kind: kind.data, title: f.title, name: f.name, bytes: f.bytes, source: "STAFF", uploadedById: ctx.principal.user.id });
    if (!r.duplicate) await auditClinic(tx, ctx, meta, { action: "patient.file_added", entityType: "Patient", entityId: patientId, metadata: { fileId: r.id, kind: kind.data, mime: r.mime, sizeBytes: f.bytes.length } });
    return r.id;
  };
  // The desk has no access to the record: it only hands the paper in.
  return ctx.permissions.has("patients.update") ? inClinic(ctx, save) : withRecordAccess(ctx, patientId, meta, { auditView: false }, save);
}

const ROW = { id: true, kind: true, title: true, mimeType: true, source: true, createdAt: true, uploadedById: true } as const;

/** The patient's files, newest first. With emr.read call it only after the record's access was checked; others get their own. */
export async function listPatientFiles(ctx: ClinicContext, patientId: string, take = 60): Promise<PatientFileRow[]> {
  if (!uuid.safeParse(patientId).success) return [];
  const me = ctx.principal.user.id;
  const clinical = ctx.permissions.has("emr.read");
  if (!clinical && !canAddPatientFile(ctx)) return [];
  const rows = await inClinic(ctx, (tx) => tx.patientFile.findMany({ where: { patientId, removedAt: null, ...(clinical ? {} : { uploadedById: me }) }, orderBy: { createdAt: "desc" }, take, select: ROW }));
  return rows.map(({ uploadedById, ...r }) => ({ ...r, kind: r.kind as PatientFileKind, source: r.source as PatientFileRow["source"], mine: uploadedById === me }));
}

async function head(ctx: ClinicContext, id: string) {
  if (!uuid.safeParse(id).success) throw new DomainError("errors.notFound");
  const f = await inClinic(ctx, (tx) => tx.patientFile.findUnique({ where: { id }, select: { id: true, patientId: true, uploadedById: true, removedAt: true } }));
  if (!f || f.removedAt) throw new DomainError("errors.notFound");
  return { ...f, mine: f.uploadedById === ctx.principal.user.id };
}

export async function getPatientFile(ctx: ClinicContext, id: string, meta: RequestMeta) {
  const f = await head(ctx, id);
  const load = async (tx: Tx) => {
    const r = await tx.patientFile.findUniqueOrThrow({ where: { id }, select: { mimeType: true, content: true } });
    await auditClinic(tx, ctx, meta, { action: "patient.file_viewed", entityType: "Patient", entityId: f.patientId, metadata: { fileId: id } });
    return r;
  };
  if (ctx.permissions.has("emr.read")) return withRecordAccess(ctx, f.patientId, meta, { auditView: false }, load);
  if (!f.mine || !canAddPatientFile(ctx)) throw new DomainError("errors.notFound");
  return inClinic(ctx, load);
}

/** A wrong file (another patient's paper) is taken off the card: by whoever added it, or by the treating doctor. */
export async function removePatientFile(ctx: ClinicContext, id: string, meta: RequestMeta) {
  const f = await head(ctx, id);
  const off = async (tx: Tx) => {
    const r = await tx.patientFile.updateMany({ where: { id, removedAt: null }, data: { removedAt: new Date(), removedById: ctx.principal.user.id } });
    if (r.count) await auditClinic(tx, ctx, meta, { action: "patient.file_removed", entityType: "Patient", entityId: f.patientId, metadata: { fileId: id } });
  };
  if (f.mine && canAddPatientFile(ctx)) await inClinic(ctx, off);
  else if (ctx.permissions.has("emr.write")) await withRecordAccess(ctx, f.patientId, meta, { auditView: false }, off);
  else throw new DomainError("errors.forbidden");
}
