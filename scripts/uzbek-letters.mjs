/**
 * Manrope has no Қ қ Ҳ ҳ Ғ ғ, so the browser took them from Arial: on an Uzbek Cyrillic paper they stood
 * out as heavier letters. This draws them from Manrope's own К Х Г (the tail is that of Ц, the bar that of
 * Г) and writes src/app/fonts/uzbek-letters-<weight>.ttf. Run once after a build (it reads Manrope from
 * .next/static/media): node scripts/uzbek-letters.mjs
 */
import fs from "node:fs";
import path from "node:path";
import fontkitModule from "@pdf-lib/fontkit";

const fontkit = fontkitModule.default ?? fontkitModule;
const media = ".next/static/media";
const source = fs
  .readdirSync(media)
  .filter((f) => f.endsWith(".woff2"))
  .map((f) => fs.readFileSync(path.join(media, f)))
  .find((b) => [..."КХГЦкхгц"].every((c) => fontkit.create(b).hasGlyphForCodePoint(c.codePointAt(0))));
if (!source) throw new Error("Manrope's Cyrillic file is not in .next/static/media: run the build first");

const base = fontkit.create(source);
const Stream = base.stream.constructor;
const Font = base.constructor;

/** The letter's outline at one weight: contours of [x, y, onCurve]. */
function outline(vary, id) {
  const data = base.getGlyph(id)._decode();
  if (data.components) return data.components.flatMap((c) => outline(vary, c.glyphID).map((k) => k.map(([x, y, on]) => [x + c.dx, y + c.dy, on])));
  const Point = data.points[0].constructor;
  const points = data.points.map((p) => new Point(p.onCurve, p.endContour, p.x, p.y));
  for (const x of [0, base.hmtx.metrics.get(id).advance, 0, 0]) points.push(new Point(false, true, x, 0));
  vary.transformPoints(id, points);
  const contours = [[]];
  for (const p of points.slice(0, -4)) {
    contours.at(-1).push([Math.round(p.x), Math.round(p.y), p.onCurve]);
    if (p.endContour) contours.push([]);
  }
  return contours.filter((c) => c.length);
}

const rect = (l, b, r, t) => [[l, b], [l, t], [r, t], [r, b]].map(([x, y]) => [Math.round(x), Math.round(y), true]);
const xs = (contours) => contours.flat().map((p) => p[0]);

function letters(weight) {
  const vary = new Font(new Stream(source), [weight])._variationProcessor;
  const get = (c) => outline(vary, base.glyphForCodePoint(c.codePointAt(0)).id);
  const tailed = (letter, ts) => {
    // The tail of Ц: its lowest edge, its width, and how high it joins the letter.
    const p = get(ts)[0];
    const bottom = Math.min(...p.map((q) => q[1]));
    const low = p.filter((q) => q[1] === bottom).map((q) => q[0]);
    const width = Math.max(...low) - Math.min(...low);
    const top = Math.max(...p.filter((q) => q[0] === Math.max(...low)).map((q) => q[1]));
    const body = get(letter);
    const right = Math.max(...xs(body)) + width * 0.3;
    return { contours: [...body, rect(right - width, bottom, right, top)], advance: Math.round(right + 20) };
  };
  const barred = (letter) => {
    const p = get(letter)[0];
    const x = [...new Set(p.map((q) => q[0]))].sort((a, b) => a - b);
    const y = [...new Set(p.map((q) => q[1]))].sort((a, b) => a - b);
    const height = y.at(-1);
    const thick = (height - y.at(-2)) * 0.92;
    const stem = p.filter((q) => q[1] === 0).map((q) => q[0]);
    const shift = 90;
    const bar = rect(shift - 70 + x[0] - 60, height * 0.47 - thick / 2, shift + Math.max(...stem) + height * 0.27, height * 0.47 + thick / 2);
    return { contours: [p.map(([a, b, on]) => [a + shift, b, on]), bar], advance: Math.round(x.at(-1) + shift + 50) };
  };
  return [["Ғ", barred("Г")], ["ғ", barred("г")], ["Қ", tailed("К", "Ц")], ["қ", tailed("к", "ц")], ["Ҳ", tailed("Х", "Ц")], ["ҳ", tailed("х", "ц")]];
}

// ── A minimal TrueType file ──
const u16 = (...n) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff); return b; }));
const u32 = (...n) => Buffer.concat(n.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; }));
const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]);
const bounds = (contours) => {
  const p = contours.flat();
  return [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))];
};

function glyph(contours) {
  const p = contours.flat();
  let end = -1;
  const delta = (axis) => u16(...p.map((q, i) => q[axis] - (i ? p[i - 1][axis] : 0)));
  // Flag 1: on the curve; 64: the outlines overlap.
  return pad(Buffer.concat([u16(contours.length, ...bounds(contours)), u16(...contours.map((c) => (end += c.length))), u16(0), Buffer.from(p.map((q, i) => (q[2] ? 1 : 0) | (i ? 0 : 64))), delta(0), delta(1)]));
}

