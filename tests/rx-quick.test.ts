import { describe, expect, it } from "vitest";
import { parseQuickLine, parseQuickLines } from "@/lib/rx-quick";

const rx = (s: string) => {
  const r = parseQuickLine(s);
  if (r?.kind !== "rx") throw new Error(`not a medicine: ${s}`);
  return r.rx;
};

describe("medicines written as on the paper", () => {
  it("reads the cardiologist's lines (Uzbek Cyrillic)", () => {
    expect(rx("6. Таб. Брелор 90 1 таб 2 махал 8:30-20:30да 3 ой.")).toMatchObject({ drug: "Брелор 90", dose: "1 таб", perDay: 2, times: "08:30, 20:30", durationDays: 90, route: null });
    expect(rx("Таб. Карвиделол 6,25мг 1 таб 2 махал 8:00-20:00да пулс ва қон босими назоратида.")).toMatchObject({ drug: "Карвиделол 6,25мг", dose: "1 таб", perDay: 2, times: "08:00, 20:00", note: "пулс ва қон босими назоратида." });
    expect(rx("Таб. Аторис 40мг 1 таб 1 махал 19:00да.")).toMatchObject({ drug: "Аторис 40мг", dose: "1 таб", perDay: 1, times: "19:00" });
    expect(rx("2. Тивортин 100,0 венага 5 кун.")).toMatchObject({ drug: "Тивортин", dose: "100,0", route: "iv", durationDays: 5 });
    expect(rx("Тиотриазолин 4,0 венага 5 кун.")).toMatchObject({ drug: "Тиотриазолин", dose: "4,0", route: "iv", durationDays: 5 });
    expect(rx("5. Фленокс(эноксапарин) 0.6 тери остига 5 кун.")).toMatchObject({ drug: "Фленокс", inn: "эноксапарин", dose: "0.6", route: "sc", durationDays: 5 });
    const drip = rx("1. Натрий хлор 0,9%-200,0+Изокет 0,1%-5,0 венага секин қон босими назоратида. 3 кун. ЭКГ динамикасига қараб.");
    expect(drip).toMatchObject({ drug: "Натрий хлор 0,9%-200,0+Изокет 0,1%-5,0", dose: "", route: "iv", durationDays: 3 });
    expect(drip.note).toContain("секин қон босими назоратида");
    expect(drip.note).toContain("ЭКГ динамикасига қараб");
  });

  it("reads Latin Uzbek and Russian", () => {
    expect(rx("Tab. Bisoprolol 5 mg 1/2 tab kuniga 1 mahal 08:00 30 kun ovqatdan keyin")).toMatchObject({ drug: "Bisoprolol 5 mg", dose: "1/2 tab", perDay: 1, times: "08:00", durationDays: 30, note: "ovqatdan keyin" });
    expect(rx("Цефтриаксон 1,0 в/м 2 раза в день 7 дней")).toMatchObject({ drug: "Цефтриаксон", dose: "1,0", route: "im", perDay: 2, durationDays: 7 });
    expect(rx("Kardiomagnil 75 mg 1 tab doimiy")).toMatchObject({ drug: "Kardiomagnil 75 mg", dose: "1 tab", longTerm: true });
    expect(rx("Mildronat 5,0 venaga tomchilab 10 kun")).toMatchObject({ drug: "Mildronat", dose: "5,0", route: "ivDrip", durationDays: 10 });
  });

  it("reads the part of the day written as a word (morning, evening)", () => {
    const a = parseQuickLine("Bisoprolol 5 mg 1 tab ertalab 1 oy");
    expect(a?.kind === "rx" && a.rx).toMatchObject({ drug: "Bisoprolol 5 mg", dose: "1 tab", times: "08:00", perDay: 1, durationDays: 30 });
    const b = parseQuickLine("Таб. Конкор 5 мг 1 таб эрталаб ва кечқурун 30 кун");
    expect(b?.kind === "rx" && b.rx).toMatchObject({ drug: "Конкор 5 мг", dose: "1 таб", times: "08:00, 20:00", perDay: 2 });
    const c = parseQuickLine("Лизиноприл 10 мг 1 таб вечером 1 мес");
    expect(c?.kind === "rx" && c.rx).toMatchObject({ drug: "Лизиноприл 10 мг", dose: "1 таб", times: "20:00" });
  });
  it("keeps recommendations apart from medicines", () => {
    const all = parseQuickLines(`9. Қонда қанд. Трансаминазалар. Билурибин. Липидний спектор.\n\n10. Тўғри овқатланиш(овқатлар таркиби оқсилга бой бўлиши).\nТаб. Брелор 90 1 таб 2 махал`);
    expect(all.map((x) => x.kind)).toEqual(["advice", "advice", "rx"]);
    expect(all[0]).toMatchObject({ text: "Қонда қанд. Трансаминазалар. Билурибин. Липидний спектор." });
  });
});

describe("medicine lines written with the screen's word buttons", () => {
  it("ends the name at a note and understands the English and Russian route words", () => {
    expect(rx("Brelor 90 1 tab qon bosimi nazoratida")).toMatchObject({ drug: "Brelor 90", dose: "1 tab", note: "qon bosimi nazoratida" });
    expect(rx("Mildronate 5.0 IV drip 10 days")).toMatchObject({ drug: "Mildronate", dose: "5.0", route: "ivDrip", durationDays: 10 });
    expect(rx("Ceftriaxone 1.0 IM 2 times a day 7 days")).toMatchObject({ drug: "Ceftriaxone", route: "im", perDay: 2, durationDays: 7 });
    expect(rx("Гепарин 5000 ЕД п/к 4 раза в день")).toMatchObject({ drug: "Гепарин", dose: "5000 ЕД", route: "sc", perDay: 4 });
    expect(rx("Таб. Аторис 40мг 19:00")).toMatchObject({ drug: "Аторис 40мг", dose: "", tablet: true, times: "19:00" });
  });
});

describe("the paper's treatment list", () => {
  it("prints whole months as months and numbers the recommendations after the medicines", async () => {
    const { rxHowText } = await import("@/lib/rx");
    const { planLines } = await import("@/server/papers/visit-values");
    const w = { slot: { morning: "ertalab", noon: "tushlik", evening: "kechqurun", bedtime: "uxlashdan oldin" }, perDay: (n: number) => `kuniga ${n} mahal`, days: (n: number) => `${n} kun`, months: (n: number) => `${n} oy`, total: (a: string, u: string) => `jami ${a} ${u}` };
    expect(rxHowText({ dose: "1 tab", times: "08:30, 20:30", durationDays: 90 }, w)).toContain("3 oy");
    expect(rxHowText({ dose: "100,0", route: "venaga", durationDays: 5 }, w)).toBe("100,0 · venaga · 5 kun");
    expect(planLines("9. Qonda qand\n\n10) Toʻgʻri ovqatlanish\n- Suv koʻp ichish")).toEqual(["Qonda qand", "Toʻgʻri ovqatlanish", "Suv koʻp ichish"]);
  });
});
