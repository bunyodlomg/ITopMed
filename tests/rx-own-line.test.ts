import { describe, expect, it } from "vitest";
import { parseQuickLines } from "@/lib/rx-quick";
import { mergePicked, pickedFor, rxOwnLine, type PickedLine } from "@/lib/rx-own-line";
import type { RxLine } from "@/lib/treatment-assist";

const perDay = (n: number) => `kuniga ${n} mahal`;
const read = (text: string): RxLine | null => {
  const q = parseQuickLines(text)[0];
  if (q?.kind !== "rx") return null;
  const r = q.rx;
  return { drug: r.drug, inn: r.inn, dose: r.dose || "1 tabletka", frequency: perDay(r.perDay ?? 1), route: r.route ?? "", durationDays: r.durationDays ? String(r.durationDays) : "", times: r.times, instructions: r.note, medicineId: "" };
};
const rx = (x: Partial<RxLine>): RxLine => ({ drug: "Брелор 90 мг", inn: "тикагрелор", dose: "1 таб", frequency: perDay(2), route: "", durationDays: "90", times: "08:30, 20:30", instructions: "", medicineId: "m1", ...x });
const pick = (line: RxLine): PickedLine => ({ text: rxOwnLine(line), read: read(rxOwnLine(line)), line });
/** The line as it goes on the sheet after the doctor's correction in the field. */
const after = (line: RxLine, edit: (s: string) => string) => {
  const p = pick(line);
  const text = edit(p.text);
  const now = read(text);
  return mergePicked(text, now, pickedFor(text, now, [p])!, perDay);
};

describe("an earlier medicine brought back into the writing field", () => {
  it("reads as the doctor writes it", () => {
    expect(rxOwnLine(rx({}))).toBe("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30 3 ой");
    expect(rxOwnLine(rx({ drug: "Tivortin", dose: "100,0", times: "", frequency: perDay(1), route: "venaga", durationDays: "5" }))).toBe("Tivortin 100,0 1 mahal venaga 5 kun");
  });

  it("untouched, it is written exactly as before, whatever the text cannot say", () => {
    for (const l of [rx({}), rx({ drug: "Натрий хлор 0,9%-200,0+Изокет 0,1%-5,0", dose: "1 tizim", times: "", frequency: "kerak bo'lganda", route: "venaga tomchilab", instructions: "sekin" }), rx({ drug: "X", dose: "ozgina", frequency: "ba'zan", times: "", durationDays: "" })]) expect(after(l, (s) => `${s} `)).toEqual(l);
  });

  it("only the corrected part changes", () => {
    const l = rx({ instructions: "ovqatdan keyin" });
    expect(after(l, (s) => s.replace("1 таб", "1/2 таб"))).toEqual({ ...l, dose: "1/2 таб" });
    expect(after(l, (s) => s.replace("3 ой", "10 кун"))).toEqual({ ...l, durationDays: "10" });
    // One hour instead of two: once a day, even with "2 маҳал" left in the text.
    expect(after(l, (s) => s.replace("8:30-20:30", "9:00"))).toEqual({ ...l, times: "09:00", frequency: perDay(1) });
    // Another strength: the international name stays (allergy check), the base entry does not.
    expect(after(l, (s) => s.replace("90 мг", "60 мг"))).toEqual({ ...l, drug: "Брелор 60 мг", medicineId: "" });
  });

  it("another medicine typed over it takes nothing from it", () => {
    const now = read("Таб. Конкор 5 мг 1 таб 1 махал 8:00")!;
    expect(pickedFor("Таб. Конкор 5 мг 1 таб 1 махал 8:00", now, [pick(rx({}))])).toBeUndefined();
  });
});
