import { notFound } from "next/navigation";
import { requireClinic } from "@/server/auth/guards";
import { liveFingerprint } from "@/server/clinic/live";

/**
 * Polled by the live screens (doctor's queue, desk, checkout, queue): they reload their data only when this
 * short fingerprint moves, instead of rebuilding the whole page every few seconds.
 */
const LIVE = ["emr.write", "queue.manage", "billing.payment"] as const;

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!LIVE.some((p) => ctx.permissions.has(p))) notFound();
  return Response.json({ v: await liveFingerprint(ctx) }, { headers: { "Cache-Control": "no-store" } });
}
