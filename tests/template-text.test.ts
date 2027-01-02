import { describe, expect, it } from "vitest";
import { planLineText } from "@/lib/plan-number";
import { parseQuickLine } from "@/lib/rx-quick";
import type { RxSchemeItem } from "@/lib/rx-scheme";
import { readTreatment, rememberLine, treatmentText, type TreatmentMemory } from "@/lib/template-text";
import type { RxLine } from "@/lib/treatment-assist";

// A treatment template as one text, like the paper (synthetic data).
const perDay = (n: number) => `kuniga ${n} mahal`;
const read = (text: string): RxLine | null => {
  const q = parseQuickLine(text);
  if (q?.kind !== "rx") return null;
  const r = q.rx;
  return { drug: r.drug, inn: r.inn, dose: r.dose || "1 tabletka", frequency: perDay(r.perDay ?? 1), route: r.route ?? "", durationDays: r.durationDays ? String(r.durationDays) : "", times: r.times, instructions: r.note, medicineId: "" };
};
const empty: TreatmentMemory = { picked: [], advice: [] };
const short = (text: string, m = empty) => readTreatment(text, read, m, perDay).map((l) => (l.kind === "rx" ? `rx ${l.line.drug}` : `advice ${l.text}`));

describe("a treatment template written as text", () => {
  it("reads a pasted paper: numbers and headings go, medicines and advice are told apart", () => {
    expect(short("Davolash:\n1. Konkor 5 mg 1 tab 1 mahal 8:00 30 kun\n\n2) Tivortin 100,0 venaga 5 kun\nTavsiyalar:\n- Tuzsiz parhez")).toEqual(["rx Konkor 5 mg", "rx Tivortin", "advice Tuzsiz parhez"]);
  });

  it("a strength with a point is not taken for the line's number", () => {
    expect(short("0.9% Natriy xlorid 200,0 venaga 3 kun")[0]).toBe("rx 0.9% Natriy xlorid");
    expect([planLineText("0.9% eritma"), planLineText("1.Parhez"), planLineText("12) EKG")]).toEqual(["0.9% eritma", "Parhez", "EKG"]);
  });

  it("a stored template opens as text and, untouched, is stored again exactly as it was", () => {
    const items: RxSchemeItem[] = [
      { drug: "0.9% Natriy xlorid + Kaliy", dose: "1 tizim", frequency: "har kuni, shifokor nazoratida", route: "venaga", durationDays: "5", instructions: "sekin, qon bosimi nazoratida" },
      { drug: "Bisoprolol 5 mg", inn: "bisoprolol", dose: "1/2 tabletka", frequency: "kuniga 1 marta", times: "08:00", durationDays: "30" },
      { drug: "Bisoprolol 5 mg", inn: "bisoprolol", dose: "1 tabletka", frequency: "kuniga 1 marta", times: "20:00" },
    ];
    const plan = "EKG 10 kundan keyin\nTuzsiz parhez";
    const s = treatmentText(items, plan, read);
    const lines = readTreatment(s.text, read, s, perDay);
    const meds = lines.flatMap((l) => (l.kind === "rx" ? [Object.fromEntries(Object.entries(l.line).filter(([, v]) => v))] : []));
    expect(meds).toEqual(items);
    expect(lines.flatMap((l) => (l.kind === "advice" ? [l.text] : [])).join("\n")).toBe(plan);
  });

  it("one line corrected changes only what was corrected; a line taken out is gone", () => {
    const s = treatmentText([{ drug: "Konkor 5 mg", inn: "bisoprolol", dose: "1 tab", frequency: "kuniga 1 marta", times: "08:00", durationDays: "30" }, { drug: "Aspirin 100 mg", dose: "1 tab", frequency: "kuniga 1 marta" }], "", read);
    const [first] = s.text.split("\n");
    const [l, ...rest] = readTreatment(first!.replace("1 oy", "10 kun"), read, s, perDay);
    expect(rest).toEqual([]);
    expect(l).toMatchObject({ kind: "rx", line: { drug: "Konkor 5 mg", inn: "bisoprolol", durationDays: "10", times: "08:00" } });
  });

  it("the doctor's own medicine comes whole; a line called advice stays advice", () => {
    const own: RxLine = { drug: "Brelor 90", inn: "tikagrelor", dose: "1 tab", frequency: perDay(2), route: "", durationDays: "90", times: "08:30, 20:30", instructions: "ovqatdan keyin", medicineId: "m" };
    const p = rememberLine(own, read);
    expect(readTreatment(p.text, read, { picked: [p], advice: [] }, perDay)).toMatchObject([{ kind: "rx", line: own }]);
    expect(short("Piyoda yurish 2 mahal", empty)).toEqual(["rx Piyoda yurish"]);
    expect(short("2. Piyoda yurish 2 mahal", { picked: [], advice: ["Piyoda yurish 2 mahal"] })).toEqual(["advice Piyoda yurish 2 mahal"]);
  });
});
