import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { inClinic } from "../clinic/context";
import { sequential } from "../db";
import { DIAGNOSTIC_FIELDS, type DiagnosticKindKey } from "@/lib/diagnostics";
import { paperBody, paperGist, viewPaper } from "@/lib/paper-archive";
import type { TemplateField } from "@/lib/diagnostic-template";
import { addDays, instantToLocalDate, localToInstant } from "../scheduling/time";
import { withRecordAccess } from "./access";

/**
 * A returning patient's past, as the doctor needs it next to today's visit:
 * the standing diagnoses, the medicines of last time, how the pressure and
 * weight moved, every study (ECG, echo, ultrasound…) with its numbers compared
 * with the previous one of the same kind, and the earlier visits.
 *
 * One read under the medical-record rules (no extra "viewed" audit event: the
 * page that shows it - the visit, the study - already recorded the access).
 */

export interface StudyValue {
  key: string;
  /** Clinic template label; built-in fields are labelled by the UI (diagnostics.field.<key>). */
  label: string | null;
  value: string | number;
  unit: string | null;
  /** Outside the clinic's own normal range (template fields only). */
  flag: "high" | "low" | null;
  /** The same field in the previous study of this kind, when it was a number. */
  previous: number | null;
}

export interface TimelineStudy {
  id: string;
  kind: DiagnosticKindKey;
  /** Groups studies that are comparable (same clinic blank, or the same built-in kind). */
  group: string;
  title: string;
  at: Date;
  conclusion: string;
  by: string;
  values: StudyValue[];
  encounterId: string | null;
}

export interface TimelineVisit {
  id: string;
  at: Date;
  status: string;
  doctor: string;
  specialty: string | null;
  complaints: string;
  examination: string;
  plan: string;
  dx: { kind: string; text: string }[];
  rx: { drug: string; how: string; cancelled: boolean }[];
}

export interface PatientTimeline {
  visitCount: number;
  firstAt: Date | null;
  /** Open diagnoses; `current` = set again at the latest earlier visit (the doctor's latest picture). */
  activeDx: { text: string; code: string; since: Date; kind: string; current: boolean }[];
  lastRx: { at: Date; lines: { drug: string; dose: string; frequency: string; times: string | null; durationDays: number | null }[] } | null;
  vitals: { at: Date; sys: number | null; dia: number | null; hr: number | null; weight: number | null }[];
  studies: TimelineStudy[];
  visits: TimelineVisit[];
  /** Papers from before the program (the doctor's Word archive): how many, and the newest ones to read beside the visit. */
  paperCount: number;
  papers: { id: string; at: Date; title: string; gist: string; text: string }[];
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const x = Number(v.trim().replace(",", "."));
    return Number.isFinite(x) ? x : null;
  }
  return null;
};

/** The values of one study, labelled, with the clinic's normal range applied. */
export function studyValues(kind: DiagnosticKindKey, data: Record<string, unknown>, snapshot: { fields?: TemplateField[] } | null): Omit<StudyValue, "previous">[] {
  const fields = snapshot?.fields;
  if (fields?.length) {
    return fields.flatMap((f) => {
      const v = data[f.key];
      if (v === undefined || v === null || String(v).trim() === "") return [];
      const n = num(v);
      const flag = n !== null && f.min !== undefined && f.max !== undefined ? (n > f.max ? "high" : n < f.min ? "low" : null) : null;
      return [{ key: f.key, label: f.label, value: typeof v === "number" ? v : String(v), unit: f.unit ?? null, flag }];
    });
  }
  return DIAGNOSTIC_FIELDS[kind].flatMap((f) => {
    const v = data[f.key];
    if (v === undefined || v === null || String(v).trim() === "") return [];
    return [{ key: f.key, label: null, value: typeof v === "number" ? v : String(v), unit: f.type === "number" ? f.unit : null, flag: null }];
  });
}

