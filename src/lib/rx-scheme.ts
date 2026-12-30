/**
 * Treatment templates ("davolash shablonlari"): the doctor's own diagnosis
 * (main, accompanying, complication) with the medicines they give for it, put
 * on a visit's sheet with one click and corrected there. ITop Med ships none
 * of its own — diagnoses and doses are clinical decisions of the clinic.
 *
 * Line format (pipe-separated, trailing columns optional):
 *   drug | INN | dose | how often | intake times | days | instructions | route
 *   Bisoprolol 5 mg | bisoprolol | 1 tabletka | kuniga 1 marta | 08:00 | 30 | ovqatdan keyin
 */
export type RxSchemeItem = {
  drug: string;
  inn?: string;
  dose: string;
  frequency: string;
  times?: string;
  durationDays?: string;
  instructions?: string;
  route?: string;
};

/** The diagnosis part of a treatment template, and the recommendations after the medicines. */
export const SCHEME_TEXTS = ["dxPrimary", "dxSecondary", "dxComplication", "plan"] as const;
export type RxSchemeTexts = Partial<Record<(typeof SCHEME_TEXTS)[number], string>>;
export type RxSchemeContent = { items: RxSchemeItem[] } & RxSchemeTexts;

const COLS = ["drug", "inn", "dose", "frequency", "times", "durationDays", "instructions", "route"] as const;

/** Parses the editor text. `badLines` are 1-based line numbers missing drug, dose or frequency. */
export function parseSchemeLines(text: string): { items: RxSchemeItem[]; badLines: number[] } {
  const items: RxSchemeItem[] = [];
  const badLines: number[] = [];
  text.split("\n").forEach((raw, i) => {
    if (!raw.trim()) return;
    const cells = raw.split("|").map((c) => c.trim());
    if (cells.length > COLS.length) return badLines.push(i + 1);
    const item = Object.fromEntries(COLS.map((k, j) => [k, cells[j] ?? ""]).filter(([, v]) => v)) as RxSchemeItem;
    if (!item.drug || !item.dose || !item.frequency) return badLines.push(i + 1);
    items.push(item);
  });
  return { items, badLines };
}

/** Back to editor text (inverse of parseSchemeLines). */
export function schemeLines(content: { items: RxSchemeItem[] }): string {
  return content.items
    .map((it) => {
      const cells = COLS.map((k) => it[k] ?? "");
      while (cells.length > 4 && !cells[cells.length - 1]) cells.pop();
      return cells.join(" | ");
    })
    .join("\n");
}

export function parseSchemeContent(content: string): RxSchemeContent {
  try {
    const v = JSON.parse(content) as RxSchemeContent;
    const texts: RxSchemeTexts = {};
    for (const k of SCHEME_TEXTS) if (typeof v[k] === "string" && v[k].trim()) texts[k] = v[k];
    return { items: Array.isArray(v.items) ? v.items.filter((x) => x && typeof x.drug === "string" && typeof x.dose === "string" && typeof x.frequency === "string") : [], ...texts };
  } catch {
    return { items: [] };
  }
}
