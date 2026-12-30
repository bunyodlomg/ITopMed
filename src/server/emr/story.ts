import "server-only";
import { paperGist, viewPaper } from "@/lib/paper-archive";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { sequential } from "../db";
import { instantToLocalDate } from "../scheduling/time";
import { withRecordAccess } from "./access";

export interface StoryEvent {
  id: string;
  kind: "visit" | "paper" | "study" | "lab";
  at: Date;
  title: string;
  /** What it was about: the main diagnosis, or the study's conclusion. */
  gist: string;
}

export interface PatientStory {
  /** Everything that happened, newest first. */
  events: StoryEvent[];
  /** Days on which the patient came (visits, studies and papers of one day count once). */
  days: string[];
  /** The newest visit paper of the Word archive: what the doctor had written down last. */
  sheet: { id: string; at: Date; dx: string[]; plan: string[] } | null;
}

const lines = (...parts: string[]) => parts.flatMap((p) => p.split("\n")).map((l) => l.trim()).filter(Boolean);

/**
 * The whole of a patient in one line of time, for the first screen of the record: visits, studies and
 * lab orders of the program together with the papers of the doctor's Word archive. Medical-record rules
 * (never break-the-glass); the page that shows it has already recorded the access.
 */
export async function patientStory(ctx: ClinicContext, patientId: string, meta: RequestMeta): Promise<PatientStory> {
  return withRecordAccess(ctx, patientId, meta, { auditView: false }, async (tx) => {
    const mine = { tenantId: ctx.tenant.id, patientId };
    const [visits, studies, labs, papers] = await sequential([
      tx.encounter.findMany({ where: mine, orderBy: { startedAt: "desc" }, take: 200, select: { id: true, startedAt: true, doctor: { select: { membership: { select: { user: { select: { fullName: true } } } } } }, diagnoses: { where: { status: { not: "ENTERED_IN_ERROR" } }, orderBy: { recordedAt: "asc" }, select: { kind: true, description: true } } } }),
      tx.diagnosticResult.findMany({ where: { ...mine, enteredInErrorAt: null }, orderBy: { performedAt: "desc" }, take: 200, select: { id: true, title: true, conclusion: true, performedAt: true } }),
      tx.labOrder.findMany({ where: { ...mine, cancelledAt: null }, orderBy: { orderedAt: "desc" }, take: 100, select: { id: true, number: true, orderedAt: true } }),
      tx.importedPaper.findMany({ where: mine, orderBy: [{ paperDate: "desc" }, { id: "desc" }], take: 300, select: { id: true, paperDate: true, title: true, text: true, dxPrimary: true, dxSecondary: true, dxComplication: true, plan: true } }),
    ] as const);
    const events: StoryEvent[] = [
      ...visits.map((v) => ({ id: v.id, kind: "visit" as const, at: v.startedAt, title: v.doctor.membership.user.fullName, gist: (v.diagnoses.find((d) => d.kind === "PRIMARY") ?? v.diagnoses[0])?.description ?? "" })),
      ...studies.map((s) => ({ id: s.id, kind: "study" as const, at: s.performedAt, title: s.title, gist: s.conclusion })),
      ...labs.map((l) => ({ id: l.id, kind: "lab" as const, at: l.orderedAt, title: l.number, gist: "" })),
      ...papers.map((p) => {
        const v = viewPaper(p.text, [ctx.tenant.name]);
        return { id: p.id, kind: "paper" as const, at: p.paperDate, title: v.title || p.title, gist: paperGist(v) };
      }),
    ].sort((a, b) => +b.at - +a.at);
    const last = papers.find((p) => p.dxPrimary || p.plan);
    return {
      events,
      days: [...new Set(events.filter((e) => e.kind !== "lab").map((e) => instantToLocalDate(e.at, ctx.tenant.timezone)))],
      sheet: last ? { id: last.id, at: last.paperDate, dx: lines(last.dxPrimary, last.dxSecondary, last.dxComplication), plan: lines(last.plan) } : null,
    };
  });
}
