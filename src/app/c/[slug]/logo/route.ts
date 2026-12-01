import { requireClinic } from "@/server/auth/guards";
import { clinicLogo } from "@/server/clinic/branding";

/** ITop Med's own mark, for clinics without a logo. */
const MARK = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="12" fill="#2456d8"/><path d="M12 6.5v11M6.5 12h11" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/></svg>`;

/**
 * The clinic's logo for the app header and the browser tab (members only; cached
 * for an hour in the browser so it is not sent with every page).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const logo = await clinicLogo(ctx);
  const headers = { "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" };
  if (!logo) return new Response(MARK, { headers: { ...headers, "Content-Type": "image/svg+xml" } });
  return new Response(new Uint8Array(logo.bytes), { headers: { ...headers, "Content-Type": logo.mime } });
}
