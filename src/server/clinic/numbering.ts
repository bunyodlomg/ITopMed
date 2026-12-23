import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { Tx } from "../db";

const COLUMN = { Patient: "mrn", Invoice: "number", LabOrder: "number" } as const;
/** Numbers are padded to six digits, so text order is number order up to here. */
const PADDED_MAX = 999_999;

/**
 * The highest running number in use after `prefix` ("P-", "INV-2026-"), 0 when none. Takes the last entry
 * of the unique (tenantId, number) index instead of reading every record of the clinic. The caller holds
 * the advisory lock of that series.
 */
export async function lastNumber(tx: Tx, table: keyof typeof COLUMN, tenantId: string, prefix: string): Promise<number> {
  const t = Prisma.raw(`"${table}"`);
  const c = Prisma.raw(COLUMN[table]);
  const from = prefix.length + 1;
  const top = await tx.$queryRaw<{ n: number }[]>`
    SELECT substring(${c} from ${from}::int)::int AS n FROM ${t}
    WHERE "tenantId" = ${tenantId}::uuid AND ${c} >= ${prefix + "000000"} AND ${c} <= ${prefix + "999999"}
    ORDER BY ${c} DESC LIMIT 1`;
  const n = top[0]?.n ?? 0;
  if (n < PADDED_MAX) return n;
  // Past the padding "1000000" sorts before "999999": compare as numbers.
  const all = await tx.$queryRaw<{ n: number }[]>`SELECT max(substring(${c} from ${from}::int)::int) AS n FROM ${t} WHERE "tenantId" = ${tenantId}::uuid AND ${c} LIKE ${prefix + "%"}`;
  return all[0]?.n ?? n;
}
