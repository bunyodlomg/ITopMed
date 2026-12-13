import { describe, expect, it } from "vitest";
import { docxLines, nameKey, parsePaperLines } from "@/lib/docx-paper";
import { synthDocx } from "./helpers/docx";

/** Reading a doctor's own Word paper (synthetic files only). */
const PAPER = [
  "КАРДИОЛОГ КЎРУВИ",
  "Бемор: Синовов Биринчи Намунович, 1962 Сана: 14.03.2025",
  "Шикояти: Бош оғриғи, ҳолсизлик",
  "Анамнез: 5 йилдан бери",
  "Умумий аҳволи қониқарли. А/Б 160/100 мм.сим.уст.",
  "Юрак тонлари бўғиқ.",
  "Ташхис: Гипертония касаллиги II босқич",
  "Ҳамроҳ: Семизлик I даража",
  "Асорати: йўқ",
  "Тавсия:",
  "1. Таб. Бисопролол 5 мг 1 таб 1 маҳал 8:00да 1 ой.",
  "2. Туз чекланган парҳез.",
  "Врач: Намунов Доктор",
];

describe("Word paper import: reading", () => {
  it("reads paragraphs and table cells of a .docx; anything else is not a Word paper", () => {
    expect(docxLines(synthDocx(["Бир", "Икки & уч", "Устун 1|Устун 2"]))).toEqual(["Бир", "Икки & уч", "Устун 1\tУстун 2"]);
    expect(docxLines(new TextEncoder().encode("not a zip"))).toBeNull();
  });

  it("finds the patient, the date and each section of a cardiologist's paper", () => {
    const p = parsePaperLines(docxLines(synthDocx(PAPER))!, "fallback");
    expect(p.title).toBe("КАРДИОЛОГ КЎРУВИ");
    expect(p.date).toBe("2025-03-14");
    expect(p.name).toEqual({ lastName: "Синовов", firstName: "Биринчи", middleName: "Намунович" });
    expect(p.birthYear).toBe(1962);
    expect(p.sections.complaints).toBe("Бош оғриғи, ҳолсизлик");
    expect(p.sections.history).toBe("5 йилдан бери");
    expect(p.sections.examination).toBe("Умумий аҳволи қониқарли. А/Б 160/100 мм.сим.уст.\nЮрак тонлари бўғиқ.");
    expect(p.sections.dxPrimary).toBe("Гипертония касаллиги II босқич");
    expect(p.sections.dxSecondary).toBe("Семизлик I даража");
    expect(p.sections.dxComplication).toBe("йўқ");
    expect(p.sections.plan).toBe("1. Таб. Бисопролол 5 мг 1 таб 1 маҳал 8:00да 1 ой.\n2. Туз чекланган парҳез.");
    expect(p.text).toContain("Врач: Намунов Доктор");
  });

  it("Latin and Russian papers, an age instead of a birth year, a date on its own line", () => {
    const uz = parsePaperLines(["Bemor: Sinovova Ikkinchi, 58 yosh", "Sana: 2.11.2024", "Shikoyati: yurak sanchishi", "Tashxis: YuIK"], "x");
    expect(uz).toMatchObject({ date: "2024-11-02", birthYear: 1966, name: { lastName: "Sinovova", firstName: "Ikkinchi", middleName: "" } });
    expect(uz.sections).toMatchObject({ complaints: "yurak sanchishi", dxPrimary: "YuIK" });
    const ru = parsePaperLines(["Пациент: Тестов Тест Тестович 1970", "05.06.2023", "Жалобы: одышка", "Диагноз: ИБС", "Рекомендации: контроль АД"], "x");
    expect(ru).toMatchObject({ date: "2023-06-05", birthYear: 1970 });
    expect(ru.sections).toMatchObject({ complaints: "одышка", dxPrimary: "ИБС", plan: "контроль АД" });
    expect(parsePaperLines(["Matn"], "fayl.docx")).toMatchObject({ title: "fayl.docx", date: null, name: null });
  });

  it("names match across scripts and spelling variants", () => {
    expect(nameKey("Синовов")).toBe(nameKey("Sinovov"));
    expect(nameKey("Хасанов")).toBe(nameKey("Xasanov"));
    expect(nameKey("Ғуломов")).toBe(nameKey("G'ulomov"));
    expect(nameKey("Abdullayev")).toBe(nameKey("Abdulayev"));
  });
});
