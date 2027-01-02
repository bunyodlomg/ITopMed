import "server-only";
import { freeDay } from "@/components/free-visit";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { followUpStatus, type FollowUpStatus } from "@/server/billing/rules";

/** Service id -> last free day (formatted) of the consultations that are free for this patient today. */
export async function freeUntilByService(ctx: ClinicContext, patientId: string): Promise<Map<string, string>> {
  return freeUntilOf(await followUpStatus(ctx, patientId));
}

/** The same from a status already read. */
export async function freeUntilOf(status: FollowUpStatus | null): Promise<Map<string, string>> {
  return new Map(await Promise.all((status?.free ?? []).map(async (f) => [f.serviceId, await freeDay(f.lastDay)] as const)));
}
