import { rxDrugLabel, rxHowText, rxPaperLine, type RxPaperWords, type RxWords } from "@/lib/rx";
import { SLOTS } from "@/lib/rx-schedule";
import type { Placeholder } from "../clinic/templates";
import { inScript } from "@/lib/uz-script";
import { planLineText } from "@/lib/plan-number";
import { labItemName } from "@/lib/lab-catalog";
import { instantToLocalDate, zoneOffsetMs } from "../scheduling/time";

/**
 * The values of a visit document's {{placeholders}}: one place for the print
 * page and the PDF / Word file sent to the patient, so both always say the same.
 */

/** A translator with plain string keys (next-intl's `t` or `createTranslator`). */
export type Tr = (key: string, values?: Record<string, string | number>) => string;

/** Dates on medical paperwork in Uzbekistan: DD.MM.YYYY. */
export const dmy = (d: Date, tz: string) => instantToLocalDate(d, tz).split("-").reverse().join(".");
/** "14:05" in the clinic's time zone. */
export const hm = (d: Date, tz: string) => new Date(d.getTime() + zoneOffsetMs(d, tz)).toISOString().slice(11, 16);
/** Birth dates are calendar dates (stored at UTC midnight). */
export const birthText = (d: Date, yearOnly?: boolean) => (yearOnly ? String(d.getUTCFullYear()) : d.toISOString().slice(0, 10).split("-").reverse().join("."));

interface VisitDoc {
  encounter: {
    startedAt: Date;
    nextVisitDate: Date | null;
    patient: { lastName: string; firstName: string; middleName: string | null; birthDate: Date; birthYearOnly?: boolean; mrn: string; sex: string; address: string | null };
    diagnoses: { kind: string; status?: string; description: string; icd10Code: string | null }[];
    vitals: { kind: string; value: { toString(): string }; measuredAt: Date }[];
    prescriptions: { status: string; drug: string; inn: string | null; dose: string; frequency: string | null; route: string | null; durationDays: number | null; times: string | null; instructions?: string | null }[];
  };
  note: { complaints: string | null; history: string | null; examination: string | null; assessment: string | null; plan: string | null } | null;
  tenant: { name: string; legalName: string | null; address: string | null; contactPhone: string | null };
  doctor: { specialty: string; contactPhone: string | null; contactTelegram: string | null; paperName?: string | null; phoneMessengers?: boolean; membership: { user: { fullName: string } } } | null;
  labsToTake: string[];
  labItems?: string[];
  labNote?: string;
  bring?: string[];
  nextNote?: string;
  /** The patient's first visit to the clinic ("treated from … to …" on a certificate). */
  careSince?: Date | null;
}

/** Every test to take, named in the paper's language: the laboratory's orders, the referral's ticks and what the doctor wrote beside them. */
export function labNames(d: Pick<VisitDoc, "labsToTake" | "labItems" | "labNote">, t: Tr): string[] {
  const written = (d.labNote ?? "").split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  return [...new Set([...d.labsToTake, ...(d.labItems ?? []).map((k) => labItemName(k, t)), ...written])];
}

/** "15.12.2026. Olib keling: …": the day and what the plan asks for. */
export function nextVisitText(d: Pick<VisitDoc, "bring" | "nextNote"> & { encounter: { nextVisitDate: Date | null } }, t: Tr): string {
  const day = d.encounter.nextVisitDate ? d.encounter.nextVisitDate.toISOString().slice(0, 10).split("-").reverse().join(".") : "";
  const bring = (d.bring ?? []).map((k) => labItemName(k, t)).join(", ");
  return [day, bring ? t("clinic.rx.bring", { list: bring }) : "", (d.nextNote ?? "").replace(/\s+/g, " ").trim()].filter(Boolean).join(". ");
}

export const fullName = (p: { lastName: string; firstName: string; middleName?: string | null }) => [p.lastName, p.firstName, p.middleName].filter(Boolean).join(" ");

/** The prescription sentence's words in the paper's language. */
export function rxWords(t: Tr): RxWords {
  return {
    slot: Object.fromEntries(SLOTS.map((x) => [x, t(`clinic.rx.slot.${x}`)])) as RxWords["slot"],
    perDay: (count) => t("clinic.rx.perDay", { count }),
    days: (count) => t("clinic.rx.days", { count }),
    months: (count) => t("clinic.rx.months", { count }),
    total: (amount, unit) => t("clinic.rx.totalShort", { amount, unit: unit || t("clinic.rx.tabletWord") }),
  };
}

