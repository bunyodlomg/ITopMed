import { planLineText } from "./plan-number";
import { parseQuickLine } from "./rx-quick";
import { mergePicked, pickedFor, rxOwnLine, type PickedLine } from "./rx-own-line";
import type { RxSchemeItem } from "./rx-scheme";
import type { RxLine } from "./treatment-assist";

/**
 * A treatment template as one text, the way the doctor writes it on paper: a line for each medicine, then
 * the recommendations. The same text comes back when the template is opened again, and a line nobody
 * touched keeps the medicine exactly as it was stored (see rx-own-line.ts).
 */
export type TreatmentLine = { source: string } & ({ kind: "rx"; line: RxLine } | { kind: "advice"; text: string });

export interface TreatmentMemory {
  /** Medicines whose lines were put into the text, whole. */
  picked: PickedLine[];
  /** Lines that are recommendations although they read like a medicine ("EKG 10 kundan keyin"). */
  advice: readonly string[];
}

/** Reads one line as a medicine; null = not one. */
export type ReadRx = (line: string) => RxLine | null;

const squeeze = (x: string) => x.replace(/\s+/g, " ").trim();
export const adviceKey = (line: string) => squeeze(planLineText(line));

/** Only a heading of the paper, not a treatment ("Davolash:", "Тавсия:"). */
const HEADING = /^(?:davolash|dorilar|tavsiya(?:lar)?|даволаш|дорилар|тавсия(?:лар)?|лечение|рекомендации|назначения|treatment|recommendations|rp)\s*[:.]?$/i;

export function readTreatment(text: string, read: ReadRx, m: TreatmentMemory, perDay: (n: number) => string): TreatmentLine[] {
  const forced = new Set(m.advice);
  return text.split(/\r?\n/).flatMap((raw): TreatmentLine[] => {
    const source = adviceKey(raw);
    if (!source || HEADING.test(source)) return [];
    if (forced.has(source)) return [{ source, kind: "advice", text: source }];
    const now = read(source);
    const from = pickedFor(source, now, m.picked);
    const line = from ? mergePicked(source, now, from, perDay) : now;
    return [line ? { source, kind: "rx", line } : { source, kind: "advice", text: source }];
  });
}

/** One stored medicine as a line of the text, remembered whole. */
export function rememberLine(line: RxLine, read: ReadRx): PickedLine {
  const text = adviceKey(rxOwnLine(line));
  return { text, read: read(text), line };
}

/** The stored template as text, with what its lines stand for. */
export function treatmentText(items: RxSchemeItem[], plan: string, read: ReadRx): { text: string } & TreatmentMemory {
  const picked = items.map((it) => rememberLine({ drug: it.drug, inn: it.inn ?? "", dose: it.dose, frequency: it.frequency, route: it.route ?? "", durationDays: it.durationDays ?? "", times: it.times ?? "", instructions: it.instructions ?? "", medicineId: "" }, read));
  const advice = plan.split("\n").map(adviceKey).filter(Boolean);
  return { text: [...picked.map((p) => p.text), ...advice].join("\n"), picked, advice };
}

/** Whether the line would be read as a medicine by itself. */
export const readsAsMedicine = (source: string) => parseQuickLine(source)?.kind === "rx";
