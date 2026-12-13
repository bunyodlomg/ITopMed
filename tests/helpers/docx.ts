import { strToU8, zipSync } from "fflate";

/** A minimal synthetic .docx (word/document.xml only) with one paragraph per line; "|" splits table cells. */
export function synthDocx(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const para = (l: string) => `<w:p><w:r><w:t xml:space="preserve">${esc(l)}</w:t></w:r></w:p>`;
  const body = lines
    .map((l) => (l.includes("|") ? `<w:tbl><w:tr>${l.split("|").map((c) => `<w:tc><w:tcPr/>${para(c)}</w:tc>`).join("")}</w:tr></w:tbl>` : para(l)))
    .join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`;
  return zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "word/document.xml": strToU8(xml) });
}
