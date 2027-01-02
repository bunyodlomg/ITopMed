import { describe, expect, it } from "vitest";
import { rxHowText, rxPaperLine, type RxPaperWords, type RxWords } from "@/lib/rx";
import { rxOwnLine } from "@/lib/rx-own-line";
import { isInterval, parseQuickLine } from "@/lib/rx-quick";
import type { RxSchemeItem } from "@/lib/rx-scheme";
import { readTreatment, treatmentText } from "@/lib/template-text";
import type { RxLine } from "@/lib/treatment-assist";

// A medicine not taken every day must never turn into a daily one (synthetic data).
const perDay = (n: number) => `кунига ${n} маҳал`;
const read = (text: string): RxLine | null => {
  const q = parseQuickLine(text);
  if (q?.kind !== "rx") return null;
  const r = q.rx;
  return { drug: r.drug, inn: r.inn, dose: r.dose || "1 таблетка", frequency: r.every ? [r.every, r.times].filter(Boolean).join(", ") : perDay(r.perDay ?? 1), route: r.route ?? "", durationDays: r.durationDays ? String(r.durationDays) : "", times: r.every ? "" : r.times, instructions: r.note, medicineId: "" };
};

describe("medicines taken by days, weeks or hours", () => {
  it.each([
    ["Варфарин 2,5 мг 1/2 таб ҳар 2 кунда 1 маҳал", "Варфарин 2,5 мг", "1/2 таб", "ҳар 2 кунда 1 маҳал"],
    ["Varfarin 2,5 mg 1 tab kun ora", "Varfarin 2,5 mg", "1 tab", "kun ora"],
    ["Фуросемид 40 мг 1 таб ҳафтада 2 марта", "Фуросемид 40 мг", "1 таб", "ҳафтада 2 марта"],
    ["Метотрексат 2 таб 1 раз в неделю", "Метотрексат", "2 таб", "1 раз в неделю"],
    ["Фуросемид 1 таб через день", "Фуросемид", "1 таб", "через день"],
    ["Digoxin 1 tab every other day", "Digoxin", "1 tab", "every other day"],
    ["Varfarin har 2 kunda 1/2 tab", "Varfarin", "1/2 tab", "har 2 kunda"],
  ])("%s", (line, drug, dose, every) => {
    expect(parseQuickLine(line)).toMatchObject({ kind: "rx", rx: { drug, dose, every, perDay: null } });
    expect(isInterval(every)).toBe(true);
  });

  it("daily medicines are read as before", () => {
    for (const s of ["Конкор 5 мг 1 таб 2 маҳал 1 ой", "Konkor 5 mg 1 tab 2 mahal 2 hafta", "Конкор 1 таб 2 раза в день 5 дней"]) expect(parseQuickLine(s)).toMatchObject({ rx: { every: "", perDay: 2 } });
    for (const f of ["кунига 2 марта", "2 маҳал", "3 раза в день", "", null]) expect(isInterval(f)).toBe(false);
  });

  it("a template keeps the rhythm, also after its line is corrected", () => {
    const items: RxSchemeItem[] = [
      { drug: "Варфарин 2,5 мг", dose: "1/2 таб", frequency: "ҳар 2 кунда 1 маҳал", instructions: "МНО назоратида" },
      { drug: "Фуросемид 40 мг", dose: "1 таб", frequency: "ҳафтада 2 марта", times: "08:00" },
    ];
    const s = treatmentText(items, "", read);
    expect(s.text).toContain("ҳар 2 кунда 1 маҳал");
    const lines = (text: string) => readTreatment(text, read, s, perDay).map((l) => (l.kind === "rx" ? l.line : null));
    expect(lines(s.text)).toMatchObject(items);
    expect(lines(s.text.replace("1/2 таб", "1 таб").replace("ҳафтада 2 марта", "ҳафтада 3 марта"))).toMatchObject([
      { drug: "Варфарин 2,5 мг", dose: "1 таб", frequency: "ҳар 2 кунда 1 маҳал" },
      { drug: "Фуросемид 40 мг", frequency: "ҳафтада 3 марта, 08:00", times: "" },
    ]);
  });

  it("the paper and the patient's line say the rhythm, with no daily total", () => {
    const p = { drug: "Фуросемид 40 мг", dose: "1 таб", frequency: "ҳафтада 2 марта", times: "08:00", durationDays: 30 };
    const paper: RxPaperWords = { tabPrefix: "Таб.", tabShort: "таб", perDay: (n) => `${n} маҳал`, at: (x) => `${x}да`, days: (n) => `${n} кун` };
    expect(rxPaperLine(p, paper)).toBe("Таб. Фуросемид 40 мг 1 таб ҳафтада 2 марта 8:00да 30 кун.");
    const words = { slot: new Proxy({}, { get: () => "эрталаб" }), perDay, days: (n: number) => `${n} кун`, total: (a: string, u: string) => `жами ${a} ${u}` } as unknown as RxWords;
    expect(rxHowText(p, words)).toBe("1 таб — ҳафтада 2 марта, эрталаб 08:00 · 30 кун");
    expect(rxOwnLine({ ...p, inn: "", route: "", instructions: "", medicineId: "", durationDays: "30" })).toContain("ҳафтада 2 марта 8:00");
  });
});
