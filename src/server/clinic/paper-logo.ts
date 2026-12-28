import "server-only";
import { createHash } from "node:crypto";
import { logger } from "../logger";

/**
 * The clinic's logo as it stands on papers: the empty margins around the drawing are cut off
 * (a logo saved on a large white canvas would print tiny), and a wide one is recognised as a
 * wordmark - a logo that already says the clinic's name, so the paper does not repeat it.
 */
export interface PaperLogo {
  src: string;
  wordmark: boolean;
}

/** From this width : height on, the drawing holds the name, not only an emblem. */
export const WORDMARK_RATIO = 1.8;
const MAX_PIXELS = 40_000_000;
const KEEP = 100;
const cache = new Map<string, PaperLogo>();

export async function paperLogo(dataUrl: string | null): Promise<PaperLogo | null> {
  if (!dataUrl) return null;
  const key = createHash("sha256").update(dataUrl).digest("base64");
  const known = cache.get(key);
  if (known) return known;
  const made = await cutMargins(dataUrl);
  if (cache.size >= KEEP) cache.delete(cache.keys().next().value!);
  cache.set(key, made);
  return made;
}

async function cutMargins(dataUrl: string): Promise<PaperLogo> {
  try {
    const { default: sharp } = await import("sharp");
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
    // The threshold also takes the faint noise a JPEG leaves on its white ground.
    const cut = sharp(bytes, { limitInputPixels: MAX_PIXELS }).trim({ threshold: 25 });
    const jpeg = dataUrl.startsWith("data:image/jpeg");
    // WebP becomes PNG: PDF and Word files cannot hold WebP.
    const { data, info } = await (jpeg ? cut.jpeg({ quality: 93, chromaSubsampling: "4:4:4" }) : cut.png()).toBuffer({ resolveWithObject: true });
    return { src: `data:image/${jpeg ? "jpeg" : "png"};base64,${data.toString("base64")}`, wordmark: info.width / info.height >= WORDMARK_RATIO };
  } catch (e) {
    // A picture that cannot be read still prints as uploaded, with the name beside it.
    logger.warn("paper_logo.not_trimmed", { reason: e instanceof Error ? e.name : "unknown" });
    return { src: dataUrl, wordmark: false };
  }
}
