import { requireClinic } from "@/server/auth/guards";
import { env } from "@/server/env";
import { DomainError } from "@/server/errors";
import { isSameOriginRequest, requestMeta } from "@/server/http";
import { addPatientFile, canAddPatientFile } from "@/server/patients/files";

/**
 * Adds photos / PDFs to the patient's card (multipart). A route handler, not a
 * server action: a photo may be 10 MB. Same-origin only. Answers with the
 * outcome code, never with anything about the patient.
 */
export async function POST(request: Request, { params }: { params: Promise<{ slug: string; id: string }> }) {
  if (!isSameOriginRequest(request, env().APP_URL)) return new Response("Forbidden", { status: 403 });
  const { slug, id } = await params;
  const ctx = await requireClinic(slug);
  if (!canAddPatientFile(ctx)) return new Response("Not found", { status: 404 });
  const headers = { "Cache-Control": "no-store" };
  try {
    const form = await request.formData();
    const files = form.getAll("file").filter((f): f is File => typeof f === "object" && f !== null && "arrayBuffer" in f && (f as File).size > 0);
    if (!files.length) throw new DomainError("errors.noFile");
    const meta = await requestMeta();
    for (const f of files.slice(0, 10)) await addPatientFile(ctx, id, { kind: String(form.get("kind") ?? "LAB"), title: String(form.get("title") ?? ""), name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) }, meta);
    return Response.json({ ok: true }, { headers });
  } catch (e) {
    if (!(e instanceof DomainError)) throw e;
    return Response.json({ ok: false, error: e.code }, { status: 400, headers });
  }
}
