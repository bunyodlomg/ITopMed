import { describe, expect, it } from "vitest";
import { asOneTreatmentList, renderDocument, visitPaperScore } from "@/server/clinic/templates";

// The structure of a clinic's own Word blanks (synthetic text).
const visitBlank = "Бемор: {{patient.fullName}}      Сана: {{visit.date}}\nШикояти: {{note.complaints}}\n{{note.examination}}\nТашхис: {{diagnoses.primary}}\nХамрох: {{diagnoses.secondary}}\nАсорати: {{diagnoses.complications}}\n\nТавсия:\n{{prescriptions}}\n{{note.plan}}\n\nВрач: {{doctor.fullName}}";
const certificate = "Бемор: {{patient.fullName}}\nТашхис: {{diagnoses}}\nДаволанди:\n{{prescriptions}}\nТавсия: {{note.plan}}\nСана: {{today}}";

describe("the clinic's paper the visit sheet shows", () => {
  it("is the blank that prints the visit, not a certificate", () => {
    expect(visitPaperScore(visitBlank)).toBeGreaterThan(visitPaperScore(certificate));
    expect(visitPaperScore(visitBlank)).toBeGreaterThanOrEqual(4);
    expect(visitPaperScore(certificate)).toBeLessThan(4);
  });
});

describe("medicines and the doctor's lines under one heading", () => {
  it("print as the doctor's one numbered list", () => {
    expect(asOneTreatmentList(visitBlank)).toContain("Тавсия:\n{{treatment}}\n");
    expect(renderDocument(visitBlank, { treatment: "1. Таб. Брелор.\n2. Парҳез." })).toContain("Тавсия:\n1. Таб. Брелор.\n2. Парҳез.");
  });
  it("stay apart when the blank keeps them apart", () => {
    expect(asOneTreatmentList(certificate)).toBe(certificate);
  });
});

describe("nothing on the paper the visit did not fill", () => {
  const blank = "Shikoyatlar:\n{{note.complaints}}\n\nKo'rik:\n{{note.examination}}\n\nTavsiya:\n{{prescriptions}}\n{{note.plan}}\n\nImzo: ________";
  it("leaves off a heading whose lines all came out empty, and the gap it leaves", () => {
    expect(renderDocument(blank, { "note.examination": "Yurak tonlari ritmik." })).toBe("Ko'rik:\nYurak tonlari ritmik.\n\nImzo: ________");
  });
  it("keeps a heading when one line under it has text", () => {
    expect(renderDocument(blank, { treatment: "1. Parhez." })).toContain("Tavsiya:\n1. Parhez.");
    expect(renderDocument("Ko'rik:\n{{note.examination}}\n{{vitals.line}}", { "vitals.line": "Puls 72." })).toBe("Ko'rik:\nPuls 72.");
  });
});
