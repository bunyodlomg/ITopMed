import { requireClinic } from "@/server/auth/guards";
import { clinicLogo } from "@/server/clinic/branding";

/**
 * The clinic's logo for the app header and the browser tab (members only; cached
 * for an hour in the browser so it is not sent with every page).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const logo = await clinicLogo(ctx);
  const headers = { "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" };
  // No logo of its own: the product emblem (a relative redirect works behind every proxy).
  if (!logo) return new Response(null, { status: 302, headers: { Location: "/brand/mark.png?v=3", "Cache-Control": "private, max-age=3600" } });
  return new Response(new Uint8Array(logo.bytes), { headers: { ...headers, "Content-Type": logo.mime } });
}