/** The doctor's short way of writing a medicine on a visit paper, in the paper's language. */
export function rxPaperWords(t: Tr): RxPaperWords {
  return {
    tabPrefix: t("clinic.rx.paper.tabPrefix"),
    tabShort: t("clinic.rx.paper.tabShort"),
    perDay: (count) => t("clinic.rx.paper.perDay", { count }),
    at: (times) => t("clinic.rx.paper.at", { times }),
    days: (count) => t("clinic.rx.days", { count }),
    months: (count) => t("clinic.rx.months", { count }),
  };
}

/**
 * Today's measurements as the doctor writes them on the paper
 * ("А/Б 120/80 мм.сим.уст. Пульс 86 та/дақ. SpO2 96%. ИМТ 24,6 кг/м²."). Empty when nothing was measured.
 */
type VitalPart = "bp" | "pulse" | "spo2" | "temp" | "bmi";

function vitalValues(get: (kind: string) => string | undefined, t: Tr): Record<VitalPart, string> {
  const sys = get("SYSTOLIC_BP");
  const dia = get("DIASTOLIC_BP");
  const w = Number(get("WEIGHT"));
  const h = Number(get("HEIGHT"));
  const bmi = w > 0 && h > 0 ? (w / (h / 100) ** 2).toFixed(1) : "";
  const decimal = (x: string) => (t("clinic.paperVitals.decimal") === "," ? x.replace(".", ",") : x);
  return {
    bp: sys ? `${sys}/${dia ?? "—"}` : "",
    pulse: get("HEART_RATE") ?? "",
    spo2: get("SPO2") ?? "",
    temp: get("TEMPERATURE") ? decimal(get("TEMPERATURE")!) : "",
    bmi: bmi ? decimal(bmi) : "",
  };
}

const VITAL_PARTS: VitalPart[] = ["bp", "pulse", "spo2", "temp", "bmi"];

export function vitalsSentence(get: (kind: string) => string | undefined, t: Tr, skip: ReadonlySet<VitalPart> = new Set()): string {
  const v = vitalValues(get, t);
  return VITAL_PARTS.filter((k) => v[k] && !skip.has(k))
    .map((k) => t(`clinic.paperVitals.${k}`, { v: v[k] }))
    .join(" ");
}

/** How the doctor's own text names each measurement (either script, Russian, English, short forms). */
const VITAL_WORDS: Record<Exclude<VitalPart, "bp">, string> = {
  pulse: "пульс|puls|pulse|ps|юқс|юкс|чсс|yuqs|hr",
  spo2: "spo2|spo₂|сатурация|saturatsiya",
  temp: "температура|ҳарорат|харорат|harorat|temp|t°|т°",
  bmi: "имт|imt|bmi|итм",
};

/**
 * The examination as printed: blanks the doctor's text left for a measurement ("А/Б __/__",
 * "Пульс __") get today's value, and every measurement the text does not have yet (pulse, SpO2,
 * BMI…) is added after it, so the doctor need not write them in by hand.
 */
export function examinationWithVitals(text: string, get: (kind: string) => string | undefined, t: Tr, append = true): string {
  const v = vitalValues(get, t);
  let out = text.trim();
  const have = new Set<VitalPart>();
  if (v.bp) out = out.replace(/_{1,}\s*\/\s*_{1,}/, v.bp);
  // A pressure already written ("130/85"), the doctor's own or the filled blank.
  if (/(^|\D)\d{2,3}\s*\/\s*\d{2,3}(\D|$)/.test(out)) have.add("bp");
  for (const [k, words] of Object.entries(VITAL_WORDS) as [Exclude<VitalPart, "bp">, string][]) {
    // A word for it followed by a blank gets the value; followed by a number, it is there already.
    const blank = new RegExp(`(^|[^\\p{L}])((?:${words})\\s*[-:–—]?\\s*)(?:_{2,}|…+|\\.{3,})`, "iu");
    if (v[k] && blank.test(out)) {
      out = out.replace(blank, `$1$2${v[k]}`);
      have.add(k);
    } else if (new RegExp(`(^|[^\\p{L}])(?:${words})\\s*[-:–—]?\\s*\\d`, "iu").test(out)) have.add(k);
  }
  const line = append ? vitalsSentence(get, t, have) : "";
  return [out, line].filter(Boolean).join(out && !/[.!?]$/.test(out) ? ". " : " ");
}

