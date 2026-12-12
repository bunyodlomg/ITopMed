import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFieldLines, renderReport, type TemplateField } from "@/lib/diagnostic-template";
import { applyOrgans, organGroups, skippedKeys, skippedOrgans, withoutEmptyClauses } from "@/lib/report-organs";
import { layoutReport } from "@/lib/report-layout";

const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8")) as { diagnosticTemplates: { name: string; fields: string; body: string }[] };
const template = (re: RegExp) => {
  const t = spec.diagnosticTemplates.find((x) => re.test(x.name))!;
  return { body: t.body, fields: parseFieldLines(t.fields).fields };
};
/** The blank as it opens: the usual wording in place, no numbers. */
const opened = (fields: TemplateField[]) => Object.fromEntries(fields.filter((f) => f.normal).map((f) => [f.key, f.normal!]));
const print = (body: string, fields: TemplateField[], values: Record<string, string>, notes: Record<number, string> = {}, choice: Record<number, boolean> = {}) =>
  renderReport(applyOrgans(body, skippedOrgans(body, fields, values, notes, choice), notes), values, fields).text;

describe("a general abdominal blank prints only what was examined", () => {
  const { body, fields } = template(/эркаклар/i);
  const at = (label: string) => organGroups(body).findIndex((g) => g.label === label);

  it("keeps the organ with a number typed and leaves the untouched ones out", () => {
    const text = print(body, fields, { ...opened(fields), rkLength: "102", rkWidth: "50" });
    expect(text).toContain("Ўнг буйрак: Ўлчамлари: узунлиги- 102 мм");
    for (const gone of ["Жигар:", "Чап буйрак", "Талоқ:", "Простата"]) expect(text).not.toContain(gone);
  });

  it("prints the whole blank while nothing was touched, and follows the doctor's own switch", () => {
    expect(skippedOrgans(body, fields, opened(fields), {}, {}).size).toBe(0);
    const values = { ...opened(fields), rkLength: "102" };
    const liver = at("Жигар");
    expect(print(body, fields, values, {}, { [liver]: true })).toContain("Жигар: Ўлчамлари:");
    expect(print(body, fields, values, {}, { [at("Ўнг буйрак")]: false })).not.toContain("Ўнг буйрак");
  });

  it("prints a remark under its organ, and a remark keeps the organ on the paper", () => {
    const k = at("Чап буйрак");
    const text = print(body, fields, { ...opened(fields), liverRight: "150" }, { [k]: "Пастки косачада 6 мм тош {{liverRight}}" });
    expect(text).toContain("Чап буйрак: Контурлари:");
    // Typed braces are text, never a blank of the report.
    expect(text).toContain("Пастки косачада 6 мм тош { {liverRight}}.");
  });

  it("does not keep findings of an organ that was not examined", () => {
    const skip = skippedOrgans(body, fields, { ...opened(fields), rkLength: "102" }, {}, {});
    const gone = skippedKeys(body, skip);
    expect(gone).toContain("liverContour");
    expect(gone).not.toContain("rkContour");
  });

  it("leaves no gap where a measure in the middle of a line is empty", () => {
    const blocks = layoutReport(body, { ...opened(fields), rkWidth: "50" }, fields);
    const line = blocks.flatMap((b) => (b.t === "line" ? [b.parts.map((p) => p.text).join("")] : [])).find((l) => l.startsWith("Ўнг буйрак"))!;
    expect(line).toContain("эни- 50 мм");
    expect(line).not.toContain("узунлиги");
  });
});

describe("blanks about one thing stay whole", () => {
  it("more about the same organ is not another organ", () => {
    const body = "Жигар: ўлчамлари {{a}}.\nЎнг бўлак — {{b}} мм.\nЖигар контурлари: {{c}}.\nТалоқ: бўйи {{d}} мм.\nТалоқ: контурлари {{f}}. Талоқ венаси: {{e}} мм.";
    expect(organGroups(body).map((g) => [g.label, g.start, g.end])).toEqual([["Жигар", 0, 3], ["Талоқ", 3, 5]]);
  });
  it("pregnancy: the foetus's own lines never belong to an organ", () => {
    for (const t of spec.diagnosticTemplates.filter((x) => /ҳомила|homila|триместр/i.test(x.name))) expect(organGroups(t.body)).toEqual([]);
  });
  it("the words before the colon stay with what is left of the sentence", () => {
    expect(withoutEmptyClauses("Паренхимаси: қалинлиги — {{a}} мм (N — 14–20 мм); {{b}}.", { b: "эхогенлиги меъёрда" })).toBe("Паренхимаси: {{b}}.");
  });
  it("a line with every blank filled or every blank empty is not touched", () => {
    expect(withoutEmptyClauses("Ўт: {{a}} мм, {{b}} мм.", { a: "1", b: "2" })).toBe("Ўт: {{a}} мм, {{b}} мм.");
    expect(withoutEmptyClauses("Ўт: {{a}} мм, {{b}} мм.", {})).toBe("Ўт: {{a}} мм, {{b}} мм.");
  });
});
