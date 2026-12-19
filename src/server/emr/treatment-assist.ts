import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { instantToLocalDate } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { buildKnowledge, favoriteMeds, type DxKnowledge, type RxLine } from "@/lib/treatment-assist";

/** Days from the visit to the planned next one, counted from the clinic's own calendar day (after midnight UTC is still on the day before). */
export function daysToNextVisit(startedAt: Date, nextVisitDate: Date, timeZone: string): number {
  return Math.round((+nextVisitDate - +new Date(`${instantToLocalDate(startedAt, timeZone)}T00:00:00Z`)) / 86_400_000);
}

/**
 * What the visit sheet's "Auto-fill" learns from: the signed-in doctor's OWN
 * signed visits of the last year (their diagnoses, their recommendations and
 * the medicines they prescribed in them). No other doctor's text is used, and
 * the result only contains the doctor's own wording and medicine lines (plan
 * lines only when the doctor wrote the same line at least twice, so one
 * patient's particulars never resurface). Called after the page has checked
 * (and audited) access to the current patient.
 */
export async function doctorTreatmentKnowledge(ctx: ClinicContext): Promise<{ kb: DxKnowledge[]; favorites: (RxLine & { uses: number })[] }> {
  if (!ctx.permissions.has("emr.write")) return { kb: [], favorites: [] };
  const me = ctx.principal.user.id;
  const since = new Date(Date.now() - 365 * 86_400_000);
  const notes = await inClinic(ctx, (tx) =>
    tx.clinicalNote.findMany({
      where: { authorId: me, status: "SIGNED", signedAt: { gte: since } },
      orderBy: { signedAt: "desc" },
      take: 600,
      select: { encounterId: true, plan: true, signedAt: true },
    }),
  );
  if (!notes.length) return { kb: [], favorites: [] };
  const ids = [...new Set(notes.map((n) => n.encounterId))];
  const [dx, rx, enc] = await inClinic(ctx, (tx) =>
    sequential([
      tx.diagnosis.findMany({ where: { encounterId: { in: ids }, recordedById: me, kind: "PRIMARY", status: { not: "ENTERED_IN_ERROR" } }, select: { encounterId: true, description: true } }),
      tx.prescription.findMany({
        where: { encounterId: { in: ids }, prescribedById: me, status: "ACTIVE" },
        orderBy: { createdAt: "asc" },
        select: { encounterId: true, drug: true, inn: true, dose: true, frequency: true, route: true, durationDays: true, times: true, instructions: true, medicineId: true },
      }),
      tx.encounter.findMany({ where: { id: { in: ids } }, select: { id: true, startedAt: true, nextVisitDate: true } }),
    ]),
  );
  const dxBy = group(dx, (d) => d.encounterId ?? "");
  const rxBy = group(rx, (r) => r.encounterId);
  const encBy = new Map(enc.map((e) => [e.id, e]));
  const visits = notes.map((n) => {
    const e = encBy.get(n.encounterId);
    const nextDays = e?.nextVisitDate ? daysToNextVisit(e.startedAt, e.nextVisitDate, ctx.tenant.timezone) : null;
    return {
      dx: (dxBy.get(n.encounterId) ?? []).map((d) => d.description),
      plan: n.plan ?? "",
      nextDays,
      meds: (rxBy.get(n.encounterId) ?? []).map(toLine),
    };
  });
  // What the doctor took off these lists stays off (one click on the card, see hideSuggestion).
  const hidden = await inClinic(ctx, (tx) => tx.hiddenSuggestion.findMany({ where: { tenantId: ctx.tenant.id, userId: me }, select: { kind: true, key: true } }));
  const off = (kind: SuggestionKind, text: string) => hidden.some((h) => h.kind === kind && h.key === suggestionKey(text));
  return { kb: buildKnowledge(visits).filter((k) => !off("treatment", k.dx)), favorites: favoriteMeds(visits).filter((f) => !off("medicine", f.drug)) };
}

export type SuggestionKind = "treatment" | "medicine";
/** The same diagnosis or medicine however it was capitalised or spaced. */
export const suggestionKey = (text: string) => text.trim().replace(/\s+/g, " ").toLocaleLowerCase().slice(0, 300);

/**
 * The doctor takes one of their own learned treatments ("My treatments") or medicines ("Your most
 * prescribed") off the list for good. Only their own list changes; the visits it was learned from stay.
 * The audit says which list, never the wording (it is clinical text).
 */
export async function hideSuggestion(ctx: ClinicContext, kind: string, text: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write") && !ctx.permissions.has("prescriptions.write")) throw new DomainError("errors.forbidden");
  if (kind !== "treatment" && kind !== "medicine") throw new DomainError("errors.invalidInput");
  const key = suggestionKey(text);
  if (!key) throw new DomainError("errors.invalidInput");
  await inClinic(ctx, async (tx) => {
    const where = { tenantId_userId_kind_key: { tenantId: ctx.tenant.id, userId: ctx.principal.user.id, kind, key } };
    if (await tx.hiddenSuggestion.findUnique({ where, select: { id: true } })) return;
    await tx.hiddenSuggestion.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, userId: ctx.principal.user.id, kind, key }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "assist.suggestion_hidden", entityType: "User", entityId: ctx.principal.user.id, metadata: { kind } });
  });
}

/** The patient's treatment from their last earlier visit (any doctor of the clinic), for "Continue the previous treatment". */
export async function previousTreatment(ctx: ClinicContext, encounter: { id: string; patientId: string; startedAt: Date }): Promise<{ encounterId: string; at: Date; lines: RxLine[] } | null> {
  if (!ctx.permissions.has("prescriptions.write")) return null;
  return inClinic(ctx, async (tx) => {
    const last = await tx.encounter.findFirst({
      where: { patientId: encounter.patientId, id: { not: encounter.id }, startedAt: { lt: encounter.startedAt }, prescriptions: { some: { status: "ACTIVE" } } },
      orderBy: { startedAt: "desc" },
      select: { id: true, startedAt: true },
    });
    if (!last) return null;
    const rx = await tx.prescription.findMany({
      where: { encounterId: last.id, status: "ACTIVE" },
      orderBy: { createdAt: "asc" },
      select: { drug: true, inn: true, dose: true, frequency: true, route: true, durationDays: true, times: true, instructions: true, medicineId: true },
    });
    return { encounterId: last.id, at: last.startedAt, lines: rx.map(toLine) };
  });
}

function toLine(r: { drug: string; inn: string | null; dose: string; frequency: string; route: string | null; durationDays: number | null; times: string | null; instructions: string | null; medicineId: string | null }): RxLine {
  return {
    drug: r.drug,
    inn: r.inn ?? "",
    dose: r.dose,
    frequency: r.frequency,
    route: r.route ?? "",
    durationDays: r.durationDays ? String(r.durationDays) : "",
    times: r.times ?? "",
    instructions: r.instructions ?? "",
    medicineId: r.medicineId ?? "",
  };
}

function group<T>(list: T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const arr = m.get(k);
    if (arr) arr.push(x);
    else m.set(k, [x]);
  }
  return m;
}
