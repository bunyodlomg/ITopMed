import { requireClinic } from "@/server/auth/guards";
import { canUseMedicines, medicineBase, searchMedicines } from "@/server/emr/medicines";

/**
 * Live search of the clinic's medicine catalog for the prescription form
 * (GET ?q=), or the whole base to search in the browser (GET ?all=1). Reference data only - no patient data in or out. Not cached.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!canUseMedicines(ctx)) return new Response("Not found", { status: 404 });
  const query = new URL(request.url).searchParams;
  const items = query.has("all") ? await medicineBase(ctx) : await searchMedicines(ctx, query.get("q") ?? "", 30);
  return Response.json({ items }, { headers: { "Cache-Control": "no-store" } });
}
