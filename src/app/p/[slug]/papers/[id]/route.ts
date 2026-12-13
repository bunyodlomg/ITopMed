import { requestMeta } from "@/server/http";
import { myPaperPdf } from "@/server/portal/papers";
import { requirePatient } from "@/server/portal/guards";
import { instantToLocalDate } from "@/server/scheduling/time";

/** The patient's own paper as a PDF, opened in the phone's viewer (print or save from there). */
export async function GET(_: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const p = await requirePatient(slug);
  const paper = await myPaperPdf(p, id, await requestMeta());
  if (!paper) return new Response("Not found", { status: 404 });
  const name = `${paper.kind}-${instantToLocalDate(paper.issuedAt, p.tenant.timezone)}.pdf`;
  return new Response(Buffer.from(paper.pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${name}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
