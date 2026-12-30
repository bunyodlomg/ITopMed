import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { RETRY_HEADER } from "@/lib/offline/codec";
import { withAppContext } from "../db";
import { submissionId } from "../http";

/** Entries kept on a device are sent for at most 7 days (OUTBOX_TTL_MS). */
const LOOK_BACK_DAYS = 8;

/**
 * Was this submission already carried out? The audit trail knows: every change writes its audit row in
 * the same transaction, with the id the form gave the submission. Reading (views, exports) and refusals
 * are not a change.
 */
export async function alreadyDone(who: { tenantId: string; userId: string }, requestId: string): Promise<boolean> {
  return withAppContext(who, async (tx) => {
    const rows = await tx.$queryRaw<{ one: number }[]>`SELECT 1 AS one FROM "AuditEvent"
      WHERE "tenantId" = ${who.tenantId}::uuid AND "actorId" = ${who.userId}::uuid AND "requestId" = ${requestId}
        AND "createdAt" > (now() AT TIME ZONE 'UTC') - make_interval(days => ${LOOK_BACK_DAYS}::int)
        AND outcome = 'SUCCESS' AND action !~ '(viewed|denied|exported|exported_fhir|printed)$'
      LIMIT 1`;
    return rows.length > 0;
  });
}

/** Tries already looked at: one request asks for its clinic several times, also after its own change. */
const seen = new Set<string>();

/**
 * A form is sent again when no answer came - but the first try may have arrived and only its answer was
 * lost. Then nothing is done a second time (no double patient, no double visit): the person is
 * taken back to the screen, which shows what was saved.
 */
export async function stopIfAlreadyDone(ctx: { tenant: { id: string; slug: string }; principal: { user: { id: string } } }): Promise<void> {
  const h = await headers();
  const attempt = h.get(RETRY_HEADER);
  const id = submissionId(h);
  if (!attempt || !id || !h.get("next-action")) return;
  const key = `${id} ${attempt.slice(0, 64)}`;
  if (seen.has(key)) return;
  if (seen.size > 5000) seen.clear();
  seen.add(key);
  if (!(await alreadyDone({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, id))) return;
  redirect(backTo(h.get("referer"), ctx.tenant.slug));
}

/** The screen the form was on (same clinic only), else the clinic's start page. */
export function backTo(referer: string | null, slug: string): string {
  const home = `/c/${slug}`;
  try {
    const u = new URL(referer ?? "");
    return u.pathname === home || u.pathname.startsWith(`${home}/`) ? u.pathname + u.search : home;
  } catch {
    return home;
  }
}
