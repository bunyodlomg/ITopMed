import "server-only";
import { countLines, learnable, type LearnedLine } from "@/lib/line-suggest";
import { planLineText } from "@/lib/plan-number";
import { favoriteMeds, type RxLine } from "@/lib/treatment-assist";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { uuidv7 } from "../security/crypto";
import { suggestionKey } from "./treatment-assist";

/**
 * The wording the visit sheet offers while the doctor types (diagnoses by
 * their place on the paper, recommendations, medicines) and the doctor's own
 * ready lines (physiotherapy). The base builds itself: what the doctor wrote
 * once is offered the next time. Only the signed-in doctor's own text is used;
 * a colleague's diagnosis wording appears only when the clinic used it at least
 * twice, so one patient's free text never reaches another doctor. Sent with the
 * page (no search requests: typed clinical text never gets into an address).
 */
export interface DoctorLines {
  dxPrimary: LearnedLine[];
  dxSecondary: LearnedLine[];
  dxComplication: LearnedLine[];
  plan: LearnedLine[];
  /** The doctor's own earlier complaints, history and examination wording: whole lines and their sentences. */
  complaints: LearnedLine[];
  history: LearnedLine[];
  examination: LearnedLine[];
  physio: { id: string; text: string }[];
  /** Every medicine the doctor prescribed, with the dose, times and note they last wrote. */
  meds: RxLine[];
}

export const EMPTY_LINES: DoctorLines = { dxPrimary: [], dxSecondary: [], dxComplication: [], plan: [], complaints: [], history: [], examination: [], physio: [], meds: [] };

/** A written section as lines to offer: each line, and each sentence of a longer line ("Бош оғриғи. Ҳансираш."). */
export function sectionLines(text: string): string[] {
  return text.split(/\r?\n/).flatMap((line) => {
    const l = planLineText(line).trim();
    if (!l) return [];
    const parts = l.split(/(?<=[.;!?])\s+(?=\p{Lu})/u).map((x) => x.trim()).filter(Boolean);
    return parts.length > 1 ? [l, ...parts] : [l];
  });
}

const KIND = { PRIMARY: "dxPrimary", SECONDARY: "dxSecondary", COMPLICATION: "dxComplication" } as const;

export async function doctorLines(ctx: ClinicContext): Promise<DoctorLines> {
  if (!ctx.permissions.has("emr.write")) return EMPTY_LINES;
  const me = ctx.principal.user.id;
  const since = new Date(Date.now() - 3 * 365 * 86_400_000);
  const seen = { status: { not: "ENTERED_IN_ERROR" as const }, recordedAt: { gte: since } };
  const [all, mine, notes, rx, own] = await inClinic(ctx, (tx) =>
    sequential([
      tx.diagnosis.groupBy({ by: ["kind", "description"], where: seen, _count: { _all: true }, orderBy: { _count: { description: "desc" } }, take: 3000 }),
      tx.diagnosis.groupBy({ by: ["kind", "description"], where: { ...seen, recordedById: me }, _count: { _all: true }, orderBy: { _count: { description: "desc" } }, take: 3000 }),
      tx.clinicalNote.findMany({ where: { authorId: me, status: "SIGNED", signedAt: { gte: since } }, orderBy: { signedAt: "desc" }, take: 800, select: { plan: true, complaints: true, history: true, examination: true } }),
      tx.prescription.findMany({
        where: { prescribedById: me, status: "ACTIVE", createdAt: { gte: since } },
        orderBy: { createdAt: "desc" },
        take: 2000,
        select: { drug: true, inn: true, dose: true, frequency: true, route: true, durationDays: true, times: true, instructions: true, medicineId: true },
      }),
      tx.doctorPhrase.findMany({ where: { tenantId: ctx.tenant.id, userId: me }, orderBy: { text: "asc" }, take: 1000, select: { id: true, kind: true, text: true } }),
    ]),
  );
  const isMine = new Set(mine.map((r) => `${r.kind}|${r.description}`));
  const out: DoctorLines = { ...EMPTY_LINES, dxPrimary: [], dxSecondary: [], dxComplication: [] };
  for (const r of all) {
    const field = KIND[r.kind as keyof typeof KIND];
    if (!field || !learnable(r.description)) continue;
    if (r._count._all >= 2 || isMine.has(`${r.kind}|${r.description}`)) out[field].push({ text: r.description, uses: r._count._all });
  }
  for (const f of Object.values(KIND)) out[f] = out[f].slice(0, 500);
  out.physio = own.filter((x) => x.kind === "physio").map(({ id, text }) => ({ id, text }));
  const kept = own.filter((x) => x.kind === "plan").map((x) => x.text);
  out.plan = countLines([...kept, ...out.physio.map((x) => x.text), ...notes.flatMap((n) => (n.plan ?? "").split(/\r?\n/).map(planLineText))], { max: 400 });
  // What the doctor writes in a section is offered again in that section the next time (2 letters typed).
  for (const k of ["complaints", "history", "examination"] as const) out[k] = countLines(notes.flatMap((n) => sectionLines(n[k] ?? "")), { max: 400 });
  out.meds = favoriteMeds(
    [{ meds: rx.map((r) => ({ drug: r.drug, inn: r.inn ?? "", dose: r.dose, frequency: r.frequency, route: r.route ?? "", durationDays: r.durationDays ? String(r.durationDays) : "", times: r.times ?? "", instructions: r.instructions ?? "", medicineId: r.medicineId ?? "" })) }],
    300,
    1,
  );
  return out;
}