/** "1. Trombonet 75 mg (klopidogrel) — 1/2 tabletka — ertalab 08:00, kechqurun 20:00 · ovqatdan keyin · 14 kun · jami 14 tabletka" lines. */
export function prescriptionLines(rx: VisitDoc["encounter"]["prescriptions"], t: Tr): string[] {
  const w = rxWords(t);
  return rx.map((p, i) => `${i + 1}. ${rxDrugLabel(p)} — ${rxHowText(p, w)}`);
}

/** The recommendation lines without any numbering the doctor typed ("1. Tahlillar" → "Tahlillar"). */
export function planLines(plan: string): string[] {
  return plan.split("\n").map(planLineText).filter(Boolean);
}

/**
 * The recommendations printed on their own (the medicines elsewhere on the paper): a numbered list
 * starts at 1 again, though on the sheet it went on after the medicines. Plain text stays as written.
 */
export function planOnItsOwn(plan: string): string {
  if (!/^\s*\d{1,2}\s*[.)]\s/m.test(plan)) return plan.trim();
  return planLines(plan)
    .map((l, i) => `${i + 1}. ${l}`)
    .join("\n");
}

/** "08:00 — Veroshpiron 25 mg (spironolakton), 1/2 tabletka" lines, by time of day; medicines without times are not listed here. */
export function intakeSchedule(rx: { drug: string; inn: string | null; dose: string; times: string | null }[]): string {
  const byTime = new Map<string, string[]>();
  for (const p of rx) for (const time of (p.times ?? "").split(",").map((x) => x.trim()).filter(Boolean)) byTime.set(time, [...(byTime.get(time) ?? []), `${rxDrugLabel(p)}, ${p.dose}`]);
  return [...byTime.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([time, list]) => `${time} — ${list.join("; ")}`)
    .join("\n");
}

/** What an A4 visit paper shows in blocks of its own instead of in the text. */
export interface PaperLayout {
  vitalsTable?: boolean;
  nextBlock?: boolean;
  /** The short paper: what was said and seen stays in the record only. */
  short?: boolean;
}

/**
 * `paperLocale`: the language the paper is printed in. Names and the address follow its Uzbek
 * script (a Cyrillic blank gets "Синовов Учинчи" even when the card was typed in Latin).
 */
export function visitDocumentValues(d: VisitDoc, t: Tr, tz: string, birthDate: string, paperLocale = "", layout: PaperLayout = {}): Partial<Record<Placeholder, string>> {
  const e = d.encounter;
  const sc = (x: string) => inScript(paperLocale, x);
  const active = e.diagnoses.filter((x) => x.status === "ACTIVE" || x.status === undefined);
  const dx = (kind: string) =>
    active
      .filter((x) => x.kind === kind)
      .map((x) => (x.icd10Code ? `${x.description} (${x.icd10Code})` : x.description))
      .join("; ");
  const latest = (kind: string) => [...(e.vitals ?? [])].filter((v) => v.kind === kind).sort((a, b) => +b.measuredAt - +a.measuredAt)[0]?.value.toString().replace(/\.0+$/, "");
  const sys = latest("SYSTOLIC_BP");
  const dia = latest("DIASTOLIC_BP");
  const visitYear = Number(instantToLocalDate(e.startedAt, tz).slice(0, 4));
  const rx = e.prescriptions.filter((p) => p.status === "ACTIVE");
  return {
    "patient.fullName": sc(fullName(e.patient)),
    "patient.birthDate": birthDate,
    "patient.mrn": e.patient.mrn,
    "patient.sex": t(`sex.${e.patient.sex}`),
    "patient.age": String(visitYear - e.patient.birthDate.getUTCFullYear()),
    "patient.address": sc(e.patient.address ?? ""),
    "visit.date": dmy(e.startedAt, tz),
    "doctor.fullName": sc(d.doctor?.membership.user.fullName ?? ""),
    "doctor.specialty": d.doctor ? t(`specialties.${d.doctor.specialty}`) : "",
    "clinic.name": d.tenant.legalName ?? d.tenant.name,
    "clinic.address": d.tenant.address ?? "",
    "clinic.phone": d.tenant.contactPhone ?? "",
    "note.complaints": layout.short ? "" : (d.note?.complaints ?? ""),
    "note.history": layout.short ? "" : (d.note?.history ?? ""),
    // With the measurements table on the paper, the text only gets its blanks filled ("А/Б __/__").
    "note.examination": layout.short ? "" : examinationWithVitals(d.note?.examination ?? "", latest, t, !layout.vitalsTable),
    "note.assessment": d.note?.assessment ?? "",
    "note.plan": planOnItsOwn(d.note?.plan ?? ""),
    diagnoses: active.map((x) => (x.icd10Code ? `${x.icd10Code} — ${x.description}` : x.description)).join("\n"),
    "diagnoses.primary": dx("PRIMARY"),
    "diagnoses.secondary": dx("SECONDARY"),
    "diagnoses.complications": dx("COMPLICATION"),
    "vitals.bp": sys ? `${sys}/${dia ?? "—"}` : "",
    "vitals.pulse": latest("HEART_RATE") ?? "",
    "vitals.weight": latest("WEIGHT") ?? "",
    "vitals.height": latest("HEIGHT") ?? "",
    "vitals.spo2": latest("SPO2") ?? "",
    "vitals.line": layout.short ? "" : vitalsSentence(latest, t),
    prescriptions: prescriptionLines(rx, t).map(sc).join("\n"),
    "prescriptions.schedule": intakeSchedule(rx),
    // The paper's "Tavsiya": medicines first, then the doctor's recommendations, numbered on as one list.
    // Medicines as the doctor writes them ("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой."), in the paper's script.
    treatment: [...rx.map((p, i) => `${i + 1}. ${sc(rxPaperLine(p, rxPaperWords(t)))}`),...planLines(d.note?.plan ?? "").map((l, i) => `${rx.length + i + 1}. ${l}`)].join("\n"),
    labs: labNames(d, t).map((name) => `!! ${name}`).join("\n"),
    // The paper's own "next visit" block says it then (with the time, the turn and what will be done).
    "visit.nextVisit": layout.nextBlock ? "" : nextVisitText(d, t),
    "doctor.phone": d.doctor?.contactPhone ?? "",
    "doctor.telegram": d.doctor?.contactTelegram ?? "",
    today: dmy(new Date(), tz),
    "care.since": dmy(d.careSince ?? e.startedAt, tz),
  };
}

