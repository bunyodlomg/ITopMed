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
  /** The logo's own dark colour ("#rrggbb"): the paper's line, icons and name are set in it. */
  ink: string;
}

/** Papers of a clinic without a (readable) logo: the product's navy. */
export const DEFAULT_INK = "#0b2545";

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
    return { src: `data:image/${jpeg ? "jpeg" : "png"};base64,${data.toString("base64")}`, wordmark: info.width / info.height >= WORDMARK_RATIO, ink: await inkOf(data) };
  } catch (e) {
    // A picture that cannot be read still prints as uploaded, with the name beside it.
    logger.warn("paper_logo.not_trimmed", { reason: e instanceof Error ? e.name : "unknown" });
    return { src: dataUrl, wordmark: false, ink: DEFAULT_INK };
  }
}

const linear = (v: number) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
/** Contrast of a colour with white paper (WCAG). */
const onWhite = ([r, g, b]: number[]) => 1.05 / (0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!) + 0.05);

/**
 * The darkest of the colours that make up a real part of the drawing (a red heart with navy
 * letters gives navy). A logo of light colours only gives its main colour, darkened until text in it reads.
 */
async function inkOf(image: Buffer): Promise<string> {
  const { default: sharp } = await import("sharp");
  const data = await sharp(image).resize(160, 160, { fit: "inside", withoutEnlargement: true }).toColourspace("srgb").ensureAlpha().raw().toBuffer();
  // Twelve hues and one group for greys and black; paper white and soft edges are left out.
  const groups = Array.from({ length: 13 }, () => [] as number[][]);
  let drawn = 0;
  for (let i = 0; i < data.length; i += 4) {
    const [r, g, b] = [data[i]!, data[i + 1]!, data[i + 2]!];
    if (data[i + 3]! < 200 || onWhite([r, g, b]) < 1.25) continue;
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    const hue = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    groups[d < 24 ? 12 : Math.round(hue * 2) % 12]!.push([r, g, b]);
    drawn++;
  }
  const parts = groups
    .filter((g) => g.length > 0 && g.length >= drawn * 0.08)
    .map((g) => {
      // The darker half: the lighter one is mostly edges blended with the white ground.
      const core = g.sort((a, b) => onWhite(b) - onWhite(a)).slice(0, Math.ceil(g.length / 2));
      return { n: g.length, rgb: [0, 1, 2].map((c) => core.reduce((sum, px) => sum + px[c]!, 0) / core.length) };
    });
  if (!parts.length) return DEFAULT_INK;
  const readable = parts.filter((p) => onWhite(p.rgb) >= 4.5).sort((a, b) => onWhite(b.rgb) - onWhite(a.rgb))[0];
  let rgb = (readable ?? parts.sort((a, b) => b.n - a.n)[0]!).rgb;
  while (onWhite(rgb) < 4.6) rgb = rgb.map((v) => v * 0.94);
  return `#${rgb.map((v) => Math.floor(v).toString(16).padStart(2, "0")).join("")}`;
}
