import { describe, expect, it } from "vitest";
import { parseLabReport } from "@/lib/lab-parse";

const values = (r: ReturnType<typeof parseLabReport>) => Object.fromEntries(r.map((x) => [x.key, x.value]));

describe("reading results from a lab report text", () => {
  it("reads a Russian blood count with abbreviations, ranges and flags", () => {
    const text = `Синтетическая лаборатория — ОБЩИЙ АНАЛИЗ КРОВИ
Пациент: Тестов Т.Т.   Дата: 01.12.2026
Показатель            Результат   Ед.изм.     Норма
WBC Лейкоциты         10,4 H      10^9/л      4,0-9,0
RBC Эритроциты        4,52        10^12/л     3,8-5,5
HGB Гемоглобин        128         г/л         120-160
PLT Тромбоциты        231         10^9/л      150-400
СОЭ                   22 ↑        мм/ч        2-15`;
    const r = parseLabReport(text, [
      { key: "wbc", name: "Leykotsitlar (WBC)", unit: "×10⁹/l" },
      { key: "rbc", name: "Eritrotsitlar (RBC)", unit: "×10¹²/l" },
      { key: "hgb", name: "Gemoglobin (HGB)", unit: "g/l" },
      { key: "plt", name: "Trombotsitlar (PLT)", unit: "×10⁹/l" },
      { key: "esr", name: "EChT (SOE)", unit: "mm/soat" },
    ]);
    expect(values(r)).toEqual({ wbc: "10.4", rbc: "4.52", hgb: "128", plt: "231", esr: "22" });
  });

  it("tells similar names apart and reads biochemistry in Uzbek Cyrillic and English", () => {
    const text = `Креатинин 88 мкмоль/л 53-115
Креатинкиназа 140 Ед/л
Холестерин общий 5,9 ммоль/л
Холестерин ЛПВП 1,1 ммоль/л
Холестерин ЛПНП 3,8
АЛТ: 52 Ед/л (0-41)
Glucose 5.4 mmol/L 3.9-6.1`;
    const r = parseLabReport(text, [
      { key: "creat", name: "Креатинин", unit: "мкмоль/л" },
      { key: "ck", name: "Креатинкиназа", unit: "Ед/л" },
      { key: "chol", name: "Umumiy xolesterin", unit: "mmol/l" },
      { key: "hdl", name: "Xolesterin YuZLP (LPVP)", unit: "mmol/l" },
      { key: "ldl", name: "Холестерин ПЗЛП (ЛПНП)", unit: "ммоль/л" },
      { key: "alt", name: "ALT", unit: "U/l" },
      { key: "glu", name: "Глюкоза", unit: "ммоль/л" },
    ]);
    expect(values(r)).toEqual({ creat: "88", ck: "140", chol: "5.9", hdl: "1.1", ldl: "3.8", alt: "52", glu: "5.4" });
  });

  it("reads qualitative results as 0 / 1 and leaves absent analytes out", () => {
    const text = `HBsAg — отрицательно
Anti-HCV   положительный
RW: не обнаружено`;
    const r = parseLabReport(text, [
      { key: "hbs", name: "HBsAg (gepatit B)", unit: "0 manfiy · 1 musbat" },
      { key: "hcv", name: "Anti-HCV (gepatit C)", unit: "0 manfiy · 1 musbat" },
      { key: "rw", name: "RW (sifilis)", unit: "0 manfiy · 1 musbat" },
      { key: "tsh", name: "TTG (TSH)", unit: "mkXB/ml" },
    ]);
    expect(values(r)).toEqual({ hbs: "0", hcv: "1", rw: "0" });
    expect(r.find((x) => x.key === "hcv")!.line).toBe("Anti-HCV   положительный");
  });
});
