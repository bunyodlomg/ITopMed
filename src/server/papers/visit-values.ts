import { rxDrugLabel, rxHowText, rxPaperLine, type RxPaperWords, type RxWords } from "@/lib/rx";
import { SLOTS } from "@/lib/rx-schedule";
import type { Placeholder } from "../clinic/templates";
import { inScript } from "@/lib/uz-script";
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
  doctor: { specialty: string; contactPhone: string | null; contactTelegram: string | null; membership: { user: { fullName: string } } } | null;
  labsToTake: string[];
  /** The patient's first visit to the clinic ("treated from … to …" on a certificate). */
  careSince?: Date | null;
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
export function vitalsSentence(get: (kind: string) => string | undefined, t: Tr): string {
  const sys = get("SYSTOLIC_BP");
  const dia = get("DIASTOLIC_BP");
  const w = Number(get("WEIGHT"));
  const h = Number(get("HEIGHT"));
  const bmi = w > 0 && h > 0 ? (w / (h / 100) ** 2).toFixed(1) : "";
  const decimal = (x: string) => (t("clinic.paperVitals.decimal") === "," ? x.replace(".", ",") : x);
  return [
    sys ? t("clinic.paperVitals.bp", { v: `${sys}/${dia ?? "—"}` }) : "",
    get("HEART_RATE") ? t("clinic.paperVitals.pulse", { v: get("HEART_RATE")! }) : "",
    get("SPO2") ? t("clinic.paperVitals.spo2", { v: get("SPO2")! }) : "",
    get("TEMPERATURE") ? t("clinic.paperVitals.temp", { v: decimal(get("TEMPERATURE")!) }) : "",
    bmi ? t("clinic.paperVitals.bmi", { v: decimal(bmi) }) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The examination as printed: blanks the doctor's text left for the pressure ("А/Б __/__") get
 * today's measurement, and the measurements are added when the text does not have them.
 */
export function examinationWithVitals(text: string, get: (kind: string) => string | undefined, t: Tr): string {
  const sys = get("SYSTOLIC_BP");
  const dia = get("DIASTOLIC_BP");
  let out = text.trim();
  if (sys) out = out.replace(/_{1,}\s*\/\s*_{1,}/,`${sys}/${dia ?? "—"}`);
  const marker = sys ? `${sys}/` : get("HEART_RATE") ?? "";
  if (marker && out.includes(marker)) return out;
  const line = vitalsSentence(get, t);
  return [out, line].filter(Boolean).join(out && !/[.!?]$/.test(out) ? ". " : " ");
}

/** "1. Trombonet 75 mg (klopidogrel) — 1/2 tabletka — ertalab 08:00, kechqurun 20:00 · ovqatdan keyin · 14 kun · jami 14 tabletka" lines. */
export function prescriptionLines(rx: VisitDoc["encounter"]["prescriptions"], t: Tr): string[] {
  const w = rxWords(t);
  return rx.map((p, i) => `${i + 1}. ${rxDrugLabel(p)} — ${rxHowText(p, w)}`);
}

/** The recommendation lines without any numbering the doctor typed ("1. Tahlillar" → "Tahlillar"). */
export function planLines(plan: string): string[] {
  return plan
    .split("\n")
    .map((l) => l.trim().replace(/^(?:\d{1,2}\s*[.)]\s*|[-•*·]\s+)/, "").trim())
    .filter(Boolean);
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

/**
 * `paperLocale`: the language the paper is printed in. Names and the address follow its Uzbek
 * script (a Cyrillic blank gets "Синовов Учинчи" even when the card was typed in Latin).
 */
export function visitDocumentValues(d: VisitDoc, t: Tr, tz: string, birthDate: string, paperLocale = ""): Partial<Record<Placeholder, string>> {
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
    "note.complaints": d.note?.complaints ?? "",
    "note.history": d.note?.history ?? "",
    "note.examination": examinationWithVitals(d.note?.examination ?? "", latest, t),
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
    "vitals.line": vitalsSentence(latest, t),
    prescriptions: prescriptionLines(rx, t).map(sc).join("\n"),
    "prescriptions.schedule": intakeSchedule(rx),
    // The paper's "Tavsiya": medicines first, then the doctor's recommendations, numbered on as one list.
    // Medicines as the doctor writes them ("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой."), in the paper's script.
    treatment: [...rx.map((p, i) => `${i + 1}. ${sc(rxPaperLine(p, rxPaperWords(t)))}`),...planLines(d.note?.plan ?? "").map((l, i) => `${rx.length + i + 1}. ${l}`)].join("\n"),
    labs: d.labsToTake.map((name) => `!! ${name}`).join("\n"),
    "visit.nextVisit": e.nextVisitDate ? e.nextVisitDate.toISOString().slice(0, 10).split("-").reverse().join(".") : "",
    "doctor.phone": d.doctor?.contactPhone ?? "",
    "doctor.telegram": d.doctor?.contactTelegram ?? "",
    today: dmy(new Date(), tz),
    "care.since": dmy(d.careSince ?? e.startedAt, tz),
  };
}
