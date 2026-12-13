import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFieldLines } from "@/lib/diagnostic-template";
import { cellValue, isHeadingLine, labelLength, layoutReport, type ReportBlock } from "@/lib/report-layout";

const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8")) as { diagnosticTemplates: { name: string; fields: string; body: string }[] };
const template = (re: RegExp) => {
  const t = spec.diagnosticTemplates.find((x) => re.test(x.name))!;
  return { body: t.body, fields: parseFieldLines(t.fields).fields };
};
const lineText = (b: ReportBlock) => (b.t === "line" ? b.parts.map((p) => p.text).join("") : "");

describe("study report laid out as the doctor's Word report", () => {
  it("echo: the left-ventricle measures are one table, out-of-range values flagged", () => {
    const { body, fields } = template(/эхокардио/i);
    const blocks = layoutReport(body, { lvedd: "3.9", edv: "66", lvesd: "3.1", esv: "38", efTeich: "42", efSimpson: "", fs: "21", sv: "28", co: "2.4", vcf: "" }, fields);
    const table = blocks.find((b) => b.t === "table");
    expect(table?.t).toBe("table");
    if (table?.t !== "table") return;
    expect(table.rows).toHaveLength(5); // a row is dropped only when both of its values are empty
    expect(table.rows[0]!.map((c) => c.label)).toEqual(["КДР", "КДО"]);
    expect(table.rows[0]![0]).toMatchObject({ value: "3.9", unit: "см", norm: "3,8-5,6 см", flag: null });
    expect(table.rows[0]![1]).toMatchObject({ value: "66", flag: "LOW" });
    expect(cellValue(table.rows[0]![1]!)).toBe("66 мл ↓");
    expect(cellValue(table.rows[2]![0]!)).toBe("42% ↓");
    expect(blocks).toContainEqual({ t: "heading", text: "Чап қоринча параметрлари ва гемодинамик кўрсаткичлари" });
  });

  it("echo, whole blank: every line and table row of the printed form stays, empty places left as gaps", () => {
    const { body, fields } = template(/эхокардио/i);
    const values = { lvedd: "5.9" };
    const short = layoutReport(body, values, fields);
    const full = layoutReport(body, values, fields, { full: true });
    const rows = (bs: ReportBlock[]) => bs.find((b) => b.t === "table");
    const fullTable = rows(full);
    const shortTable = rows(short);
    expect(shortTable?.t === "table" && shortTable.rows).toHaveLength(1);
    expect(fullTable?.t === "table" && fullTable.rows).toHaveLength(5);
    if (fullTable?.t !== "table") return;
    expect(fullTable.rows.map((r) => r[0]!.label)).toEqual(["КДР", "КСР", "ФВ", "ФУ (Fs)", "УО"]);
    expect(cellValue(fullTable.rows[1]![0]!)).toBe("");
    // Lines with nothing filled are kept, with a gap where the value goes.
    expect(full.length).toBeGreaterThan(short.length);
    const rv = full.find((b) => b.t === "line" && /^Ўнг қоринча/.test(lineText(b)));
    expect(rv && lineText(rv)).toMatch(/Ўнг қоринча –     см/);
    expect(short.some((b) => b.t === "line" && /^Ўнг қоринча/.test(lineText(b)))).toBe(false);
  });

  it("ultrasound: organ names that open a line are bold, sentence words are not", () => {
    const { body, fields } = template(/эркаклар/i);
    const values = Object.fromEntries(fields.map((f) => [f.key, f.normal ?? "10"]));
    const blocks = layoutReport(body, values, fields);
    const bold = blocks.flatMap((b) => (b.t === "line" ? b.parts.filter((p) => p.bold).map((p) => p.text) : []));
    expect(bold).toEqual(expect.arrayContaining(["Жигар:", "Ўт пуфаги:", "Ошқозон ости бези:", "Талоқ:", "Ўнг буйрак:", "Чап буйрак:", "Простата бези:"]));
    expect(bold).not.toContain("Бўлаклар бўйлама ўлчамлари:");
    expect(bold).not.toContain("Эхогенлиги:");
    // Text is kept whole: bolding only splits a line, it never drops or adds a character.
    const liver = blocks.find((b) => lineText(b).startsWith("Жигар:"))!;
    expect(lineText(liver)).toBe(`Жигар: Ўлчамлари: ${values.liverSize}.`);
  });

  it("lines left empty are dropped; a value outside the range is flagged in the line", () => {
    const blocks = layoutReport("Талоқ венаси: диаметри- {{v}} мм.\nДарвоза венаси диаметри – {{p}} мм (N-8-14 мм).", { p: "16" }, [
      { key: "v", label: "v" },
      { key: "p", label: "p", min: 8, max: 14 },
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.t === "line" && blocks[0]!.parts.find((p) => p.key === "p")?.flag).toBe("HIGH");
  });

  it("headings and labels", () => {
    expect(isHeadingLine("М-режимидаги ўлчамлар (Teicholz усулида)")).toBe(true);
    expect(isHeadingLine("Ўнг бўлак")).toBe(true);
    expect(isHeadingLine("Гиперплазия- I дар-105-150%, II дар-151-225%")).toBe(false);
    expect(isHeadingLine("Товуш ўтказувчанлиги меъёрда.")).toBe(false);
    expect(labelLength("Ўнг қоринча – ", true)).toBe("Ўнг қоринча".length);
    expect(labelLength("Ўнг қоринча – ", false)).toBe(0);
    expect(labelLength("1. Умумий маълумотлар: Ултра товуш", false)).toBe("1. Умумий маълумотлар:".length);
  });
});
