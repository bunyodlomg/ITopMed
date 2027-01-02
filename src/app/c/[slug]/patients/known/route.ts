import { requireClinic } from "@/server/auth/guards";
import { freeVisitsOf } from "@/server/billing/rules";
import { patientVisitSummaries } from "@/server/patients/overview";
import { knownPatients } from "@/server/patients/patients";
import { instantToLocalDate } from "@/server/scheduling/time";

/**
 * "Is this person in the clinic already?" while the desk types a new patient (KnownPatients). POST, so
 * names never sit in a URL, a log line or the offline page cache. Needs patients.read; contacts and
 * visit dates only, no clinical content. Not cached.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "patients.read");
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (k: string) => (typeof body?.[k] === "string" ? (body[k] as string).slice(0, 100) : "");
  const found = await knownPatients(ctx, { lastName: text("lastName"), firstName: text("firstName"), birthDate: text("birthDate"), phone: text("phone") });
  const ids = found.map((p) => p.id);
  const [visits, free] = await Promise.all([patientVisitSummaries(ctx, ids), freeVisitsOf(ctx, ids)]);
  const items = found.map((p) => {
    const v = visits.get(p.id);
    const last = [v?.last?.at, v?.papers?.last].filter((d) => d !== undefined).sort((a, b) => +b - +a)[0];
    return { ...p, visits: (v?.visits ?? 0) + (v?.papers?.count ?? 0), last: last ? instantToLocalDate(last, ctx.tenant.timezone).split("-").reverse().join(".") : null, today: v?.today ?? false, freeDays: free.get(p.id)?.[0]?.daysLeft ?? null };
  });
  return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
