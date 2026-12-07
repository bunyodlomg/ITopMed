import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { ageCellMatches, ageInYears, fieldLines, fieldsForAge, flagOf, parseAgeRanges, parseFieldLines, parseRefTables, renderReport, unknownPlaceholders, withNorms } from "@/lib/diagnostic-template";
import { applyEchoCalculations } from "@/lib/echo-calc";
import { SEGMENT_SHAPES, parseSegments, segmentsValue, wallMotionText, wmsi } from "@/lib/wall-motion";

describe("template fields: choices and norms by age", () => {
  const text = [
    "liverEcho | Эхогенлиги |  |  | меъёрда | меъёрда; кучайган; пасайган",
    "rkLength | Ўнг буйрак узунлиги | мм | 80-130 |  |  | 0: 40-45; 1: 62-70; 2-5: 65-73",
    "rkWidth | Ўнг буйрак эни | мм | 45-65 |  |  | 0: 25-27; 1-16: —",
    "plain | Оддий | мм | 1-2 | ",
  ].join("\n");

  it("reads the two optional columns and writes them back", () => {
    const { fields, badLines } = parseFieldLines(text);
    expect(badLines).toEqual([]);
    expect(fields[0]!.options).toEqual(["меъёрда", "кучайган", "пасайган"]);
    expect(fields[1]!.ages).toEqual([
      { from: 0, to: 0, min: 40, max: 45 },
      { from: 1, to: 1, min: 62, max: 70 },
      { from: 2, to: 5, min: 65, max: 73 },
    ]);
    expect(fields[2]!.ages![1]).toEqual({ from: 1, to: 16 });
    expect(fields[3]).toEqual({ key: "plain", label: "Оддий", unit: "мм", min: 1, max: 2 });
    expect(parseFieldLines(fieldLines(fields)).fields).toEqual(fields);
  });

  it("refuses unreadable norms by age", () => {
    expect(parseAgeRanges("5-2: 1-2")).toBeNull();
    expect(parseAgeRanges("2: abc")).toBeNull();
    expect(parseAgeRanges("2 1-2")).toBeNull();
    expect(parseFieldLines("x | X | мм |  |  |  | бола: 1-2").badLines).toEqual([1]);
    expect(parseFieldLines("x | X | мм |  |  |  | M; F").badLines).toEqual([1]);
    expect(parseFieldLines("x | X | мм |  |  |  | эркак").fields[0]).toEqual({ key: "x", label: "X", unit: "мм", sex: "MALE" });
  });

  it("a child is measured against the clinic's norm for that age; adults and unknown ages keep the main range", () => {
    const { fields } = parseFieldLines(text);
    const kid = fieldsForAge(fields, 3);
    expect(kid[1]).toMatchObject({ min: 65, max: 73 });
    expect(kid[1]!.ages).toBeUndefined();
    expect(flagOf(kid[1]!, "70")).toBeNull();
    expect(flagOf(fieldsForAge(fields, 40)[1]!, "70")).toBe("LOW");
    // "—": no norm at that age, the adult width does not flag a child's kidney
    expect(kid[2]!.min).toBeUndefined();
    expect(flagOf(kid[2]!, "30")).toBeNull();
    expect(fieldsForAge(fields, null)[2]).toMatchObject({ min: 45, max: 65 });
  });

  it("{{key:N}} prints the norm that applies, in the blank's style, and nothing when there is none", () => {
    const { fields } = parseFieldLines(text);
    const body = "Узунлиги- {{rkLength}} мм {{rkLength:N}}, эни- {{rkWidth}} мм {{rkWidth:N}}.";
    expect(unknownPlaceholders(body, fields)).toEqual([]);
    expect(unknownPlaceholders("{{nope:N}}", fields)).toEqual(["nope"]);
    expect(withNorms(body, fieldsForAge(fields, 40))).toBe("Узунлиги- {{rkLength}} мм (N-80-130 мм), эни- {{rkWidth}} мм (N-45-65 мм).");
    expect(renderReport(body, { rkLength: "70", rkWidth: "30" }, fieldsForAge(fields, 3)).text).toBe("Узунлиги- 70 мм (N-65-73 мм), эни- 30 мм.");
    // A line with only a norm and no value is still left out.
    expect(renderReport(body, {}, fields).text).toBe("");
  });

  it("full years of age", () => {
    expect(ageInYears(new Date(Date.UTC(2020, 5, 15)), new Date(Date.UTC(2026, 5, 14)))).toBe(5);
    expect(ageInYears(new Date(Date.UTC(2020, 5, 15)), new Date(Date.UTC(2026, 5, 15)))).toBe(6);
    expect(ageInYears(new Date(Date.UTC(2026, 0, 1)), new Date(Date.UTC(2026, 3, 1)))).toBe(0);
  });
});