export async function patientTimeline(ctx: ClinicContext, patientId: string, meta: RequestMeta, opts: { excludeEncounterId?: string } = {}): Promise<PatientTimeline> {
  return withRecordAccess(ctx, patientId, meta, { auditView: false }, async (tx) => {
    const notThis = opts.excludeEncounterId ? { id: { not: opts.excludeEncounterId } } : {};
    const [visitCount, first, encounters, diagnoses, vitals, studies, paperCount, papers] = await sequential([
      tx.encounter.count({ where: { patientId, ...notThis } }),
      tx.encounter.findFirst({ where: { patientId, ...notThis }, orderBy: { startedAt: "asc" }, select: { startedAt: true } }),
      tx.encounter.findMany({
        where: { patientId, ...notThis },
        orderBy: { startedAt: "desc" },
        take: 20,
        select: {
          id: true,
          startedAt: true,
          status: true,
          doctor: { select: { specialty: true, membership: { select: { user: { select: { fullName: true } } } } } },
          notes: { where: { status: "SIGNED" }, orderBy: { signedAt: "desc" }, take: 1, select: { complaints: true, examination: true, plan: true } },
          diagnoses: { where: { status: { not: "ENTERED_IN_ERROR" } }, orderBy: { recordedAt: "asc" }, select: { kind: true, description: true } },
          prescriptions: { orderBy: { createdAt: "asc" }, select: { drug: true, dose: true, frequency: true, times: true, durationDays: true, status: true } },
        },
      }),
      tx.diagnosis.findMany({ where: { patientId, status: "ACTIVE" }, orderBy: { recordedAt: "asc" }, select: { icd10Code: true, description: true, kind: true, recordedAt: true } }),
      tx.vitalSign.findMany({ where: { patientId, kind: { in: ["SYSTOLIC_BP", "DIASTOLIC_BP", "HEART_RATE", "WEIGHT"] } }, orderBy: { measuredAt: "desc" }, take: 160, select: { kind: true, value: true, measuredAt: true } }),
      tx.diagnosticResult.findMany({ where: { patientId, enteredInErrorAt: null }, orderBy: { performedAt: "desc" }, take: 40, select: { id: true, kind: true, title: true, data: true, conclusion: true, templateSnapshot: true, performedAt: true, performedById: true, encounterId: true } }),
      tx.importedPaper.count({ where: { tenantId: ctx.tenant.id, patientId } }),
      tx.importedPaper.findMany({ where: { tenantId: ctx.tenant.id, patientId }, orderBy: [{ paperDate: "desc" }, { id: "desc" }], take: 8, select: { id: true, paperDate: true, title: true, text: true } }),
    ] as const);
    const names = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(studies.map((s) => s.performedById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));

    // Open diagnoses: each wording once, dated from when it was first set, with the role it had the
    // last time it was set. Those of the latest visit first (main one on top), then older ones that
    // were never closed (e.g. "risk 3" later rewritten as "risk 4").
    const latestDx = new Set((encounters[0]?.diagnoses ?? []).map((d) => d.description.trim().toLocaleLowerCase()));
    const dxSeen = new Map<string, PatientTimeline["activeDx"][number] & { last: Date }>();
    for (const d of diagnoses) {
      const k = d.description.trim().toLocaleLowerCase();
      const had = dxSeen.get(k);
      if (!had) dxSeen.set(k, { text: d.description, code: d.icd10Code, since: d.recordedAt, kind: d.kind, current: latestDx.has(k), last: d.recordedAt });
      else if (+d.recordedAt >= +had.last) Object.assign(had, { kind: d.kind, last: d.recordedAt });
    }
    const activeDx = [...dxSeen.values()]
      .sort((a, b) => Number(b.current) - Number(a.current) || (a.kind === "PRIMARY" ? 0 : 1) - (b.kind === "PRIMARY" ? 0 : 1) || +b.last - +a.last)
      .map((d) => ({ text: d.text, code: d.code, since: d.since, kind: d.kind, current: d.current }));

    // Medicines of the latest earlier visit that had any.
    const rxVisit = encounters.find((e) => e.prescriptions.some((p) => p.status !== "CANCELLED"));
    const lastRx = rxVisit
      ? { at: rxVisit.startedAt, lines: rxVisit.prescriptions.filter((p) => p.status !== "CANCELLED").map((p) => ({ drug: p.drug, dose: p.dose, frequency: p.frequency, times: p.times, durationDays: p.durationDays })) }
      : null;

    // Measurements per day (one row a day, the day's latest value of each).
    const days = new Map<string, PatientTimeline["vitals"][number]>();
    for (const v of vitals) {
      const day = instantToLocalDate(v.measuredAt, ctx.tenant.timezone);
      const row = days.get(day) ?? { at: v.measuredAt, sys: null, dia: null, hr: null, weight: null };
      const x = Number(v.value);
      if (v.kind === "SYSTOLIC_BP" && row.sys === null) row.sys = x;
      if (v.kind === "DIASTOLIC_BP" && row.dia === null) row.dia = x;
      if (v.kind === "HEART_RATE" && row.hr === null) row.hr = x;
      if (v.kind === "WEIGHT" && row.weight === null) row.weight = x;
      days.set(day, row);
    }

    // Studies with their numbers next to the previous comparable one.
    const rows = studies.map((s) => {
      const snap = (s.templateSnapshot ?? null) as { name?: string; fields?: TemplateField[] } | null;
      const kind = s.kind as DiagnosticKindKey;
      return { s, kind, group: snap?.name ? `t:${snap.name}` : `k:${kind}`, values: studyValues(kind, (s.data ?? {}) as Record<string, unknown>, snap) };
    });
    const timelineStudies: TimelineStudy[] = rows.map((r, i) => {
      const prev = rows.slice(i + 1).find((x) => x.group === r.group);
      return {
        id: r.s.id,
        kind: r.kind,
        group: r.group,
        title: r.s.title,
        at: r.s.performedAt,
        conclusion: r.s.conclusion,
        by: names.get(r.s.performedById) ?? "—",
        encounterId: r.s.encounterId,
        values: r.values.map((v) => {
          const p = prev?.values.find((x) => x.key === v.key);
          return { ...v, previous: p && num(v.value) !== null ? num(p.value) : null };
        }),
      };
    });

    return {
      visitCount,
      paperCount,
      papers: papers.map((p) => {
        const v = viewPaper(p.text, [ctx.tenant.name]);
        return { id: p.id, at: p.paperDate, title: v.title || p.title, gist: paperGist(v), text: paperBody(p.text) };
      }),
      firstAt: first?.startedAt ?? null,
      activeDx,
      lastRx,
      vitals: [...days.values()].filter((r) => r.sys !== null || r.hr !== null || r.weight !== null).slice(0, 10),
      studies: timelineStudies,
      visits: encounters.map((e) => ({
        id: e.id,
        at: e.startedAt,
        status: e.status,
        doctor: e.doctor.membership.user.fullName,
        specialty: e.doctor.specialty,
        complaints: e.notes[0]?.complaints ?? "",
        examination: e.notes[0]?.examination ?? "",
        plan: e.notes[0]?.plan ?? "",
        dx: e.diagnoses.map((d) => ({ kind: d.kind, text: d.description })),
        rx: e.prescriptions.map((p) => ({ drug: p.drug, how: [p.dose, p.frequency, p.times].filter(Boolean).join(" · "), cancelled: p.status === "CANCELLED" })),
      })),
    };
  });
}