function ttf(weight, list) {
  const { ascent, descent, unitsPerEm } = base;
  const glyphs = [Buffer.alloc(0), ...list.map(([, g]) => glyph(g.contours))];
  const box = bounds(list.flatMap(([, g]) => g.contours));
  let at = 0;
  const loca = u32(0, ...glyphs.map((g) => (at += g.length)));
  const codes = list.map(([c], i) => [c.codePointAt(0), i + 1]).sort((a, b) => a[0] - b[0]);
  const n = codes.length + 1;
  const range = 2 * 2 ** Math.floor(Math.log2(n));
  const sub = u16(4, 16 + 8 * n, 0, 2 * n, range, Math.log2(range / 2), 2 * n - range, ...codes.map((c) => c[0]), 0xffff, 0, ...codes.map((c) => c[0]), 0xffff, ...codes.map(([c, g]) => g - c), 1, ...Array(n).fill(0));
  const strings = [[0, "Copyright 2018 The Manrope Project Authors (https://github.com/sharanda/manrope). Letters derived from it."], [1, `ITop Uzbek Letters ${weight}`], [2, "Regular"], [3, `ITopUzbekLetters-${weight}`], [4, `ITop Uzbek Letters ${weight}`], [5, "Version 1.0"], [6, `ITopUzbekLetters-${weight}`], [13, "SIL Open Font License, Version 1.1"], [14, "https://openfontlicense.org"]].map(([id, s]) => [id, Buffer.from(s, "utf16le").swap16()]);
  let off = 0;
  const name = Buffer.concat([u16(0, strings.length, 6 + 12 * strings.length), ...strings.map(([id, s]) => { const r = u16(3, 1, 0x409, id, s.length, off); off += s.length; return r; }), ...strings.map(([, s]) => s)]);
  const advances = list.map(([, g]) => g.advance);
  const left = list.map(([, g]) => bounds(g.contours)[0]);
  const tables = {
    "OS/2": Buffer.concat([u16(4, Math.round(advances.reduce((a, b) => a + b, 0) / advances.length), weight, 5, 0, 1300, 1200, 0, 150, 1300, 1200, 0, 700, 100, 500, 0), Buffer.alloc(10), u32(0x200, 0, 0, 0), Buffer.from("ITOP"), u16(0x40, codes[0][0], codes.at(-1)[0], ascent, descent, 0, ascent, -descent), u32(4, 0), u16(1080, 1440, 0, 32, 1)]),
    cmap: Buffer.concat([u16(0, 1, 3, 1), u32(12), sub]),
    glyf: Buffer.concat(glyphs),
    head: Buffer.concat([u32(0x10000, 0x10000, 0, 0x5f0f3cf5), u16(0b11, unitsPerEm), Buffer.alloc(16), u16(...box, 0, 8, 2, 1, 0)]),
    hhea: Buffer.concat([u32(0x10000), u16(ascent, descent, 0, Math.max(...advances), Math.min(...left), 0, box[2], 1, 0, 0, 0, 0, 0, 0, 0, glyphs.length)]),
    hmtx: u16(1000, 0, ...list.flatMap((_, i) => [advances[i], left[i]])),
    loca,
    maxp: Buffer.concat([u32(0x10000), u16(glyphs.length, Math.max(...list.map(([, g]) => g.contours.flat().length)), Math.max(...list.map(([, g]) => g.contours.length)), 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0)]),
    name,
    post: u32(0x30000, 0, 0, 0, 0, 0, 0, 0),
  };
  const sum = (b) => { const p = pad(b); let s = 0; for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0; return s; };
  const tags = Object.keys(tables);
  const search = 16 * 2 ** Math.floor(Math.log2(tags.length));
  let pos = 12 + 16 * tags.length;
  const directory = Buffer.concat([u32(0x10000), u16(tags.length, search, Math.log2(search / 16), 16 * tags.length - search), ...tags.map((t) => { const r = Buffer.concat([Buffer.from(t), u32(sum(tables[t]), pos, tables[t].length)]); pos += pad(tables[t]).length; return r; })]);
  const headAt = directory.readUInt32BE(12 + 16 * tags.indexOf("head") + 8);
  const file = Buffer.concat([directory, ...tags.map((t) => pad(tables[t]))]);
  file.writeUInt32BE((0xb1b0afba - sum(file)) >>> 0, headAt + 8);
  return file;
}

for (const weight of [400, 500, 600, 700, 800]) {
  const file = ttf(weight, letters(weight));
  fs.writeFileSync(`src/app/fonts/uzbek-letters-${weight}.ttf`, file);
  process.stdout.write(`${weight}: ${file.length} bytes\n`);
}
