import { requireClinic } from "@/server/auth/guards";
import { env } from "@/server/env";
import { DomainError } from "@/server/errors";
import { isSameOriginRequest, requestMeta } from "@/server/http";
import { importPaperBatch, readBatch } from "@/server/import/word";

/**
 * One batch of a doctor's Word archive into patients' histories: gzipped JSON with the papers' text,
 * read on the doctor's computer (src/lib/paper-archive.ts, src/components/archive-import.tsx).
 * Same-origin only; answers with one outcome per paper, in order.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!isSameOriginRequest(request, env().APP_URL)) return new Response("Forbidden", { status: 403 });
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("emr.write")) return new Response("Not found", { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  try {
    const outcomes = await importPaperBatch(ctx, readBatch(new Uint8Array(await request.arrayBuffer())), await requestMeta());
    return Response.json({ outcomes }, { headers });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    return Response.json({ error: e.code }, { status: 400, headers });
  }
}
