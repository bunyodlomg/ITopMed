import "server-only";
import { getFormatter } from "next-intl/server";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { followUpStatus } from "@/server/billing/rules";

/** Service id -> last free day (formatted) of the consultations that are free for this patient today. */
export async function freeUntilByService(ctx: ClinicContext, patientId: string): Promise<Map<string, string>> {
  const [format, { free }] = await Promise.all([getFormatter(), followUpStatus(ctx, patientId)]);
  return new Map(free.map((f) => [f.serviceId, format.dateTime(f.until, { dateStyle: "medium", timeZone: ctx.tenant.timezone })]));
}
