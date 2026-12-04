import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { withRecordAccess } from "./access";

/**
 * Blood pressure and pulse patients measured at home. Patients no longer send
 * them (the portal page and the bot's reading flow were removed); the readings
 * already stored stay visible to the treating doctor, marked as patient-reported.
 */

const SHOWN = 60;
const readingSelect = { id: true, systolic: true, diastolic: true, pulse: true, measuredAt: true, source: true } as const;

/** Home readings of one patient for the visit screen (record access required, like vital signs). */
export async function patientReadings(ctx: ClinicContext, patientId: string, meta: RequestMeta) {
  return withRecordAccess(ctx, patientId, meta, { auditView: false }, (tx) =>
    tx.patientReading.findMany({ where: { tenantId: ctx.tenant.id, patientId }, select: readingSelect, orderBy: { measuredAt: "desc" }, take: SHOWN }),
  );
}
