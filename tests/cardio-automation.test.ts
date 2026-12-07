import { describe, expect, it } from "vitest";
import { parseFieldLines, type TemplateField } from "@/lib/diagnostic-template";
import { applyEchoCalculations, echoCalculations, parsePaperDate } from "@/lib/echo-calc";
import { criticalFindings, draftConclusion, type DraftWords } from "@/lib/critical-findings";
import spec from "../scripts/deploy/clinics/farhod-medservis.json";

const f = (text: string): TemplateField[] => {
  const r = parseFieldLines(text);
  expect(r.badLines).toEqual([]);
  return r.fields;
};
const calc = (fields: TemplateField[], values: Record<string, string>, today = new Date(2026, 11, 7)) => applyEchoCalculations(fields, values, new Set(), today);

describe("new computed values", () => {
  it("QTc by Bazett from QT and the heart rate", () => {
    const fields = f("hr | ЮҚС | та | 60-90 |\nqt | QT | мс |  |\nqtc | QTc | мс | 340-450 |");
    expect(echoCalculations(fields)).toEqual(["qtc"]);
    // HR 60: RR = 1 s, QTc = QT
    expect(calc(fields, { hr: "60", qt: "400" }).values.qtc).toBe("400");
    // HR 100: RR = 0.6 s, 360 / sqrt(0.6) = 464.8
    expect(calc(fields, { hr: "100", qt: "360" }).values.qtc).toBe("465");
    // the doctor's own number wins
    expect(applyEchoCalculations(fields, { hr: "100", qt: "360", qtc: "450" }, new Set()).values.qtc).toBe("450");
  });

  it("testis volume: 0.52 × L × T × W from mm, in cm³ (the scrotal blank's keys and the pack's)", () => {
    const spec = f("rtLength | L | мм |  |\nrtThickness | T | мм |  |\nrtWidth | W | мм |  |\nrtVolume | V | см³ | 10-20 |");
    expect(calc(spec, { rtLength: "40", rtThickness: "20", rtWidth: "30" }).values.rtVolume).toBe("12,5");
    const pack = f("lLen | L | мм |  |\nlThick | T | мм |  |\nlWid | W | мм |  |\nlVol | V | см3 | 10-20 |");
    expect(calc(pack, { lLen: "40", lThick: "20", lWid: "25" }).values.lVol).toBe("10,4");
  });

  it("thyroid volume works with the importable pack's keys too", () => {
    const pack = f("rightLen | L | см |  |\nrightThick | T | см |  |\nrightWid | W | см |  |\nleftLen | L | см |  |\nleftThick | T | см |  |\nleftWid | W | см |  |\nvolume | V | см3 |  |");
    const v = calc(pack, { rightLen: "5", rightThick: "1,7", rightWid: "1,5", leftLen: "5", leftThick: "1,7", leftWid: "1,5" }).values;
    expect(v.volume).toBe("12,2"); // 0.479 × 2 × 12.75
  });

  it("due date (LMP + 280 days) and gestational age in weeks+days from the LMP", () => {
    const fields = f("lmp | ОМ |  |  |\nedd | ТТВ |  |  |\nga | Муддат | ҳафта |  |");
    const r = calc(fields, { lmp: "01.06.2026" }, new Date(2026, 11, 7));
    expect(r.values.edd).toBe("08.03.2027");
    expect(r.values.ga).toBe("27+0"); // 189 days
    expect(r.auto).toEqual(new Set(["edd", "ga"]));
    // unreadable or impossible dates: nothing is filled
    expect(calc(fields, { lmp: "31.02.2026" }).values.edd).toBeUndefined();
    expect(calc(fields, { lmp: "01.01.2020" }).values.ga).toBeUndefined();
    expect(calc(fields, { lmp: "01.01.2027" }).values.ga).toBeUndefined();
    expect(parsePaperDate("5/3/26")?.toISOString().slice(0, 10)).toBe("2026-03-05");
  });

  it("estimated fetal weight (Hadlock, BPD/HC/AC/FL in mm)", () => {
    const fields = f("bpd | БПР | мм |  |\nhc | HC | мм |  |\nac | AC | мм |  |\nfl | FL | мм |  |\nefw | Вазн | г |  |");
    expect(calc(fields, { bpd: "90", hc: "325", ac: "330", fl: "70" }).values.efw).toBe("2981");
    expect(calc(fields, { bpd: "90", hc: "325", ac: "330" }).values.efw).toBeUndefined();
  });

  it("the echo blank's KDR (key edd) is not taken for a due date", () => {
    const echo = f("edd | КДР | см | 3,8-5,6 |\nesd | КСР | см |  |\nedv | КДО | мл |  |\nesv | КСО | мл |  |");
    expect(echoCalculations(echo)).not.toContain("edd");
    expect(calc(echo, { edd: "5" }).values.edd).toBe("5");
  });
});

