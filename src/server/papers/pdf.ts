import fs from "node:fs/promises";
import path from "node:path";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { printedQuotes } from "@/lib/quotes";
import type { Paper, PaperImage } from "./paper";

/**
 * A paper as an A4 PDF: the clinic letterhead, the title, then the blocks,
 * with page breaks and page numbers. Noto Sans (SIL OFL, public/fonts) covers
 * Uzbek Latin and Cyrillic and Russian; a character the font lacks is replaced,
 * never dropped silently.
 */

const A4 = { w: 595.28, h: 841.89 };
const M = { x: 50, top: 48, bottom: 56 };
const WIDTH = A4.w - 2 * M.x;
const INK = rgb(0.1, 0.12, 0.14);
const MUTED = rgb(0.38, 0.4, 0.44);
/** "#rrggbb" of the clinic's logo; navy without one. */
const inkColor = (hex = "#0b2545") => {
  const part = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return rgb(part(1), part(3), part(5));
};
const RULE = rgb(0.8, 0.82, 0.85);
const HIGHLIGHT = rgb(1, 0.95, 0.78);
const HIGHLIGHT_BAR = rgb(0.85, 0.55, 0.05);

let fontCache: Promise<{ regular: Uint8Array; bold: Uint8Array }> | null = null;
function fontBytes() {
  const dir = path.join(process.cwd(), "public", "fonts");
  fontCache ??= Promise.all([fs.readFile(path.join(dir, "NotoSans-Regular.ttf")), fs.readFile(path.join(dir, "NotoSans-Bold.ttf"))]).then(([regular, bold]) => ({ regular, bold }));
  return fontCache;
}

/** Characters the font may lack, with readable stand-ins. */
const FALLBACK: Record<string, string> = { "↑": "(+)", "↓": "(-)", "✓": "+", "№": "No.", "≥": ">=", "≤": "<=", "\t": "    " };

type Run = { text: string; bold?: boolean };
type Word = { text: string; font: PDFFont; width: number; space: boolean };

