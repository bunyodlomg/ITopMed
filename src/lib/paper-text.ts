const HEADING = /^\s*[^:{}\d\n]{2,60}:\s*$/;

/**
 * Free text for a printed paper without the headings the doctor left unfilled ("Тавсия:" with
 * nothing under it at the end of a conclusion): a heading on its own line followed by nothing,
 * a blank line or another heading is left off.
 */
export function withoutBareHeadings(text: string): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines
    .filter((line, i) => {
      if (!HEADING.test(line)) return true;
      const next = lines.slice(i + 1).find((l) => l.trim());
      const gap = i + 1 < lines.length && !lines[i + 1]!.trim();
      return next !== undefined && !HEADING.test(next) && !gap;
    })
    .join("\n")
    .trim();
}