describe("urgent cardiac warnings", () => {
  const ecg = f(
    "rhythm | Ритм |  |  | синус ритми\nhr | ЮҚС | та | 60-90 |\nqtc | QTc | мс | 340-450 |\nst | ST |  |  | изолинияда\nconduction | Ўтказувчанлик |  |  | бузилмаган",
  );
  const codes = (values: Record<string, string>, age: number | null = 50) => criticalFindings("ECG", ecg, values, age).map((c) => c.code);

  it("a normal ECG raises nothing", () => {
    expect(codes({ rhythm: "синус ритми", hr: "72", qtc: "420", st: "изолинияда", conduction: "бузилмаган" })).toEqual([]);
  });
  it("rate, QTc and wording", () => {
    expect(codes({ hr: "36" })).toEqual(["bradycardia"]);
    expect(codes({ hr: "170", qtc: "510" })).toEqual(["tachycardia", "longQtc"]);
    expect(codes({ st: "изолиниядан юқорида (элевацияси)" })).toEqual(["stElevation"]);
    expect(codes({ conduction: "AV блокада III даража (тўлиқ)" })).toEqual(["avBlock3"]);
    expect(codes({ conduction: "AV блокада II даража (Мобитц II)" })).toEqual([]);
    expect(codes({ rhythm: "қоринчалар тахикардияси" })).toEqual(["ventricular"]);
    expect(codes({ st: "Подъём ST в V1-V4" })).toEqual(["stElevation"]);
  });
  it("a negated phrase does not count; a child's rate is not judged by the adult thresholds", () => {
    expect(codes({ st: "элевацияси йўқ" })).toEqual([]);
    expect(codes({ hr: "165" }, 1)).toEqual([]);
  });
  it("echo: EF under 30 %, other studies: nothing", () => {
    const echo = f("efSimpson | ФВ | % | 50-100 |");
    expect(criticalFindings("ECHO", echo, { efSimpson: "25" }, 60).map((c) => c.code)).toEqual(["lowEf"]);
    expect(criticalFindings("ECHO", echo, { efSimpson: "45" }, 60)).toEqual([]);
    expect(criticalFindings("ULTRASOUND", echo, { efSimpson: "25" }, 60)).toEqual([]);
  });
});

describe("draft conclusion", () => {
  const words: DraftWords = { line: (l, v, flag, min, max) => `${l}: ${v} ${flag} (${min}–${max})`, allNormal: "ALL NORMAL" };
  const ecg = f(
    "rhythm | Ритм |  |  | синус ритми\nhr | ЮҚС | та | 60-90 |\naxis | Электр ўқи |  |  | нормал ҳолатда\npq | PQ | мс | 120-200 |\nconduction | Ўтказувчанлик |  |  | бузилмаган\nextra | Қўшимча |  |  |",
  );

  it("ECG: rhythm, rate and axis first; then what is out of range or changed from the usual wording", () => {
    const d = draftConclusion("ECG", ecg, { rhythm: "синус ритми", hr: "72", axis: "чапга оғган", pq: "240", conduction: "AV блокада I даража", extra: "изоҳ" }, words);
    expect(d.split("\n")).toEqual(["Ритм — синус ритми. ЮҚС — 72 та. Электр ўқи — чапга оғган", "PQ: 240 мс HIGH (120–200)", "Ўтказувчанлик — AV блокада I даража"]);
  });
  it("nothing abnormal: says so (the doctor still confirms the report)", () => {
    const d = draftConclusion("ECG", ecg, { rhythm: "синус ритми", hr: "72", axis: "нормал ҳолатда", pq: "160", conduction: "бузилмаган" }, words);
    expect(d.split("\n")).toEqual(["Ритм — синус ритми. ЮҚС — 72 та. Электр ўқи — нормал ҳолатда", "ALL NORMAL"]);
  });
  it("ultrasound: only the deviations", () => {
    const us = f("rkLength | Ўнг буйрак | мм | 80-130 |\nrkEcho | Эхогенлиги |  |  | меъёрда");
    expect(draftConclusion("ULTRASOUND", us, { rkLength: "140", rkEcho: "меъёрда" }, words)).toBe("Ўнг буйрак: 140 мм HIGH (80–130)");
  });
});

describe("the clinic's ECG blank", () => {
  it("is shipped for the EKG service, every placeholder is a field, and QTc is computed", () => {
    const t = spec.diagnosticTemplates.find((x) => x.study === "ECG")!;
    expect(t.service).toBe("EKG");
    expect(spec.priceList.some((p) => p.startsWith("EKG "))).toBe(true);
    const fields = f(t.fields);
    const keys = new Set(fields.map((x) => x.key));
    for (const m of t.body.matchAll(/\{\{\s*([a-zA-Z0-9]+)(?::N)?\s*\}\}/g)) expect(keys.has(m[1]!)).toBe(true);
    expect(echoCalculations(fields)).toEqual(["qtc"]);
    // its own wording for third-degree block and ST elevation raises the warning
    const opt = (k: string, re: RegExp) => fields.find((x) => x.key === k)!.options!.find((o) => re.test(o))!;
    expect(criticalFindings("ECG", fields, { conduction: opt("conduction", /III/), st: opt("st", /элевац/), rhythm: opt("rhythm", /қоринчалар/) }, 40).map((c) => c.code)).toEqual(["stElevation", "avBlock3", "ventricular"]);
    // children: the adult rate / PQ / QRS norms are not applied
    expect(fields.find((x) => x.key === "hr")!.ages).toEqual([{ from: 0, to: 17 }]);
  });
  it("both pregnancy blanks show the gestational age computed from the LMP", () => {
    for (const t of spec.diagnosticTemplates.filter((x) => /Хомиладорлик/.test(x.name))) {
      expect(echoCalculations(f(t.fields))).toEqual(expect.arrayContaining(["edd", "ga"]));
      expect(t.body).toContain("{{ga}}");
    }
  });
});