export async function renderPdf(paper: Paper): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const bytes = await fontBytes();
  // The whole font, not a subset: fontkit's subsetting of Noto Sans drops most glyphs (letters and
  // digits vanish in every PDF viewer). About 0.6 MB per file, every letter right.
  const regular = await doc.embedFont(bytes.regular, { subset: false });
  const bold = await doc.embedFont(bytes.bold, { subset: false });
  const glyphs = new Set(regular.getCharacterSet());
  doc.setTitle(paper.title);
  doc.setCreator("ITop Med");
  doc.setProducer("ITop Med");

  const clean = (s: string) =>
    [...s.replace(/\r/g, "")]
      .map((ch) => (ch === "\n" || glyphs.has(ch.codePointAt(0)!) ? ch : (FALLBACK[ch] ?? "?")))
      .join("");

  let page: PDFPage = doc.addPage([A4.w, A4.h]);
  let y = A4.h - M.top;
  const newPage = () => {
    page = doc.addPage([A4.w, A4.h]);
    y = A4.h - M.top;
  };
  const need = (h: number) => {
    if (y - h < M.bottom) newPage();
  };

  /** Splits runs into words (with their font and width) and lays them out in lines no wider than `width`. */
  const layout = (runs: Run[], size: number, width: number): Word[][] => {
    const lines: Word[][] = [[]];
    let lineW = 0;
    const push = (w: Word) => {
      const line = lines[lines.length - 1]!;
      const gap = line.length && w.space ? regular.widthOfTextAtSize(" ", size) : 0;
      if (line.length && lineW + gap + w.width > width) {
        lines.push([{ ...w, space: false }]);
        lineW = w.width;
      } else {
        line.push(line.length ? w : { ...w, space: false });
        lineW += (line.length > 1 ? gap : 0) + w.width;
      }
    };
    let spaceBefore = false;
    for (const run of runs) {
      const font = run.bold ? bold : regular;
      clean(run.text)
        .split("\n")
        .forEach((para, pi) => {
          if (pi > 0) {
            lines.push([]);
            lineW = 0;
            spaceBefore = false;
          }
          const parts = para.split(/( +)/);
          for (const part of parts) {
            if (!part) continue;
            if (/^ +$/.test(part)) {
              spaceBefore = true;
              continue;
            }
            // A word longer than the line is cut into pieces that fit.
            let rest = part;
            while (rest) {
              let take = rest.length;
              while (take > 1 && font.widthOfTextAtSize(rest.slice(0, take), size) > width) take--;
              const text = rest.slice(0, take);
              push({ text, font, width: font.widthOfTextAtSize(text, size), space: spaceBefore });
              spaceBefore = false;
              rest = rest.slice(take);
            }
          }
        });
    }
    return lines;
  };

  const lineWidth = (line: Word[], size: number) => line.reduce((s, w, i) => s + w.width + (i && w.space ? regular.widthOfTextAtSize(" ", size) : 0), 0);

  /** Draws rich text from the cursor down; returns nothing, moves the cursor. */
  const rich = (runs: Run[], o: { size?: number; x?: number; width?: number; color?: ReturnType<typeof rgb>; align?: "left" | "center"; leading?: number } = {}) => {
    const size = o.size ?? 10.5;
    const x0 = o.x ?? M.x;
    const width = o.width ?? WIDTH;
    const leading = o.leading ?? size * 1.38;
    for (const line of layout(runs, size, width)) {
      need(leading);
      let x = o.align === "center" ? x0 + (width - lineWidth(line, size)) / 2 : x0;
      for (const [i, w] of line.entries()) {
        if (i && w.space) x += regular.widthOfTextAtSize(" ", size);
        page.drawText(w.text, { x, y: y - size, size, font: w.font, color: o.color ?? INK });
        x += w.width;
      }
      y -= leading;
    }
  };

  const rule = (color = RULE, thickness = 0.6) => {
    page.drawLine({ start: { x: M.x, y }, end: { x: M.x + WIDTH, y }, thickness, color });
  };

  const embed = async (img: PaperImage): Promise<PDFImage | null> => {
    try {
      return img.mime === "image/png" ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);
    } catch {
      return null; // a damaged picture does not stop the paper
    }
  };

  // ── Letterhead ──
  const logo = paper.head.logo ? await embed(paper.head.logo) : null;
  const headTop = y;
  const ink = inkColor(paper.head.ink);
  let textX = M.x;
  let textW = WIDTH;
  const align = logo ? "left" : "center";
  let logoH = 0;
  const gap = 24;
  const wordmark = Boolean(logo && paper.head.wordmark);
  // A wordmark with a legal entity: logo at the left, the legal entity large beside it on one line, the small lines in one strip under the line.
  const legal = wordmark && paper.head.lines.length ? paper.head.name : null;
  if (logo && legal) {
    const midX = WIDTH * 0.33 + 12;
    const midW = WIDTH - midX;
    const s = Math.min((WIDTH * 0.33) / logo.width, 96 / logo.height);
    logoH = logo.height * s;
    // As large as fits on one line; only a long name goes on more (no word cut, at most three lines).
    const runs = [{ text: printedQuotes(legal), bold: true }];
    const longest = Math.max(...clean(printedQuotes(legal)).split(/\s+/).map((w) => bold.widthOfTextAtSize(w, 1)));
    let size = 27;
    while (size > 14 && layout(runs, size, midW).length > 1) size -= 0.5;
    while (size > 9 && (longest * size > midW || layout(runs, size, midW).length > 3)) size -= 0.5;
    const leading = size * 1.2;
    const h = layout(runs, size, midW).length * leading;
    const rowH = Math.max(logoH, h);
    page.drawImage(logo, { x: M.x, y: headTop - (rowH + logoH) / 2, width: logo.width * s, height: logoH });
    y = headTop - (rowH - h) / 2;
    rich(runs, { size, x: M.x + midX, width: midW, color: ink, align: "center", leading });
    y = Math.min(y, headTop - rowH) - 8;
    rule(ink, 1.5);
    y -= 5;
    // One row from edge to edge; lines that do not fit beside each other go on the next row.
    const small = 8;
    const rows: { text: string; width: number }[][] = [[]];
    for (const text of paper.head.lines.map(printedQuotes)) {
      const item = { text, width: regular.widthOfTextAtSize(clean(text).replace(/\n/g, " "), small) };
      const row = rows[rows.length - 1]!;
      if (row.length && [...row, item].reduce((w, i) => w + i.width, row.length * 12) > WIDTH) rows.push([item]);
      else row.push(item);
    }
    for (const row of rows) {
      const top = y;
      const space = row.length > 1 ? (WIDTH - row.reduce((w, i) => w + i.width, 0)) / (row.length - 1) : 0;
      let x = M.x;
      for (const item of row) {
        y = top;
        // A hair wider than measured, so rounding never breaks a line that fits.
        rich([{ text: item.text }], { size: small, x, width: row.length > 1 ? item.width + 1 : WIDTH, color: MUTED, leading: 11.5 });
        x += item.width + space;
      }
    }
    y -= 4;
    rule();
    y -= 14;
  } else {
    if (logo) {
      // A wordmark stands a third of the sheet wide; an emblem keeps to a square.
      const s = wordmark ? Math.min(A4.w / 3 / logo.width, 96 / logo.height) : Math.min(68 / logo.height, 110 / logo.width);
      logoH = logo.height * s;
      page.drawImage(logo, { x: M.x, y: headTop - logoH, width: logo.width * s, height: logoH });
      textX = M.x + logo.width * s + gap;
      textW = M.x + WIDTH - textX;
    }
    const name = paper.head.name;
    const nameSize = wordmark ? 11.5 : 14;
    if (logo) {
      // The text stands level with the middle of the logo.
      const nameH = name ? layout([{ text: name.toUpperCase(), bold: true }], nameSize, textW).length * nameSize * 1.38 : 0;
      const linesH = paper.head.lines.reduce((h, l) => h + layout([{ text: l }], 9, textW).length * 12.5, 0);
      y -= Math.max(0, (logoH - nameH - linesH) / 2);
    }
    const textTop = y;
    if (name) rich([{ text: name.toUpperCase(), bold: true }], { size: nameSize, x: textX, width: textW, color: wordmark ? INK : ink, align });
    for (const l of paper.head.lines) rich([{ text: l }], { size: 9, x: textX, width: textW, color: MUTED, align, leading: 12.5 });
    const textEnd = y;
    if (logo) y = Math.min(y, headTop - logoH);
    // A hairline as tall as the whole head, between the logo and the text.
    if (logo && textEnd < textTop) page.drawLine({ start: { x: textX - 12, y: headTop }, end: { x: textX - 12, y }, thickness: 0.6, color: RULE });
    y -= 11;
    rule(ink, 1.5);
    y -= 16;
  }

  // ── Title ──
  rich([{ text: paper.title.toUpperCase(), bold: true }], { size: 13, align: "center" });
  y -= 6;

  for (const b of paper.blocks) {
    switch (b.t) {
      case "heading":
        y -= 6;
        need(40);
        rich([{ text: b.text, bold: true }], { size: 11.5 });
        y -= 2;
        break;
      case "text":
        rich([{ text: b.text, bold: b.bold }], { size: b.small ? 8.5 : b.lead ? 12 : 10.5, color: b.small ? MUTED : INK });
        y -= 4;
        break;
      case "fields":
        for (const [label, value] of b.rows) rich([{ text: `${label}: `, bold: true }, { text: value }]);
        y -= 4;
        break;
      case "table": {
        const n = b.head.length;
        const full = b.compact ? (WIDTH * 2) / 3 : WIDTH;
        const first = n > 1 ? full * (b.compact ? 0.25 : 0.4) : full;
        const widths = [first, ...Array.from({ length: n - 1 }, () => (full - first) / (n - 1))];
        const row = (cells: string[], o: { bold?: boolean; size: number; color?: ReturnType<typeof rgb> }) => {
          const laid = cells.map((c, i) => layout([{ text: c, bold: o.bold }], o.size, widths[i]! - 6));
          const leading = o.size * (b.compact ? 1.2 : 1.35);
          const h = Math.max(...laid.map((l) => l.length)) * leading + (b.compact ? 3 : 5);
          need(h);
          let x = M.x;
          laid.forEach((lines, i) => {
            let ly = y - (b.compact ? 1.5 : 3);
            for (const line of lines) {
              let lx = x;
              for (const [j, w] of line.entries()) {
                if (j && w.space) lx += regular.widthOfTextAtSize(" ", o.size);
                page.drawText(w.text, { x: lx, y: ly - o.size, size: o.size, font: w.font, color: o.color ?? INK });
                lx += w.width;
              }
              ly -= leading;
            }
            x += widths[i]!;
          });
          y -= h;
          page.drawLine({ start: { x: M.x, y }, end: { x: M.x + full, y }, thickness: 0.6, color: RULE });
        };
        row(b.head, { bold: true, size: b.compact ? 7 : 9, color: MUTED });
        for (const r of b.rows) row(r.cells, { bold: r.strong, size: b.compact ? 8 : 10 });
        y -= 8;
        break;
      }
      case "highlight": {
        const lines = [...(b.title ? [{ text: b.title, bold: true }] : []), ...b.lines.map((text) => ({ text, bold: true }))];
        const size = b.small ? 8.5 : 10.5;
        const leading = b.small ? 11.5 : 14.5;
        for (const l of lines) {
          const laid = layout([l], size, WIDTH - 16);
          const h = laid.length * leading + 4;
          need(h);
          page.drawRectangle({ x: M.x, y: y - h, width: WIDTH, height: h, color: HIGHLIGHT });
          page.drawRectangle({ x: M.x, y: y - h, width: 3, height: h, color: HIGHLIGHT_BAR });
          y -= 2;
          rich([l], { size, x: M.x + 10, width: WIDTH - 16, leading });
          y -= 2;
        }
        y -= 6;
        break;
      }
      case "image": {
        const img = await embed(b.image);
        if (!img) break;
        const s = Math.min(WIDTH / img.width, 330 / img.height, 1);
        const h = img.height * s;
        need(h + 8);
        page.drawImage(img, { x: M.x + (WIDTH - img.width * s) / 2, y: y - h, width: img.width * s, height: h });
        y -= h + 10;
        break;
      }
      case "foot": {
        const size = 10;
        const leading = 14;
        const w = Math.max(0, ...b.contact.map((l) => bold.widthOfTextAtSize(clean(l), size))) + 2;
        const width = Math.min(w, WIDTH / 2);
        const right = b.contact.flatMap((l) => layout([{ text: l, bold: true }], size, width));
        const left = b.sign ? layout([{ text: `${b.sign}  ____________________` }], size, WIDTH - width - 24) : [];
        const h = Math.max(right.length, left.length) * leading + 8;
        need(h);
        // At the bottom of the sheet, however short the paper is.
        y = M.bottom + h;
        rule(ink, 1);
        y -= 8;
        const top = y;
        if (b.sign) rich([{ text: `${b.sign}  ____________________` }], { size, width: WIDTH - width - 24, leading });
        const end = y;
        y = top;
        for (const l of b.contact) rich([{ text: l, bold: true }], { size, x: M.x + WIDTH - width, width, color: ink, leading });
        y = Math.min(y, end);
        break;
      }
      case "signature":
        y -= 14;
        need(30);
        rich([{ text: `${b.text}  ______________________` }]);
        break;
    }
  }
  if (paper.footer) {
    y -= 10;
    rich([{ text: paper.footer }], { size: 8, color: MUTED });
  }

  const pages = doc.getPages();
  if (pages.length > 1) {
    pages.forEach((p, i) => {
      const label = `${i + 1} / ${pages.length}`;
      p.drawText(label, { x: A4.w - M.x - regular.widthOfTextAtSize(label, 8), y: 28, size: 8, font: regular, color: MUTED });
    });
  }
  return doc.save();
}