describe("reference tables", () => {
  it("reads titled tables and finds the row for the patient's age", () => {
    const tables = parseRefTables("# Почки\nВозраст | Длина\nНоворожденные | 4-4,5\n1 год | 6,2-7\n7-9 | 0,9\nБольше 15 | 1,2-2,0\nВзрослые | до 12\n\n# FIGO\nТип | Характеристика\n0 | на ножке");
    expect(tables.map((t) => t.title)).toEqual(["Почки", "FIGO"]);
    expect(tables[0]!.head).toEqual(["Возраст", "Длина"]);
    expect(tables[0]!.rows).toHaveLength(5);
    const rows = tables[0]!.rows.map((r) => r[0]!);
    expect(rows.filter((c) => ageCellMatches(c, 0))).toEqual(["Новорожденные"]);
    expect(rows.filter((c) => ageCellMatches(c, 1))).toEqual(["1 год"]);
    expect(rows.filter((c) => ageCellMatches(c, 8))).toEqual(["7-9"]);
    expect(rows.filter((c) => ageCellMatches(c, 16))).toEqual(["Больше 15"]);
    expect(rows.filter((c) => ageCellMatches(c, 40))).toEqual(["Больше 15", "Взрослые"]);
    expect(parseRefTables(undefined)).toEqual([]);
  });
});