export type PhraseKind = "physio" | "plan";

/** The doctor keeps a ready line of their own (physiotherapy "Магнитотерапия, бўйин соҳасига, 10 сеанс"). */
export async function addPhrase(ctx: ClinicContext, kind: string, raw: string, meta: RequestMeta): Promise<string> {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  const text = raw.trim().replace(/\s+/g, " ");
  if ((kind !== "physio" && kind !== "plan") || text.length < 2 || text.length > 300) throw new DomainError("errors.invalidInput");
  const key = suggestionKey(text);
  return inClinic(ctx, async (tx) => {
    const where = { tenantId_userId_kind_key: { tenantId: ctx.tenant.id, userId: ctx.principal.user.id, kind, key } };
    const old = await tx.doctorPhrase.findUnique({ where, select: { id: true } });
    if (old) return old.id;
    if ((await tx.doctorPhrase.count({ where: { tenantId: ctx.tenant.id, userId: ctx.principal.user.id } })) >= 1000) throw new DomainError("errors.invalidInput");
    const id = uuidv7();
    await tx.doctorPhrase.create({ data: { id, tenantId: ctx.tenant.id, userId: ctx.principal.user.id, kind, text, key }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "assist.phrase_added", entityType: "User", entityId: ctx.principal.user.id, metadata: { kind } });
    return id;
  });
}

/** Takes one of the doctor's own ready lines off their list (what was printed stays as it was). */
export async function removePhrase(ctx: ClinicContext, id: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new DomainError("errors.notFound");
  await inClinic(ctx, async (tx) => {
    const r = await tx.doctorPhrase.deleteMany({ where: { id, tenantId: ctx.tenant.id, userId: ctx.principal.user.id } });
    if (r.count) await auditClinic(tx, ctx, meta, { action: "assist.phrase_removed", entityType: "User", entityId: ctx.principal.user.id });
  });
}

export interface StudyLines {
  /** The doctor's own earlier answers per blank ("гепатоз белгилари"), offered beside the blank's choices. */
  options: Record<string, string[]>;
  /** Lines of their earlier conclusions and recommendations for the same kind of study. */
  conclusions: LearnedLine[];
}

/** What this doctor wrote before on the same clinic blank: choices for its text blanks, lines for the conclusion. */
export async function studyLines(ctx: ClinicContext, template: { name: string; study: string; fields: { key: string; min?: number; normal?: string; options?: string[] }[] }): Promise<StudyLines> {
  const rows = await inClinic(ctx, (tx) =>
    tx.diagnosticResult.findMany({
      where: { performedById: ctx.principal.user.id, kind: template.study as never, enteredInErrorAt: null, performedAt: { gte: new Date(Date.now() - 3 * 365 * 86_400_000) } },
      orderBy: { performedAt: "desc" },
      take: 500,
      select: { data: true, conclusion: true, templateSnapshot: true },
    }),
  );
  const same = rows.filter((r) => (r.templateSnapshot as { name?: string } | null)?.name === template.name);
  const options: Record<string, string[]> = {};
  for (const f of template.fields) {
    if (f.min !== undefined) continue;
    const known = new Set([...(f.options ?? []), f.normal ?? ""].map((x) => suggestionKey(x)));
    const own = countLines(
      same.map((r) => String((r.data as Record<string, unknown>)[f.key] ?? "")).filter((v) => /\p{L}{3}/u.test(v) && !known.has(suggestionKey(v))),
      { max: 8 },
    ).map((x) => x.text);
    if (own.length) options[f.key] = own;
  }
  return { options, conclusions: countLines(rows.flatMap((r) => r.conclusion.split(/\r?\n/)), { max: 300 }) };
}
