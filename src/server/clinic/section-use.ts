import "server-only";
import type { Tx } from "../db";

/**
 * Which parts of the program a clinic really works in: how many records each workplace made in the
 * last 30 days and when the latest one was. Counts and times only - no patient, no text, no money.
 */
export const SECTIONS = ["desk", "cashier", "doctor", "nurse", "diagnostics", "laboratory", "inventory", "inpatient"] as const;
export type Section = (typeof SECTIONS)[number];
export interface SectionUse {
  section: Section;
  count30d: number;
  lastAt: Date | null;
}

export async function sectionUse(tx: Tx, tenantId: string): Promise<SectionUse[]> {
  const rows = await tx.$queryRaw<SectionUse[]>`
    SELECT s.section, count(x.at)::int AS "count30d", max(x.at) AS "lastAt" FROM (VALUES ('desk'), ('cashier'), ('doctor'), ('nurse'), ('diagnostics'), ('laboratory'), ('inventory'), ('inpatient')) AS s(section)
    LEFT JOIN (
      SELECT 'desk' AS section, "createdAt" AS at FROM "Appointment" WHERE "tenantId" = ${tenantId}::uuid AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'cashier', "receivedAt" FROM "Payment" WHERE "tenantId" = ${tenantId}::uuid AND "receivedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'doctor', "startedAt" FROM "Encounter" WHERE "tenantId" = ${tenantId}::uuid AND "startedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'nurse', "recordedAt" FROM "NursingRecord" WHERE "tenantId" = ${tenantId}::uuid AND "recordedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'diagnostics', "performedAt" FROM "DiagnosticResult" WHERE "tenantId" = ${tenantId}::uuid AND "performedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'laboratory', "orderedAt" FROM "LabOrder" WHERE "tenantId" = ${tenantId}::uuid AND "orderedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'inventory', "createdAt" FROM "StockMovement" WHERE "tenantId" = ${tenantId}::uuid AND "createdAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
      UNION ALL SELECT 'inpatient', "admittedAt" FROM "Admission" WHERE "tenantId" = ${tenantId}::uuid AND "admittedAt" > (now() AT TIME ZONE 'UTC') - interval '30 days'
    ) x ON x.section = s.section
    GROUP BY s.section`;
  const by = new Map(rows.map((r) => [r.section, r]));
  return SECTIONS.map((section) => by.get(section) ?? { section, count30d: 0, lastAt: null });
}
