import { describe, expect, it } from "vitest";
import { rxDrugLabel, rxPaperLine, type RxPaperWords } from "@/lib/rx";
import { inScript } from "@/lib/uz-script";
import { examinationWithVitals, planOnItsOwn, vitalsSentence } from "@/server/papers/visit-values";

const cyr: RxPaperWords = {
  tabPrefix: "Таб.",
  tabShort: "таб",
  perDay: (n) => `${n} маҳал`,
  at: (t) => `${t}да`,
  days: (n) => `${n} кун`,
  months: (n) => `${n} ой`,
};
const words: Record<string, string> = {
  "clinic.paperVitals.bp": "А/Б {v} мм.сим.уст.",
  "clinic.paperVitals.pulse": "Пульс {v} та/дақ.",
  "clinic.paperVitals.spo2": "SpO2 {v}%.",
  "clinic.paperVitals.temp": "Т {v} °C.",
  "clinic.paperVitals.bmi": "ИМТ {v} кг/м².",
  "clinic.paperVitals.decimal": ",",
};
const t = (k: string, v?: Record<string, string | number>) => (words[k] ?? k).replace("{v}", String(v?.v ?? ""));

describe("medicines on the doctor's visit paper", () => {
  it("are written the doctor's short way: Tab., dose, times a day, times, course", () => {
    expect(rxPaperLine({ drug: "Брелор 90 мг", dose: "1 таблетка", times: "08:30,20:30", durationDays: 90 }, cyr)).toBe("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой.");
  });
  it("keep a drip or injection without the tablet word", () => {
    expect(rxPaperLine({ drug: "Тиотриазолин", dose: "4,0", route: "венага", durationDays: 5 }, cyr)).toBe("Тиотриазолин 4,0 венага 5 кун.");
  });
});

describe("today's measurements on the paper", () => {
  const vit: Record<string, string> = { SYSTOLIC_BP: "120", DIASTOLIC_BP: "80", HEART_RATE: "86", SPO2: "96", WEIGHT: "80", HEIGHT: "180" };
  const get = (k: string) => vit[k];
  it("make one line: pressure, pulse, SpO2, BMI", () => {
    expect(vitalsSentence(get, t)).toBe("А/Б 120/80 мм.сим.уст. Пульс 86 та/дақ. SpO2 96%. ИМТ 24,7 кг/м².");
  });
  it("fill the pressure blank the doctor's text left, without repeating it, and add the rest (he wrote them in by hand)", () => {
    expect(examinationWithVitals("Юрак тонлари ритмик. А/Б __/__ мм.сим.уст.", get, t)).toBe("Юрак тонлари ритмик. А/Б 120/80 мм.сим.уст. Пульс 86 та/дақ. SpO2 96%. ИМТ 24,7 кг/м².");
  });
  it("fill a measurement's own blank and never repeat one the doctor wrote", () => {
    expect(examinationWithVitals("А/Б 130/85 мм.сим.уст. Ps- __ та. SpO2 97%.", get, t)).toBe("А/Б 130/85 мм.сим.уст. Ps- 86 та. SpO2 97%. ИМТ 24,7 кг/м².");
  });
  it("are added when the examination has none", () => {
    expect(examinationWithVitals("", get, t)).toBe("А/Б 120/80 мм.сим.уст. Пульс 86 та/дақ. SpO2 96%. ИМТ 24,7 кг/м².");
    expect(examinationWithVitals("", () => undefined, t)).toBe("");
  });
});

describe("a medicine's name on the doctor's paper", () => {
  it("does not repeat the INN the doctor already wrote, in either script", () => {
    expect(rxDrugLabel({ drug: "Konkor (бисопролол) 5 mg", inn: "bisoprolol" })).toBe("Konkor (бисопролол) 5 mg");
    expect(rxDrugLabel({ drug: "Konkor 5 mg", inn: "bisoprolol" })).toBe("Konkor 5 mg (bisoprolol)");
  });
  it("is written in the paper's script", () => {
    expect(inScript("uz-Cyrl", "Konkor 5 mg ovqatdan keyin")).toBe("Конкор 5 мг овқатдан кейин");
  });
});

describe("the recommendations printed on their own", () => {
  it("number from 1 again (on the sheet they went on after the medicines)", () => {
    expect(planOnItsOwn("Yurish kuniga 30 daqiqa\n2. Parhez: tuz 5 g\n3. Qayta ko'rik")).toBe("1. Yurish kuniga 30 daqiqa\n2. Parhez: tuz 5 g\n3. Qayta ko'rik");
    expect(planOnItsOwn("2. Parhez\n3. Nazorat")).toBe("1. Parhez\n2. Nazorat");
  });
  it("keep plain text as written", () => {
    expect(planOnItsOwn("Parhez, yurish.\nNazorat.")).toBe("Parhez, yurish.\nNazorat.");
  });
});

import { numberPlan } from "@/lib/plan-number";
describe("the paper's recommendations as one numbered list", () => {
  it("numbers every line on after the medicines, as it prints", () => {
    expect(numberPlan("1. Konkor\nYurish kuniga 30 daqiqa\n2. Natriy xlorid\n\n3. Parhez", 1)).toBe("2. Konkor\n3. Yurish kuniga 30 daqiqa\n4. Natriy xlorid\n5. Parhez");
  });
  it("leaves plain text alone when no medicine is above it", () => {
    expect(numberPlan("Parhez va yurish.", 0)).toBe("Parhez va yurish.");
    expect(numberPlan("", 2)).toBe("");
  });
});
