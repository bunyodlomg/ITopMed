import "server-only";
import { templatesForService, type MatchTemplate } from "@/lib/service-template";
import type { ClinicContext } from "../auth/clinic-auth";
import type { Tx } from "../db";
import { DomainError } from "../errors";
import { addDays, instantToLocalDate, localToInstant } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { studyKindOf } from "./visit-tasks";

/**
 * Money and papers go together:
 *  - a service whose paper was handed over (printed or sent) is not taken off the bill and its
 *    money is not returned (printedLines);
 *  - a service taken off the bill gives no paper until it is billed and paid again, the same day
 *    or later (withheldPapers).
 * A paper belongs to a service by the same match the doctor's queue uses: a study by its form or
 * kind, a lab result by its test, the visit's own papers by the consultation.
 * Ids, names of services and times only; nothing clinical leaves this file.
 */

export type PaperMark = { kind: "visit" | "study" | "lab"; refId: string; serviceId?: string; resultAt: Date };
type Service = { id: string; name: string; kind: string };
type Study = { title: string; kind: string };
export type Withheld = "refunded" | "unpaid" | null;

/** Printing a paper and taking its service off the bill never run at the same time for one patient. */
export async function lockPatientPapers(tx: Tx, patientId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`patient-papers:${patientId}`}, 0))`;
}

/** Whether a saved study is the work of this service. */
export function isStudyOf(s: Service, r: Study, templates: MatchTemplate[], sex: string): boolean {
  if (s.kind === "CONSULTATION" || s.kind === "LAB_TEST") return false;
  const kind = studyKindOf(s.name);
  return r.title === s.name || (kind !== null && kind === r.kind) || templatesForService(s, templates, sex).some((f) => f.name === r.title);
}

export function studyTemplates(tx: Tx, tenantId: string) {
  return tx.clinicTemplate.findMany({ where: { tenantId, kind: "DIAGNOSTIC", archivedAt: null }, select: { id: true, name: true, serviceId: true }, orderBy: { name: "asc" } });
}

export async function markHandedOver(tx: Tx, ctx: ClinicContext, patientId: string, papers: PaperMark[]) {
  if (!papers.length) return;
  await tx.paperHandover.createMany({
    data: papers.map((p) => ({ id: uuidv7(), tenantId: ctx.tenant.id, patientId, kind: p.kind, refId: p.refId, serviceId: p.serviceId ?? null, resultAt: p.resultAt, printedById: ctx.principal.user.id })),
    skipDuplicates: true,
  });
}

export interface WithheldCheck {
  visit(appointmentId: string | null): Withheld;
  study(r: Study): Withheld;
  test(serviceId: string): Withheld;
}

/** For the papers made at `at`: which of them the patient has not paid for (any more). */
export async function withheldPapers(tx: Tx, ctx: ClinicContext, patientId: string, at: Date): Promise<WithheldCheck> {
  const tz = ctx.tenant.timezone;
  const day = instantToLocalDate(at, tz);
  const from = localToInstant(day, 0, tz);
  const to = localToInstant(addDays(day, 1), 0, tz);
  const off = await tx.invoiceLineCancellation.findMany({
    where: { serviceId: { not: null }, invoice: { patientId, createdAt: { lt: to } }, OR: [{ invoice: { createdAt: { gte: from } } }, { cancelledAt: { gte: at } }] },
    select: { serviceId: true, appointmentId: true, cancelledAt: true },
  });
  const billed = await tx.invoiceLine.findMany({
    where: { serviceId: { not: null }, invoice: { patientId, createdAt: { gte: from }, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] } } },
    select: { serviceId: true, createdAt: true, invoice: { select: { createdAt: true, status: true, debtApprovedAt: true, appointmentId: true, refunds: { where: { reason: { not: "MOVED_TO_BILL" } }, select: { id: true }, take: 1 } } } },
  });
  const free = () => null;
  if (!off.length && !billed.some((l) => l.invoice.refunds.length && l.invoice.status !== "PAID")) return { visit: free, study: free, test: free };

  const ids = [...new Set([...off, ...billed].map((x) => x.serviceId!))];
  const services = new Map((await tx.service.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, kind: true } })).map((s) => [s.id, s]));
  const templates = await studyTemplates(tx, ctx.tenant.id);
  const sex = (await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { sex: true } })).sex;

  const check = (mine: (s: Service) => boolean, sameVisit: (appointmentId: string | null) => boolean = () => true): Withheld => {
    const is = (id: string | null) => Boolean(id && services.get(id) && mine(services.get(id)!));
    const gone = off.filter((c) => is(c.serviceId) && sameVisit(c.appointmentId));
    const since = gone.reduce<Date | null>((d, c) => (!d || c.cancelledAt < d ? c.cancelledAt : d), null);
    // On the bill of that day, or billed again after it was taken off.
    const live = billed.filter((l) => is(l.serviceId) && sameVisit(l.invoice.appointmentId) && (l.invoice.createdAt < to || (since !== null && l.createdAt >= since)));
    if (!live.length) return gone.length ? "refunded" : null;
    const settled = (l: (typeof live)[number]) => l.invoice.status === "PAID" || l.invoice.debtApprovedAt !== null;
    if (live.some(settled)) return null;
    // Paid, then the money was taken back on the bill itself.
    if (live.every((l) => l.invoice.refunds.length > 0)) return "refunded";
    // Unpaid on the day's own bill is the desk's usual rule (paidGate); a later bill is checked here.
    return live.some((l) => l.invoice.createdAt < to) ? null : "unpaid";
  };
  return {
    visit: (appointmentId) => check((s) => s.kind === "CONSULTATION", (a) => a === null || appointmentId === null || a === appointmentId),
    study: (r) => check((s) => isStudyOf(s, r, templates, sex)),
    test: (serviceId) => check((s) => s.id === serviceId),
  };
}

export function refuseWithheld(w: Withheld) {
  if (w) throw new DomainError(`errors.deskPrint.${w}`);
}

/** How long after the bill a result still belongs to it (a study done a few days later). */
const BELONGS_DAYS = 7;

/** Bill lines of the patient whose paper is already in their hands. */
export async function printedLines(tx: Tx, ctx: ClinicContext, patientId: string): Promise<Set<string>> {
  const out = new Set<string>();
  const papers = await tx.paperHandover.findMany({ where: { patientId }, select: { kind: true, refId: true, serviceId: true, resultAt: true, printedAt: true } });
  if (!papers.length) return out;
  const tz = ctx.tenant.timezone;
  const day = (d: Date) => instantToLocalDate(d, tz);
  const lines = await tx.invoiceLine.findMany({
    where: { serviceId: { not: null }, invoice: { patientId, status: { notIn: ["DRAFT", "VOID"] } } },
    select: { id: true, createdAt: true, service: { select: { id: true, name: true, kind: true } }, invoice: { select: { appointmentId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const studyIds = papers.filter((p) => p.kind === "study").map((p) => p.refId);
  const visitIds = papers.filter((p) => p.kind === "visit").map((p) => p.refId);
  const studies = new Map((studyIds.length ? await tx.diagnosticResult.findMany({ where: { id: { in: studyIds }, enteredInErrorAt: null }, select: { id: true, title: true, kind: true } }) : []).map((r) => [r.id, r]));
  const visits = new Map((visitIds.length ? await tx.encounter.findMany({ where: { id: { in: visitIds } }, select: { id: true, appointmentId: true } }) : []).map((e) => [e.id, e.appointmentId]));
  const templates = studyIds.length ? await studyTemplates(tx, ctx.tenant.id) : [];
  const sex = (await tx.patient.findUnique({ where: { id: patientId }, select: { sex: true } }))?.sex ?? "";
  for (const p of papers) {
    const mine = lines.filter((l) => {
      const s = l.service!;
      if (p.kind === "lab") return s.id === p.serviceId;
      if (p.kind === "study") return Boolean(studies.get(p.refId) && isStudyOf(s, studies.get(p.refId)!, templates, sex));
      const appt = visits.get(p.refId);
      return s.kind === "CONSULTATION" && (!l.invoice.appointmentId || !appt || l.invoice.appointmentId === appt);
    });
    const until = day(p.resultAt);
    const since = addDays(until, -BELONGS_DAYS);
    for (const serviceId of new Set(mine.map((l) => l.service!.id))) {
      const own = mine.filter((l) => l.service!.id === serviceId);
      // The last bill up to the result's day (billed twice: the other one may go); else the bill it was paid with again.
      const owner = own.filter((l) => day(l.createdAt) <= until && day(l.createdAt) >= since).at(-1) ?? own.find((l) => day(l.createdAt) > until && l.createdAt <= p.printedAt);
      if (owner) out.add(owner.id);
    }
  }
  return out;
}