describe("17-segment wall motion", () => {
  it("stores only the abnormal segments and scores the index", () => {
    const m = parseSegments("13:3, 7:2,99:2,5:1,x");
    expect([...m.entries()]).toEqual([
      [13, 3],
      [7, 2],
    ]);
    expect(segmentsValue(m)).toBe("7:2,13:3");
    expect(wmsi(new Map())).toBe(1);
    expect(wmsi(m)).toBe(Math.round((17 + 1 + 2) / 17 * 100) / 100);
  });

  it("writes the finding in words, grouped by state", () => {
    const names: Record<number, string> = { 7: "ўрта олдинги", 13: "апикал олдинги", 14: "апикал тўсиқ" };
    const words = { 2: "Гипокинезия", 3: "Акинезия", 4: "Дискинезия" } as const;
    const text = wallMotionText(parseSegments("13:2,7:2,14:3"), (s) => names[s]!, (s) => words[s]);
    expect(text).toBe("Гипокинезия: 7 (ўрта олдинги), 13 (апикал олдинги). Акинезия: 14 (апикал тўсиқ). WMSI — 1,24.");
    expect(wallMotionText(new Map(), () => "", () => "")).toBe("");
  });

  it("draws all 17 segments", () => {
    expect(SEGMENT_SHAPES.map((s) => s.seg)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    // Segment 1 (basal anterior) is on top, 4 (basal inferior) at the bottom, 14 (apical septal) on the left.
    const at = (n: number) => SEGMENT_SHAPES.find((s) => s.seg === n)!;
    expect(at(1).labelY).toBeLessThan(0);
    expect(at(4).labelY).toBeGreaterThan(0);
    expect(at(14).labelX).toBeLessThan(0);
    expect(at(16).labelX).toBeGreaterThan(0);
  });
});

describe("prostate volume", () => {
  it("ellipsoid 0.52 × L × T × W from the blank's millimetres (51 × 27 × 37 mm ≈ 26.5 cm³)", () => {
    const { fields } = parseFieldLines(["prLength | Узунлиги | мм |  | ", "prThickness | Қалинлиги | мм |  | ", "prWidth | Эни | мм |  | ", "prVolume | Ҳажми | см³ |  | "].join("\n"));
    const r = applyEchoCalculations(fields, { prLength: "51", prThickness: "27", prWidth: "37" }, new Set());
    expect(r.values.prVolume).toBe("26,5");
    expect(r.auto.has("prVolume")).toBe(true);
  });
});

describe("Farhod MedServis blanks", () => {
  const spec = JSON.parse(fs.readFileSync("scripts/deploy/clinics/farhod-medservis.json", "utf8")) as { diagnosticTemplates: { name: string; study: string; fields: string; body: string; refs?: string }[] };
  const byName = (n: string) => spec.diagnosticTemplates.find((t) => t.name === n)!;

  it("kidneys of a child against his table, the liver's sound conduction and echogenicity as Word drop-downs", () => {
    const t = byName("УТТ: Қорин бўшлиғи умумий (эркаклар)");
    const { fields, badLines } = parseFieldLines(t.fields);
    expect(badLines).toEqual([]);
    expect(fields.find((f) => f.key === "liverSound")!.options).toEqual(["меъёрда", "кучайган", "пасайган"]);
    expect(t.body).toContain("Товуш ўтказувчанлиги {{liverSound}}.");
    const kid = fieldsForAge(fields, 5);
    expect(kid.find((f) => f.key === "rkLength")).toMatchObject({ min: 65, max: 73 });
    expect(kid.find((f) => f.key === "rkParenchyma")).toMatchObject({ min: 9, max: 10 });
    expect(fieldsForAge(fields, 30).find((f) => f.key === "rkLength")).toMatchObject({ min: 80, max: 130 });
    expect(parseRefTables(t.refs).map((x) => x.title.split(" (")[0])).toEqual(["Почки", "Мочевыделительная система", "Почечный кровоток", "Поджелудочная железа", "Печень", "Желчный пузырь", "Селезенка"]);
  });

  it("a boy's or a woman's kidney paper says nothing about a prostate; a man's does", () => {
    const t = byName("УТТ: Буйраклар ва простата");
    const { fields, badLines } = parseFieldLines(t.fields);
    expect(badLines).toEqual([]);
    expect(fields.find((f) => f.key === "prEcho")).toMatchObject({ sex: "MALE", ages: [{ from: 0, to: 13, skip: true }] });
    expect(parseFieldLines(fieldLines(fields)).fields).toEqual(fields);
    const paper = (age: number, sex: string) => {
      const fs = fieldsForAge(fields, age, sex);
      const values = Object.fromEntries(fs.filter((f) => f.normal).map((f) => [f.key, f.normal!]));
      return renderReport(t.body, values, fs).text;
    };
    expect(paper(45, "MALE")).toMatch(/Простата/);
    expect(paper(45, "MALE")).toMatch(/Уруғ пуфакчалари/);
    for (const [age, sex] of [[6, "MALE"], [45, "FEMALE"], [8, "FEMALE"]] as const) {
      const text = paper(age, sex);
      expect(text).not.toMatch(/[Пп]ростат|Уруғ/);
      expect(text).toMatch(/Кортико-медуляр/);
    }
  });

  it("echo blank carries the 17-segment map; the uterus blank the FIGO type", () => {
    const echo = parseFieldLines(byName("Трансторакал эхокардиография текшируви").fields).fields;
    expect(echo.map((f) => f.key)).toEqual(expect.arrayContaining(["wallMotion", "lvSegments"]));
    const uterus = byName("УТТ: Бачадон ва ортиқлари");
    const myoma = parseFieldLines(uterus.fields).fields.find((f) => f.key === "myoma")!;
    expect(myoma.options).toHaveLength(9);
    expect(parseRefTables(uterus.refs)[0]!.rows).toHaveLength(9);
  });
});

describe("Farhod MedServis template file (what the clinic imports)", () => {
  const file = JSON.parse(fs.readFileSync("docs/klinikalar/farhod-medservis-shablonlar.json", "utf8")) as { templates: { kind: string; name: string; fields?: string[]; body: string[]; refs?: string[] }[] };
  const tpl = (n: string) => file.templates.find((t) => t.name === n)!;

  it("kidneys: a child's norm in the blank's own style; no prostate for a boy or a woman", () => {
    const t = tpl("УТТ: Буйраклар ва простата");
    const { fields, badLines } = parseFieldLines(t.fields!.join("\n"));
    expect(badLines).toEqual([]);
    const body = t.body.join("\n");
    const paper = (age: number, sex: string, values: Record<string, string>) => {
      const fs = fieldsForAge(fields, age, sex);
      return renderReport(body, { ...Object.fromEntries(fs.filter((f) => f.normal).map((f) => [f.key, f.normal!])), ...values }, fs).text;
    };
    const boy = paper(6, "MALE", { rkLen: "70", rkWid: "30" });
    expect(boy).toContain("узунлиги — 70 мм (N — 65–74 мм), эни — 30 мм.");
    expect(boy).not.toMatch(/Простата|Уруғ/);
    expect(paper(45, "FEMALE", {})).not.toMatch(/Простата|Уруғ/);
    const man = paper(45, "MALE", { rkLen: "110", prostLen: "40" });
    expect(man).toContain("(N — 80–130 мм)");
    expect(man).toMatch(/Простата бези: шакли одатий/);
    expect(parseRefTables(t.refs?.join("\n")).map((x) => x.title.split(" (")[0])).toEqual(["Почки", "Мочевыделительная система", "Почечный кровоток"]);
  });

  it("uterus with the FIGO type, echo with the 17-segment map", () => {
    const u = tpl("УТТ: Бачадон ва ортиқлари");
    expect(u.body.join("\n")).toContain("Миоматоз тугун: {{myoma}}, ўлчами — {{myomaSize}} мм.");
    expect(parseFieldLines(u.fields!.join("\n")).fields.find((f) => f.key === "myoma")!.options).toHaveLength(9);
    const e = parseFieldLines(tpl("Трансторакал эхокардиография").fields!.join("\n")).fields;
    expect(e.map((f) => f.key)).toEqual(expect.arrayContaining(["wallMotion", "lvSegments"]));
    expect(e.find((f) => f.key === "rhythm")!.options).toEqual(["ритмик", "аритмик"]);
  });
});