/** The doctor's name, phone and Telegram for the paper's bottom corner, in the paper's script; null without a phone or a Telegram. */
export function doctorContact(doctor: VisitDoc["doctor"], paperLocale: string): { name: string; phone: string | null; telegram: string | null; messengers: boolean } | null {
  if (!doctor?.contactPhone && !doctor?.contactTelegram) return null;
  return { name: inScript(paperLocale, doctor.paperName ?? doctor.membership.user.fullName), phone: doctor.contactPhone || null, telegram: doctor.contactTelegram || null, messengers: Boolean(doctor.contactPhone && doctor.phoneMessengers) };
}

/** A visit paper's text in two: the patient (up to the first gap) and the rest, so that the measurements end above the diagnosis. */
export function patientPart(text: string): [head: string, rest: string] {
  const gap = text.search(/\n[ \t]*\n/);
  const cut = gap > 0 ? gap : text.indexOf("\n");
  return cut > 0 ? [text.slice(0, cut), text.slice(cut).replace(/^\s*\n/, "")] : [text, ""];
}

/** The latest value of each measurement kind as a number (for the paper's table). */
export function latestVitals(vitals: { kind: string; value: { toString(): string }; measuredAt: Date }[]): (kind: string) => number | undefined {
  const map = new Map<string, number>();
  for (const v of [...vitals].sort((a, b) => +b.measuredAt - +a.measuredAt)) if (!map.has(v.kind)) map.set(v.kind, Number(v.value.toString()));
  return (kind) => map.get(kind);
}

/**
 * The paper's "next visit" block: the doctor's date, the booked time and turn when the program
 * booked it, the services planned for then and the tests to take before. Null when there is nothing.
 */
export function nextVisitView(
  d: { encounter: { nextVisitDate: Date | null }; returnVisit?: { startsAt: Date; turn: number } | null; nextServices?: string[]; bring?: string[]; nextNote?: string },
  t: Tr,
  tz: string,
): { date: string; time: string | null; turn: number | null; services: string[]; labs: string[]; note: string } | null {
  const booked = d.returnVisit ?? null;
  const date = booked ? dmy(booked.startsAt, tz) : d.encounter.nextVisitDate ? d.encounter.nextVisitDate.toISOString().slice(0, 10).split("-").reverse().join(".") : "";
  const services = d.nextServices ?? [];
  const labs = (d.bring ?? []).map((k) => labItemName(k, t));
  const note = (d.nextNote ?? "").replace(/\s+/g, " ").trim();
  if (!date && !services.length && !labs.length && !note) return null;
  return { date, time: booked ? hm(booked.startsAt, tz) : null, turn: booked?.turn ?? null, services, labs, note };
}
