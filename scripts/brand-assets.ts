/**
 * Builds every brand image from one source logo (the full "heart + name" artwork):
 *   npx tsx scripts/brand-assets.ts <path-to-logo.png>
 * Output (committed):
 *   public/brand/logo.png      full logo, white made transparent, trimmed (headers, sign-in, papers fallback)
 *   public/brand/mark.png      the heart emblem alone, square, transparent (round badges)
 *   public/icons/*.png, src/app/icon.png, src/app/apple-icon.png, public/icons/itopmed.ico (PWA, tabs, desktop app)
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const src = process.argv[2];
if (!src || !fs.existsSync(src)) {
  console.error("Usage: npx tsx scripts/brand-assets.ts <logo.png>");
  process.exit(1);
}
const ROOT = process.cwd();
const out = (...p: string[]) => path.join(ROOT, ...p);
fs.mkdirSync(out("public", "brand"), { recursive: true });

/** Near-white → transparent (soft edge so anti-aliasing stays smooth on any background). */
async function whiteToAlpha(input: ReturnType<typeof sharp>) {
  const { data, info } = await input.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const m = Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
    // 235+ = background, 200..235 = edge ramp
    const a = m >= 238 ? 0 : m <= 200 ? 255 : Math.round(((238 - m) / 38) * 255);
    if (a < 255 && a > 0) {
      // un-premultiply against white so edges don't keep a light halo
      const f = a / 255;
      for (let k = 0; k < 3; k++) data[i + k] = Math.max(0, Math.min(255, Math.round((data[i + k]! - 255 * (1 - f)) / f)));
    }
    data[i + 3] = Math.min(data[i + 3]!, a);
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } });
}

async function main() {
  const meta = await sharp(src).metadata();
  const W = meta.width!;
  const H = meta.height!;

  // Full logo
  const full = await (await whiteToAlpha(sharp(src))).png().toBuffer();
  const logo = await sharp(full).trim({ threshold: 1 }).resize({ width: 1200, withoutEnlargement: true }).png({ compressionLevel: 9 }).toBuffer();
  fs.writeFileSync(out("public", "brand", "logo.png"), logo);

  // Heart emblem: the left ~42% of the artwork (the heart ends before the lettering).
  // The pulse line runs to ~0.42 W; the "M" of the second word starts at ~0.385 W below ~0.49 H: clear that block.
  const heartW = Math.round(W * 0.425);
  const { data: hd, info: hi } = await sharp(full).extract({ left: 0, top: 0, width: heartW, height: H }).raw().toBuffer({ resolveWithObject: true });
  const cutX = Math.round(W * 0.37);
  const cutY = Math.round(H * 0.49);
  for (let y = cutY; y < hi.height; y++) for (let x = cutX; x < hi.width; x++) hd[(y * hi.width + x) * 4 + 3] = 0;
  const heart = await sharp(hd, { raw: { width: hi.width, height: hi.height, channels: 4 } }).png().toBuffer();
  const heartTrim = await sharp(heart).trim({ threshold: 1 }).png().toBuffer();
  const hm = await sharp(heartTrim).metadata();
  const side = Math.max(hm.width!, hm.height!);
  const mark = await sharp({ create: { width: side, height: side, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: heartTrim, gravity: "center" }])
    .png()
    .toBuffer();
  fs.writeFileSync(out("public", "brand", "mark.png"), await sharp(mark).resize(512, 512).png({ compressionLevel: 9 }).toBuffer());
  // The clinic's own letterhead / header logo in its deploy spec (must stay under LOGO_MAX_BYTES = 300 KB).
  fs.writeFileSync(out("scripts", "deploy", "clinics", "farhod-medservis-logo.png"), await sharp(mark).resize(360, 360).png({ compressionLevel: 9, palette: true, quality: 90 }).toBuffer());

  /** The emblem centred on white; `inset` = share of the side taken by the emblem; radius as share of side. */
  async function icon(size: number, inset: number, radius: number) {
    const inner = Math.round(size * inset);
    const emblem = await sharp(mark).resize(inner, inner).png().toBuffer();
    const r = Math.round(size * radius);
    const bg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="#ffffff"/></svg>`);
    return sharp(bg).composite([{ input: emblem, gravity: "center" }]).png({ compressionLevel: 9 }).toBuffer();
  }

  const files: [string[], Buffer][] = [
    [["public", "icons", "icon-192.png"], await icon(192, 0.8, 0.22)],
    [["public", "icons", "icon-512.png"], await icon(512, 0.8, 0.22)],
    // maskable: full bleed, emblem inside the 80% safe circle
    [["public", "icons", "maskable-192.png"], await icon(192, 0.62, 0)],
    [["public", "icons", "maskable-512.png"], await icon(512, 0.62, 0)],
    [["public", "icons", "apple-touch-icon.png"], await icon(180, 0.72, 0)],
    [["public", "icons", "favicon-32.png"], await icon(32, 0.92, 0.2)],
    [["src", "app", "icon.png"], await icon(32, 0.92, 0.2)],
    [["src", "app", "apple-icon.png"], await icon(180, 0.72, 0)],
  ];
  for (const [p, buf] of files) fs.writeFileSync(out(...p), buf);

  // SVG wrappers (manifest "any" size): embed the 512 PNG.
  const b64 = (await icon(512, 0.8, 0.22)).toString("base64");
  const svg = (b: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><image href="data:image/png;base64,${b}" width="512" height="512"/></svg>\n`;
  fs.writeFileSync(out("public", "icons", "icon.svg"), svg(b64));
  fs.writeFileSync(out("public", "icons", "maskable.svg"), svg((await icon(512, 0.62, 0)).toString("base64")));

  // Windows .ico (PNG-compressed entries 16..256) for the desktop app and its shortcut.
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = await Promise.all(sizes.map((s) => icon(s, s <= 32 ? 0.96 : 0.86, 0.18)));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    header[e] = s >= 256 ? 0 : s;
    header[e + 1] = s >= 256 ? 0 : s;
    header.writeUInt16LE(1, e + 4);
    header.writeUInt16LE(32, e + 6);
    header.writeUInt32LE(pngs[i]!.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += pngs[i]!.length;
  });
  fs.writeFileSync(out("public", "icons", "itopmed.ico"), Buffer.concat([header, ...pngs]));

  console.log(`Brand assets written (logo ${W}×${H} → public/brand, public/icons, src/app)`);
}

void main();
