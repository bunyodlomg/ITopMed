import { requireClinic } from "@/server/auth/guards";
import { searchPatients } from "@/server/patients/patients";

/**
 * Patients for the quick search (Ctrl/⌘ + K). POST, so the search words never
 * sit in a URL, a log line or the offline page cache. Needs patients.read; only
 * the fields the list shows go back. Not cached.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "patients.read");
  const body = (await request.json().catch(() => null)) as { q?: unknown } | null;
  const q = typeof body?.q === "string" ? body.q.slice(0, 100) : "";
  const rows = (await searchPatients(ctx, q)).slice(0, 8);
  const items = rows.map((p) => ({
    id: p.id,
    mrn: p.mrn,
    name: [p.lastName, p.firstName, p.middleName].filter(Boolean).join(" "),
    birth: p.birthYearOnly ? String(p.birthDate.getUTCFullYear()) : p.birthDate.toISOString().slice(0, 10).split("-").reverse().join("."),
    sex: p.sex,
  }));
  return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
