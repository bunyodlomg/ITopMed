import { createHash } from "node:crypto";
import { notFound } from "next/navigation";
import { requireClinic } from "@/server/auth/guards";
import { sequential, withAppContext } from "@/server/db";

/**
 * "Has anything changed?" for the live screens (doctor's queue, desk, checkout,
 * queue): a short fingerprint of the clinic's recent appointments, invoices,
 * payments and visits. The screen polls this (tiny, a few indexed counts) and
 * reloads its data only when the fingerprint moves, instead of rebuilding the
 * whole page every few seconds. Carries no content: counts and times, hashed.
 */
const LIVE = ["emr.write", "queue.manage", "billing.payment"] as const;

export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!LIVE.some((p) => ctx.permissions.has(p))) notFound();
  const tenantId = ctx.tenant.id;
  const since = new Date(Date.now() - 2 * 86_400_000);
  const [appointments, invoices, payments, encounters] = await withAppContext({ tenantId, userId: ctx.principal.user.id }, (tx) =>
    sequential([
      tx.appointment.aggregate({ where: { tenantId, updatedAt: { gt: since } }, _max: { updatedAt: true }, _count: true }),
      tx.invoice.aggregate({ where: { tenantId, updatedAt: { gt: since } }, _max: { updatedAt: true }, _count: true }),
      tx.payment.aggregate({ where: { tenantId, receivedAt: { gt: since } }, _max: { receivedAt: true }, _count: true }),
      tx.encounter.aggregate({ where: { tenantId, createdAt: { gt: since } }, _max: { createdAt: true }, _count: true }),
    ] as const),
  );
  const raw = [
    appointments._count, appointments._max.updatedAt?.getTime(),
    invoices._count, invoices._max.updatedAt?.getTime(),
    payments._count, payments._max.receivedAt?.getTime(),
    encounters._count, encounters._max.createdAt?.getTime(),
  ].join(":");
  const v = createHash("sha256").update(raw).digest("base64url").slice(0, 16);
  return Response.json({ v }, { headers: { "Cache-Control": "no-store" } });
}
