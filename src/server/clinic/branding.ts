import "server-only";
import QRCode from "qrcode";
import { cache } from "react";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { DomainError } from "../errors";
import { auditClinic, inClinic, requirePermission } from "./context";
import { DEFAULT_INK, paperLogo } from "./paper-logo";

export interface Letterhead {
  name: string;
  legalName: string | null;
  address: string | null;
  phone: string | null;
  taxId: string | null;
  /** The logo with its empty margins cut off. */
  logo: string | null;
  /** The logo itself says the clinic's name: papers do not write it again. */
  wordmark: boolean;
  /** Colour of the paper's line, icons and name, taken from the logo ("#rrggbb"). */
  ink: string;
  license: string | null;
  /** Map link and its QR code (data URL) for the letterhead. */
  locationUrl: string | null;
  locationQr: string | null;
  /** The clinic's public Telegram channel and its QR code (visit paper's foot). */
  channelUrl: string | null;
  channelQr: string | null;
}

const qr = (url: string, width = 120) => QRCode.toDataURL(url, { margin: 1, width, errorCorrectionLevel: "M" });

/** The clinic's letterhead for printed documents, receipts and tickets (no clinical data). */
export async function getLetterhead(ctx: ClinicContext): Promise<Letterhead> {
  const t = await inClinic(ctx, (tx) =>
    tx.tenant.findUniqueOrThrow({
      where: { id: ctx.tenant.id },
      select: { name: true, legalName: true, address: true, contactPhone: true, taxId: true, logoDataUrl: true, licenseText: true, locationUrl: true, telegramChannelUrl: true },
    }),
  );
  const [logo, locationQr, channelQr] = await Promise.all([paperLogo(t.logoDataUrl), t.locationUrl ? qr(t.locationUrl) : null, t.telegramChannelUrl ? qr(t.telegramChannelUrl) : null]);
  return {
    name: t.name,
    legalName: t.legalName,
    address: t.address,
    phone: t.contactPhone,
    taxId: t.taxId,
    logo: logo?.src ?? null,
    wordmark: logo?.wordmark ?? false,
    ink: logo?.ink ?? DEFAULT_INK,
    license: t.licenseText,
    locationUrl: t.locationUrl,
    locationQr,
    channelUrl: t.telegramChannelUrl,
    channelQr,
  };
}

/**
 * Where the patient finds all their papers (the portal's "My papers", after signing in), as a
 * link and a QR code for the paper: only when the clinic has the patient portal. The address holds
 * nothing about the patient.
 */
export async function portalPapersQr(ctx: ClinicContext, appUrl: string): Promise<{ url: string; qr: string } | null> {
  if (!ctx.modules.has("patient_portal")) return null;
  // Through sign-in: a signed-in patient goes straight on to the papers.
  const url = `${appUrl.replace(/\/$/, "")}/p/${ctx.tenant.slug}/login?then=papers`;
  return { url, qr: await qr(url, 132) };
}

export const LOGO_MAX_BYTES = 300 * 1024;
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

const locationUrl = z
  .string()
  .trim()
  .max(500, "validation.tooLong")
  .refine((v) => {
    if (v === "") return true;
    try {
      return new URL(v).protocol === "https:";
    } catch {
      return false;
    }
  }, "validation.httpsUrl")
  .default("");
/** A public Telegram channel or group link: https://t.me/name (t.me/name and @name are completed). */
const channelUrl = z
  .string()
  .trim()
  .max(200, "validation.tooLong")
  .transform((v) => (v === "" ? "" : v.startsWith("@") ? `https://t.me/${v.slice(1)}` : /^t\.me\//i.test(v) ? `https://${v}` : v.replace(/^http:\/\//i, "https://")))
  .refine((v) => v === "" || /^https:\/\/t\.me\/[A-Za-z0-9_+/-]+$/.test(v), "validation.telegramChannel")
  .default("");
const letterheadSchema = z.object({
  licenseText: z.string().trim().max(300, "validation.tooLong").default(""),
  locationUrl,
  channelUrl,
  removeLogo: z.preprocess((v) => v === "on" || v === true, z.boolean()).default(false),
});

/** Logo is checked by its real bytes (PNG/JPEG/WebP signature), not only by the name or the browser's claim. */
function sniff(b: Buffer): string | null {
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function saveLetterhead(ctx: ClinicContext, raw: { licenseText?: unknown; locationUrl?: unknown; channelUrl?: unknown; removeLogo?: unknown; logo?: File | null }, meta: RequestMeta) {
  requirePermission(ctx, "clinic.settings.manage");
  const input = letterheadSchema.parse({ licenseText: raw.licenseText ?? "", locationUrl: raw.locationUrl ?? "", channelUrl: raw.channelUrl ?? "", removeLogo: raw.removeLogo });
  let logo: string | null | undefined; // undefined = keep
  if (input.removeLogo) logo = null;
  else if (raw.logo && raw.logo.size > 0) {
    if (raw.logo.size > LOGO_MAX_BYTES) throw new DomainError("errors.logoTooLarge");
    const bytes = Buffer.from(await raw.logo.arrayBuffer());
    const type = sniff(bytes);
    if (!type || !LOGO_TYPES.has(type)) throw new DomainError("errors.logoType");
    logo = `data:${type};base64,${bytes.toString("base64")}`;
  }
  await inClinic(ctx, async (tx) => {
    await tx.tenant.update({ where: { id: ctx.tenant.id }, data: { licenseText: input.licenseText || null, locationUrl: input.locationUrl || null, telegramChannelUrl: input.channelUrl || null, ...(logo !== undefined ? { logoDataUrl: logo } : {}) } });
    await auditClinic(tx, ctx, meta, { action: "clinic.letterhead_updated", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { logo: logo === undefined ? "kept" : logo === null ? "removed" : "uploaded" } });
  });
}

/**
 * Address of the clinic's logo for the app header and the browser tab. It carries a
 * version (the clinic record's last change), so a new logo shows at once instead of the
 * copy the browser and the service worker keep for an hour.
 */
export const clinicLogoUrl = cache(async (ctx: ClinicContext): Promise<string> => {
  const t = await inClinic(ctx, (tx) => tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenant.id }, select: { updatedAt: true } }));
  return `/c/${ctx.tenant.slug}/logo?v=${t.updatedAt.getTime().toString(36)}`;
});

/** Has the clinic a logo of its own? Without one its name stands beside the product emblem. */
export const clinicHasLogo = cache(async (ctx: ClinicContext): Promise<boolean> => (await inClinic(ctx, (tx) => tx.tenant.count({ where: { id: ctx.tenant.id, logoDataUrl: { not: null } } }))) > 0);

/** The clinic's logo as bytes (for the cached /c/<slug>/logo image), or null when it has none. */
export async function clinicLogo(ctx: ClinicContext): Promise<{ mime: string; bytes: Buffer } | null> {
  const t = await inClinic(ctx, (tx) => tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenant.id }, select: { logoDataUrl: true } }));
  const m = t.logoDataUrl ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(t.logoDataUrl) : null;
  return m ? { mime: m[1]!, bytes: Buffer.from(m[2]!, "base64") } : null;
}
