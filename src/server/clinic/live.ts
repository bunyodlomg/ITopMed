import "server-only";
import { createHash } from "node:crypto";
import type { ClinicContext } from "../auth/clinic-auth";
import { inClinic } from "./context";

/**
 * "Has anything changed?" for the live screens: a short fingerprint of the clinic's recent appointments,
 * invoices, payments and visits (counts and times of two days, hashed; no content). One statement on
 * indexed columns, because every open queue and cash desk asks every few seconds.
 */
export async function liveFingerprint(ctx: ClinicContext): Promise<string> {
  const t = ctx.tenant.id;
  const since = new Date(Date.now() - 2 * 86_400_000);
  const [row] = await inClinic(ctx, (tx) => tx.$queryRaw<{ v: string }[]>`
    SELECT concat_ws('|',
      (SELECT concat_ws(':', count(*), max("updatedAt")) FROM "Appointment" WHERE "tenantId" = ${t}::uuid AND "updatedAt" > ${since}),
      (SELECT concat_ws(':', count(*), max("updatedAt")) FROM "Invoice" WHERE "tenantId" = ${t}::uuid AND "updatedAt" > ${since}),
      (SELECT concat_ws(':', count(*), max("receivedAt")) FROM "Payment" WHERE "tenantId" = ${t}::uuid AND "receivedAt" > ${since}),
      (SELECT concat_ws(':', count(*), max("createdAt")) FROM "Encounter" WHERE "tenantId" = ${t}::uuid AND "createdAt" > ${since})) AS v`);
  return createHash("sha256").update(row!.v).digest("base64url").slice(0, 16);
}