/**
 * The main diagnosis each patient in the doctor's queue left with last time, for the queue row
 * ("who is coming in"). Only the caller's own patients of today (their appointment today) or, for
 * head doctors (emr.read_all), anyone; others are left out. One read for the whole queue.
 */
export async function lastMainDiagnoses(ctx: ClinicContext, patientIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = [...new Set(patientIds)];
  if (!ids.length || !ctx.permissions.has("emr.read")) return out;
  return inClinic(ctx, async (tx) => {
    let allowed = ids;
    if (!ctx.permissions.has("emr.read_all")) {
      const own = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
      if (!own) return out;
      const tz = ctx.tenant.timezone;
      const today = instantToLocalDate(new Date(), tz);
      const visits = await tx.appointment.findMany({
        where: { patientId: { in: ids }, doctorProfileId: own.id, status: { not: "CANCELLED" }, startsAt: { gte: localToInstant(today, 0, tz), lt: localToInstant(addDays(today, 1), 0, tz) } },
        select: { patientId: true },
        distinct: ["patientId"],
      });
      const ok = new Set(visits.map((v) => v.patientId));
      allowed = ids.filter((id) => ok.has(id));
    }
    if (!allowed.length) return out;
    // Main diagnoses still open, newest first; per patient those of the latest visit that set one.
    const rows = await tx.diagnosis.findMany({ where: { patientId: { in: allowed }, kind: "PRIMARY", status: "ACTIVE" }, orderBy: { recordedAt: "desc" }, select: { patientId: true, encounterId: true, description: true } });
    const firstVisit = new Map<string, string | null>();
    for (const r of rows) {
      if (!firstVisit.has(r.patientId)) firstVisit.set(r.patientId, r.encounterId);
      if (firstVisit.get(r.patientId) !== r.encounterId) continue;
      const list = out.get(r.patientId) ?? [];
      if (list.length < 2 && !list.includes(r.description)) list.push(r.description);
      out.set(r.patientId, list);
    }
    return out;
  });
}
