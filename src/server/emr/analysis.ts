import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { localToInstant } from "../scheduling/time";
import { drugClasses, type DrugClassKey } from "@/lib/drug-classes";
import type { DiagnosticKindKey } from "@/lib/diagnostics";
import type { TemplateField } from "@/lib/diagnostic-template";
import { plusDays } from "@/lib/finance-period";
import { studyValues } from "./timeline";

/**
 * The doctor's analysis of what was entered and finished: who was seen, with
 * which diagnoses (ICD-10), on which medicine groups, and what the studies
 * (ECG, echo, ultrasound…) measured — with the patients behind every number.
 *
 * Scope: a doctor analyses their own work (their visits, the studies they
 * performed or that belong to their visits); a head doctor (emr.read_all) may
 * analyse the whole clinic. Every view is audited (counts and filters only, no
 * clinical content).
 */

export type AnalysisScope = "mine" | "clinic";

export interface AnalysisFilter {
  from: string;
  to: string;
  scope: AnalysisScope;
  /** Drill-downs: patients with a diagnosis code (prefix), on a medicine group, or with a study value. */
  dx?: string;
  drug?: string;
  study?: { group: string; field: string; op: "lt" | "gt" | "out"; value?: number };
}

export interface FieldStat {
  key: string;
  label: string | null;
  unit: string | null;
  n: number;
  min: number;
  max: number;
  avg: number;
  /** Outside the clinic's own normal range (template fields with a range). */
  below: number;
  above: number;
  hasRange: boolean;
}

export interface AnalysisPatient {
  id: string;
  mrn: string;
  name: string;
  birthYear: number;
  sex: string;
  at: Date;
  detail: string | null;
}

export interface Analysis {
  scope: AnalysisScope;
  canClinic: boolean;
  totals: { visits: number; patients: number; newPatients: number; returning: number; studies: number };
  /** `code` is the ICD-10 code, or "t:<wording>" for diagnoses written without one. */
  diagnoses: { code: string; text: string; patients: number; visits: number }[];
  dxBlocks: { block: string; patients: number }[];
  drugGroups: { key: string; custom: boolean; patients: number }[];
  topDrugs: { drug: string; patients: number }[];
  studies: { group: string; title: string; kind: DiagnosticKindKey; count: number; patients: number; fields: FieldStat[] }[];
  /** The drill-down list asked for, newest first (at most 300). */
  patients: AnalysisPatient[] | null;
  patientsTotal: number;
}

const name = (p: { lastName: string; firstName: string; middleName: string | null }) => [p.lastName, p.firstName, p.middleName].filter(Boolean).join(" ");
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const x = Number(v.trim().replace(",", "."));
    return Number.isFinite(x) ? x : null;
  }
  return null;
};

