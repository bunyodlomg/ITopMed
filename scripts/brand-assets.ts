/**
 * Builds the product's own images (ITop Med: a white cross on a blue square) from the drawing below:
 *   npm run brand:assets
 * Output (committed):
 *   public/brand/mark.png      the emblem, transparent corners (app chrome, a clinic without its own logo)
 *   public/icons/*, src/app/icon.png, src/app/apple-icon.png, public/icons/itopmed.ico (PWA, tabs, desktop app)
 *
 * A clinic's logo never belongs here: it is stored with that clinic (Settings → letterhead, or `logoFile`
 * in its deploy spec) and is shown only inside that clinic. tests/brand.test.ts checks it.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const out = (...p: string[]) => path.join(process.cwd(), ...p);

/** `radius` = corner radius as a share of the side; a maskable icon is full bleed with the cross in the safe zone. */
function emblem(radius: number, maskable = false): string {
  const cross = maskable ? `M256 176v160M176 256h160" stroke="#fff" stroke-width="44"` : `M256 136v240M136 256h240" stroke="#fff" stroke-width="56"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b8cff"/><stop offset="1" stop-color="#0a55c4"/></linearGradient></defs><rect width="512" height="512" rx="${Math.round(512 * radius)}" fill="url(#g)"/><path d="${cross} stroke-linecap="round"/></svg>\n`;
}
const png = (size: number, radius: number, maskable = false) =>
  sharp(Buffer.from(emblem(radius, maskable)), { density: 72 * Math.max(1, size / 512) * 2 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

async function main() {
  fs.mkdirSync(out("public", "brand"), { recursive: true });
  const files: [string[], Buffer][] = [
    [["public", "brand", "mark.png"], await png(512, 0.22)],
    [["public", "icons", "icon-192.png"], await png(192, 0.22)],
    [["public", "icons", "icon-512.png"], await png(512, 0.22)],
    [["public", "icons", "maskable-192.png"], await png(192, 0, true)],
    [["public", "icons", "maskable-512.png"], await png(512, 0, true)],
    // iOS ignores transparency and applies its own rounding: a full-bleed square.
    [["public", "icons", "apple-touch-icon.png"], await png(180, 0, true)],
    [["public", "icons", "favicon-32.png"], await png(32, 0.2)],
    [["src", "app", "icon.png"], await png(32, 0.2)],
    [["src", "app", "apple-icon.png"], await png(180, 0, true)],
  ];
  for (const [p, buf] of files) fs.writeFileSync(out(...p), buf);
  fs.writeFileSync(out("public", "icons", "icon.svg"), emblem(0.22));
  fs.writeFileSync(out("public", "icons", "maskable.svg"), emblem(0, true));

  // Windows .ico (PNG-compressed entries 16..256) for the desktop app and its shortcut.
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = await Promise.all(sizes.map((s) => png(s, 0.2)));
  const header = Buffer.alloc(6 + 16 * sizes.length);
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
  console.log("Brand assets written (public/brand, public/icons, src/app)");
}

void main();
