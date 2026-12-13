import { requireClinic } from "@/server/auth/guards";
import { env } from "@/server/env";
import { DomainError } from "@/server/errors";
import { isSameOriginRequest, requestMeta } from "@/server/http";
import { IMPORT_MAX_BYTES, importWordPaper } from "@/server/import/word";

/**
 * One Word paper (.docx) into a patient's history (multipart, one file per request so a folder of
 * hundreds goes through one by one with progress). A route handler, not a server action: a .docx
 * with pictures may be several MB. Same-origin only. Answers with the outcome and the patient id.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  if (!isSameOriginRequest(request, env().APP_URL)) return new Response("Forbidden", { status: 403 });
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("emr.write")) return new Response("Not found", { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  try {
    const form = await request.formData();
    const file = form.get("file");
    if (!(typeof file === "object" && file !== null && "arrayBuffer" in file)) throw new DomainError("errors.noFile");
    if (file.size > IMPORT_MAX_BYTES) return Response.json({ status: "tooLarge" }, { headers });
    const patientId = String(form.get("patientId") ?? "");
    const lastModified = Number(form.get("lastModified") ?? 0);
    const outcome = await importWordPaper(
      ctx,
      { name: file.name || "paper.docx", lastModified: lastModified > 0 ? Math.floor(lastModified) : undefined, patientId: patientId || undefined, createMissing: form.get("createMissing") === "1" },
      new Uint8Array(await file.arrayBuffer()),
      await requestMeta(),
    );
    return Response.json(outcome, { headers });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    return Response.json({ status: "error", error: e.code }, { status: 400, headers });
  }
}