export async function clinicalAnalysis(ctx: ClinicContext, f: AnalysisFilter, meta: RequestMeta): Promise<Analysis> {
  if (!ctx.permissions.has("emr.read")) throw new DomainError("errors.forbidden");
  const canClinic = ctx.permissions.has("emr.read_all");
  const scope: AnalysisScope = f.scope === "clinic" && canClinic ? "clinic" : "mine";
  const tz = ctx.tenant.timezone;
  const from = localToInstant(f.from, 0, tz);
  const to = localToInstant(plusDays(f.to, 1), 0, tz);
  // A diagnosis drill-down: an ICD-10 code (prefix), or "t:<wording>" for diagnoses written without a code.
  const dx = f.dx && (/^[A-Z][0-9A-Z.]{0,7}$/.test(f.dx) || /^t:.{2,200}$/s.test(f.dx)) ? f.dx : undefined;

  return inClinic(ctx, async (tx) => {
    const own = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
    // No practitioner profile: "my work" is only the studies this person performed.
    const encWhere = { tenantId: ctx.tenant.id, startedAt: { gte: from, lt: to }, ...(scope === "mine" ? (own ? { doctorProfileId: own.id } : { id: { in: [] as string[] } }) : {}) };
    const encounters = await tx.encounter.findMany({ where: encWhere, select: { id: true, patientId: true, startedAt: true } });
    const [diagnoses, prescriptions, studies] = await sequential([
      tx.diagnosis.findMany({ where: { status: { not: "ENTERED_IN_ERROR" }, encounter: encWhere }, select: { patientId: true, encounterId: true, icd10Code: true, description: true, recordedAt: true } }),
      tx.prescription.findMany({ where: { status: { not: "CANCELLED" }, encounter: encWhere }, select: { patientId: true, drug: true, inn: true, createdAt: true, medicine: { select: { drugGroup: true } } } }),
      tx.diagnosticResult.findMany({
        where: {
          tenantId: ctx.tenant.id,
          enteredInErrorAt: null,
          performedAt: { gte: from, lt: to },
          // Mine: studies I performed, and those entered in my visits (e.g. by the echo room).
          ...(scope === "mine" ? { OR: [{ performedById: ctx.principal.user.id }, { encounterId: { in: encounters.map((e) => e.id) } }] } : {}),
        },
        orderBy: { performedAt: "desc" },
        select: { id: true, patientId: true, kind: true, title: true, data: true, templateSnapshot: true, performedAt: true },
      }),
    ] as const);

    // New or returning: the patient's very first visit (any doctor) inside the period or before it.
    const patientIds = [...new Set(encounters.map((e) => e.patientId))];
    const firsts = patientIds.length
      ? await tx.encounter.groupBy({ by: ["patientId"], where: { tenantId: ctx.tenant.id, patientId: { in: patientIds } }, _min: { startedAt: true } })
      : [];
    // Seen before the program, on a paper of the Word archive: returning too.
    const onPaper = new Set(patientIds.length ? (await tx.importedPaper.groupBy({ by: ["patientId"], where: { tenantId: ctx.tenant.id, patientId: { in: patientIds }, paperDate: { lt: from } } })).map((r) => r.patientId) : []);
    const newPatients = firsts.filter((r) => r._min.startedAt && r._min.startedAt >= from && !onPaper.has(r.patientId)).length;

    // Diagnoses by ICD-10 code (each patient counted once per code), and by 3-character block. One
    // written without a code is grouped by its wording.
    const dxKey = (d: { icd10Code: string; description: string }) => (d.icd10Code.trim() ? d.icd10Code.trim().toUpperCase() : `t:${d.description.trim().toLocaleLowerCase().replace(/\s+/g, " ")}`);
    const byCode = new Map<string, { text: Map<string, number>; patients: Set<string>; visits: Set<string> }>();
    for (const d of diagnoses) {
      const code = dxKey(d);
      const g = byCode.get(code) ?? { text: new Map(), patients: new Set(), visits: new Set() };
      g.text.set(d.description, (g.text.get(d.description) ?? 0) + 1);
      g.patients.add(d.patientId);
      if (d.encounterId) g.visits.add(d.encounterId);
      byCode.set(code, g);
    }
    const diagnosesOut = [...byCode.entries()]
      .map(([code, g]) => ({ code, text: [...g.text.entries()].sort((a, b) => b[1] - a[1])[0]![0], patients: g.patients.size, visits: g.visits.size }))
      .sort((a, b) => b.patients - a.patients || a.code.localeCompare(b.code));
    const blocks = new Map<string, Set<string>>();
    for (const d of diagnoses) {
      if (!d.icd10Code.trim()) continue;
      const b = d.icd10Code.trim().toUpperCase().slice(0, 3);
      blocks.set(b, (blocks.get(b) ?? new Set()).add(d.patientId));
    }

    // Medicine groups: the clinic's own group from its catalog first, else the known substance.
    const groupsOf = (p: (typeof prescriptions)[number]): { key: string; custom: boolean }[] =>
      p.medicine?.drugGroup?.trim() ? [{ key: p.medicine.drugGroup.trim(), custom: true }] : drugClasses(p.drug, p.inn).map((k) => ({ key: k as string, custom: false }));
    const byGroup = new Map<string, { custom: boolean; patients: Set<string> }>();
    const byDrug = new Map<string, Set<string>>();
    for (const p of prescriptions) {
      for (const g of groupsOf(p)) {
        const x = byGroup.get(g.key) ?? { custom: g.custom, patients: new Set() };
        x.patients.add(p.patientId);
        byGroup.set(g.key, x);
      }
      const drugName = p.drug.replace(/\s*\(.*\)\s*$/, "").trim();
      byDrug.set(drugName, (byDrug.get(drugName) ?? new Set()).add(p.patientId));
    }

    // Studies: per clinic blank (or built-in kind), every number summarised against the clinic's own range.
    const rows = studies.map((s) => {
      const snap = (s.templateSnapshot ?? null) as { name?: string; fields?: TemplateField[] } | null;
      const kind = s.kind as DiagnosticKindKey;
      const fields = snap?.fields ?? [];
      return { s, kind, group: snap?.name ? `t:${snap.name}` : `k:${kind}`, values: studyValues(kind, (s.data ?? {}) as Record<string, unknown>, snap), fields };
    });
    const studyGroups = new Map<string, { title: string; kind: DiagnosticKindKey; rows: typeof rows }>();
    for (const r of rows) {
      const g = studyGroups.get(r.group) ?? { title: r.s.title, kind: r.kind, rows: [] };
      g.rows.push(r);
      studyGroups.set(r.group, g);
    }
    const studiesOut = [...studyGroups.entries()].map(([group, g]) => {
      const stats = new Map<string, FieldStat>();
      for (const r of g.rows) {
        for (const v of r.values) {
          const x = num(v.value);
          if (x === null) continue;
          const field = r.fields.find((fl) => fl.key === v.key);
          const st = stats.get(v.key) ?? { key: v.key, label: v.label, unit: v.unit, n: 0, min: x, max: x, avg: 0, below: 0, above: 0, hasRange: field?.min !== undefined && field?.max !== undefined };
          st.avg = (st.avg * st.n + x) / (st.n + 1);
          st.n += 1;
          st.min = Math.min(st.min, x);
          st.max = Math.max(st.max, x);
          if (v.flag === "low") st.below += 1;
          if (v.flag === "high") st.above += 1;
          stats.set(v.key, st);
        }
      }
      return { group, title: g.title, kind: g.kind, count: g.rows.length, patients: new Set(g.rows.map((r) => r.s.patientId)).size, fields: [...stats.values()] };
    }).sort((a, b) => b.count - a.count);

    // Drill-down: the patients behind one number.
    let listed: { patientId: string; at: Date; detail: string | null }[] | null = null;
    if (dx) {
      const seen = new Map<string, { at: Date; detail: string }>();
      for (const d of diagnoses) if ((dx.startsWith("t:") ? dxKey(d) === dx : dxKey(d).startsWith(dx)) && (!seen.has(d.patientId) || seen.get(d.patientId)!.at < d.recordedAt)) seen.set(d.patientId, { at: d.recordedAt, detail: d.description });
      listed = [...seen.entries()].map(([patientId, v]) => ({ patientId, ...v }));
    } else if (f.drug) {
      const seen = new Map<string, { at: Date; detail: string }>();
      for (const p of prescriptions) if (groupsOf(p).some((g) => g.key === f.drug) && (!seen.has(p.patientId) || seen.get(p.patientId)!.at < p.createdAt)) seen.set(p.patientId, { at: p.createdAt, detail: p.drug });
      listed = [...seen.entries()].map(([patientId, v]) => ({ patientId, ...v }));
    } else if (f.study) {
      const q = f.study;
      // Each patient's latest result of that blank in the period (rows are newest first).
      const latest = new Map<string, (typeof rows)[number]>();
      for (const r of rows) if (r.group === q.group && !latest.has(r.s.patientId)) latest.set(r.s.patientId, r);
      listed = [];
      for (const r of latest.values()) {
        const v = r.values.find((x) => x.key === q.field);
        const x = v ? num(v.value) : null;
        if (!v || x === null) continue;
        const hit = q.op === "out" ? v.flag !== null : q.value === undefined ? false : q.op === "lt" ? x < q.value : x > q.value;
        if (hit) listed.push({ patientId: r.s.patientId, at: r.s.performedAt, detail: `${String(v.value)}${v.unit ? ` ${v.unit}` : ""}` });
      }
    }
    listed?.sort((a, b) => +b.at - +a.at);
    const people = listed?.length
      ? new Map(
          (await tx.patient.findMany({ where: { id: { in: listed.slice(0, 300).map((x) => x.patientId) } }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, sex: true } })).map((p) => [p.id, p]),
        )
      : new Map();

    await auditClinic(tx, ctx, meta, {
      action: "emr.analysis_viewed",
      entityType: "Tenant",
      entityId: ctx.tenant.id,
      metadata: { scope, from: f.from, to: f.to, drill: dx ? "dx" : f.drug ? "drug" : f.study ? "study" : null, listed: listed?.length ?? 0 },
    });

    return {
      scope,
      canClinic,
      totals: { visits: encounters.length, patients: patientIds.length, newPatients, returning: patientIds.length - newPatients, studies: studies.length },
      diagnoses: diagnosesOut.slice(0, 40),
      dxBlocks: [...blocks.entries()].map(([block, s]) => ({ block, patients: s.size })).sort((a, b) => b.patients - a.patients).slice(0, 12),
      drugGroups: [...byGroup.entries()].map(([key, g]) => ({ key, custom: g.custom, patients: g.patients.size })).sort((a, b) => b.patients - a.patients),
      topDrugs: [...byDrug.entries()].map(([drug, s]) => ({ drug, patients: s.size })).sort((a, b) => b.patients - a.patients).slice(0, 15),
      studies: studiesOut,
      patients: listed
        ? listed.slice(0, 300).flatMap((x) => {
            const p = people.get(x.patientId);
            return p ? [{ id: p.id, mrn: p.mrn, name: name(p), birthYear: p.birthDate.getUTCFullYear(), sex: p.sex, at: x.at, detail: x.detail }] : [];
          })
        : null,
      patientsTotal: listed?.length ?? 0,
    };
  });
}

/** Search-param parsing for the analysis page (anything odd is ignored). */
export const analysisParams = z.object({
  p: z.enum(["month", "quarter", "year", "custom"]).catch("month"),
  from: z.string().optional(),
  to: z.string().optional(),
  scope: z.enum(["mine", "clinic"]).catch("mine"),
  dx: z.string().max(210).optional(),
  drug: z.string().max(80).optional(),
  sg: z.string().max(140).optional(),
  sf: z.string().max(40).optional(),
  op: z.enum(["lt", "gt", "out"]).optional(),
  v: z.string().max(12).optional(),
});

export type { DrugClassKey };
