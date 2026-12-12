import { requireClinic } from "@/server/auth/guards";
import { DomainError } from "@/server/errors";
import { requestMeta } from "@/server/http";
import { getPatientFile } from "@/server/patients/files";

/** Shows a photo / PDF of the patient's card. Never cached; the type comes from the stored (sniffed) value. */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string; fileId: string }> }) {
  const { slug, fileId } = await params;
  const ctx = await requireClinic(slug);
  try {
    const f = await getPatientFile(ctx, fileId, await requestMeta());
    return new Response(Buffer.from(f.content), {
      headers: {
        "Content-Type": f.mimeType,
        "Content-Disposition": `inline; filename="${fileId}.${f.mimeType === "application/pdf" ? "pdf" : f.mimeType.split("/")[1]}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; plugin-types application/pdf",
      },
    });
  } catch (e) {
    if (e instanceof DomainError) return new Response("Not found", { status: 404 });
    throw e;
  }
}
