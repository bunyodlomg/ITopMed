import type { TemplateField } from "./diagnostic-template";

/**
 * Derived echocardiography values, computed from what the doctor measured so
 * they are not worked out by hand. Standard formulas only; the doctor sees
 * every result in its field and may overwrite it. A template takes part by
 * using these field keys (Farhod MedServis's echo form does):
 *
 *   lvedd, lvesd (KDR, KSR)   -> edv, esv (Teichholz: V = 7 / (2.4 + D) * D^3, D in cm)
 *   edv, esv                  -> efTeich = (EDV - ESV) / EDV * 100, sv = EDV - ESV
 *   lvedd, lvesd              -> fs = (KDR - KSR) / KDR * 100
 *   sv, hr                    -> co = SV * HR / 1000 (l/min)
 *   mvE, mvA / tvE, tvA       -> mvEA / tvEA = E / A
 *   ivs, lvedd, lvpw          -> lvMass = 0.8 * 1.04 * ((IVS + KDR + PW)^3 - KDR^3) + 0.6 (ASE, cm -> g)
 *   lvMass, bsa               -> lvMassIndex = mass / BSA
 *
 * Thyroid ultrasound (same mechanism, the clinic's thyroid blank):
 *   rl/ll Length, Thickness, Width -> volume = 0.479 * (L*T*W right + L*T*W left), cm³ (Brunn ellipsoid)
 *
 * Prostate (abdominal / kidney blanks), the ellipsoid volume the machines use:
 *   prLength, prThickness, prWidth -> prVolume = 0.52 * L * T * W, cm³
 * Testes (scrotal blank), the same ellipsoid:
 *   rtLength, rtThickness, rtWidth -> rtVolume (and lt* -> ltVolume) = 0.52 * L * T * W, cm³
 *
 * ECG / echo: qt, hr -> qtc = QT / sqrt(RR), RR = 60 / HR s (Bazett), ms.
 *
 * Pregnancy blanks (dates written "dd.mm.yyyy", the study date is today):
 *   lmp -> edd = LMP + 280 days (Naegele), ga = weeks+days since the LMP ("12+3")
 *   bpd, hc, ac, fl (mm) -> efw, g (Hadlock 1985, four parameters:
 *     log10 EFW = 1.3596 - 0.00386 AC*FL + 0.0064 HC + 0.00061 BPD*AC + 0.0424 AC + 0.174 FL, cm)
 *
 * Lengths are read in the unit of the template field ("mm" or "sm"/"cm").
 * Synonyms: edd = lvedd, esd = lvesd, lvmi = lvMassIndex (the Cyrillic form file).
 */

type Values = Record<string, string>;

interface Rule {
  target: string;
  needs: string[];
  digits: number;
  /** A number (formatted with `digits`) or ready text (dates, "12+3"). */
  calc: (v: (key: string) => number, raw: (key: string) => string, today: Date) => number | string | null;
}

const DAY = 86_400_000;

/** "dd.mm.yyyy" (also "/" or "-", two-digit year = 20yy) as a UTC date, or null. */
export function parsePaperDate(s: string): Date | null {
  const m = /^\s*(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})\s*$/.exec(s);
  if (!m) return null;
  const y = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  const d = new Date(Date.UTC(y, Number(m[2]) - 1, Number(m[1])));
  return d.getUTCDate() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 ? d : null;
}

const paperDate = (d: Date) => `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${d.getUTCFullYear()}`;

/** Days from the LMP to today (local calendar date), when it is a plausible pregnancy (up to 44 weeks). */
function daysSinceLmp(lmp: string, today: Date): number | null {
  const d = parsePaperDate(lmp);
  if (!d) return null;
  const t = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((t - d.getTime()) / DAY);
  return days >= 0 && days <= 44 * 7 ? days : null;
}

const toNumber = (s: string | undefined) => (s === undefined ? NaN : Number(s.trim().replace(",", ".")));

const teichholz = (dCm: number) => (7 / (2.4 + dCm)) * dCm ** 3;

const RULES: Rule[] = [
  { target: "edv", needs: ["lvedd"], digits: 0, calc: (v) => teichholz(v("lvedd")) },
  { target: "esv", needs: ["lvesd"], digits: 0, calc: (v) => teichholz(v("lvesd")) },
  { target: "efTeich", needs: ["edv", "esv"], digits: 0, calc: (v) => (v("edv") > 0 ? ((v("edv") - v("esv")) / v("edv")) * 100 : null) },
  { target: "sv", needs: ["edv", "esv"], digits: 0, calc: (v) => v("edv") - v("esv") },
  { target: "fs", needs: ["lvedd", "lvesd"], digits: 0, calc: (v) => (v("lvedd") > 0 ? ((v("lvedd") - v("lvesd")) / v("lvedd")) * 100 : null) },
  { target: "co", needs: ["sv", "hr"], digits: 1, calc: (v) => (v("sv") * v("hr")) / 1000 },
  { target: "mvEA", needs: ["mvE", "mvA"], digits: 2, calc: (v) => (v("mvA") > 0 ? v("mvE") / v("mvA") : null) },
  { target: "tvEA", needs: ["tvE", "tvA"], digits: 2, calc: (v) => (v("tvA") > 0 ? v("tvE") / v("tvA") : null) },
  { target: "lvMass", needs: ["ivs", "lvedd", "lvpw"], digits: 0, calc: (v) => 0.8 * 1.04 * ((v("ivs") + v("lvedd") + v("lvpw")) ** 3 - v("lvedd") ** 3) + 0.6 },
  { target: "lvMassIndex", needs: ["lvMass", "bsa"], digits: 0, calc: (v) => (v("bsa") > 0 ? v("lvMass") / v("bsa") : null) },
  // Thyroid: both lobes as ellipsoids (isthmus not counted, as is usual).
  {
    target: "volume",
    needs: ["rlLength", "rlThickness", "rlWidth", "llLength", "llThickness", "llWidth"],
    digits: 1,
    calc: (v) => 0.479 * (v("rlLength") * v("rlThickness") * v("rlWidth") + v("llLength") * v("llThickness") * v("llWidth")),
  },
  // Prostate: ellipsoid volume (0.52 = π/6).
  { target: "prVolume", needs: ["prLength", "prThickness", "prWidth"], digits: 1, calc: (v) => 0.52 * v("prLength") * v("prThickness") * v("prWidth") },
  // Testes: the same ellipsoid.
  { target: "rtVolume", needs: ["rtLength", "rtThickness", "rtWidth"], digits: 1, calc: (v) => 0.52 * v("rtLength") * v("rtThickness") * v("rtWidth") },
  { target: "ltVolume", needs: ["ltLength", "ltThickness", "ltWidth"], digits: 1, calc: (v) => 0.52 * v("ltLength") * v("ltThickness") * v("ltWidth") },
  // QT corrected for heart rate (Bazett).
  { target: "qtc", needs: ["qt", "hr"], digits: 0, calc: (v) => (v("hr") > 0 && v("qt") > 0 ? v("qt") / Math.sqrt(60 / v("hr")) : null) },
  // Pregnancy: due date and gestational age from the first day of the last period.
  { target: "edd", needs: ["lmp"], digits: 0, calc: (_v, raw, today) => (daysSinceLmp(raw("lmp"), today) === null ? null : paperDate(new Date(parsePaperDate(raw("lmp"))!.getTime() + 280 * DAY))) },
  { target: "ga", needs: ["lmp"], digits: 0, calc: (_v, raw, today) => { const d = daysSinceLmp(raw("lmp"), today); return d === null ? null : `${Math.floor(d / 7)}+${d % 7}`; } },
  // Estimated fetal weight, Hadlock (BPD, HC, AC, FL in cm).
  {
    target: "efw",
    needs: ["bpd", "hc", "ac", "fl"],
    digits: 0,
    calc: (v) => {
      const [bpd, hc, ac, fl] = [v("bpd"), v("hc"), v("ac"), v("fl")];
      if (!(bpd > 0 && hc > 0 && ac > 0 && fl > 0)) return null;
      return 10 ** (1.3596 - 0.00386 * ac * fl + 0.0064 * hc + 0.00061 * bpd * ac + 0.0424 * ac + 0.174 * fl);
    },
  },
];

/** Inputs read as text (dates), not as numbers. */
const TEXT_INPUTS = new Set(["lmp"]);

/** Other keys a template may use for the same value. */
const ALIASES: Record<string, string[]> = {
  lvedd: ["edd"], lvesd: ["esd"], lvMassIndex: ["lvmi"],
  prLength: ["prostLen"], prThickness: ["prostAp"], prWidth: ["prostWid"], prVolume: ["prostVol"],
  // The importable pack (docs/klinikalar) names the thyroid lobes and the testes its own way.
  rlLength: ["rightLen"], rlThickness: ["rightThick"], rlWidth: ["rightWid"],
  llLength: ["leftLen"], llThickness: ["leftThick"], llWidth: ["leftWid"],
  rtLength: ["rLen"], rtThickness: ["rThick"], rtWidth: ["rWid"], rtVolume: ["rVol"],
  ltLength: ["lLen"], ltThickness: ["lThick"], ltWidth: ["lWid"], ltVolume: ["lVol"],
};

/** The template's own key for a value (the canonical key or one of its synonyms), if it has one. */
function keyIn(keys: ReadonlySet<string>, canonical: string): string | undefined {
  return [canonical, ...(ALIASES[canonical] ?? [])].find((k) => keys.has(k));
}

/** Keys that hold a length: their value is converted to cm before a formula uses it. */
const LENGTH_KEYS = new Set([
  "lvedd", "lvesd", "ivs", "lvpw", "rlLength", "rlThickness", "rlWidth", "llLength", "llThickness", "llWidth", "prLength", "prThickness", "prWidth",
  "rtLength", "rtThickness", "rtWidth", "ltLength", "ltThickness", "ltWidth", "bpd", "hc", "ac", "fl",
]);

function toCm(value: number, unit: string | undefined): number {
  const u = (unit ?? "").trim().toLowerCase();
  return u === "mm" || u === "мм" ? value / 10 : value;
}

/** A length typed without a unit in the blank (fetometry) is read as mm, as on every pregnancy blank. */
function lengthUnit(canonical: string, unit: string | undefined): string | undefined {
  return unit?.trim() ? unit : ["bpd", "hc", "ac", "fl"].includes(canonical) ? "mm" : unit;
}

/** Decimal comma, as the clinics write numbers on medical paper ("5,4"). */
function format(n: number, digits: number): string {
  return String(Number(n.toFixed(digits))).replace(".", ",");
}

/** The formulas a template can use (every key of the rule is one of its fields). */
export function echoCalculations(fields: TemplateField[]): string[] {
  const keys = new Set(fields.map((f) => f.key));
  return RULES.filter((r) => keyIn(keys, r.target) && r.needs.every((k) => keyIn(keys, k))).map((r) => keyIn(keys, r.target)!);
}

/**
 * Fills the computable fields. `auto` are the keys the program filled before
 * (it may refresh them); a field the doctor typed into is never overwritten.
 * Rules run in order, so a computed EDV feeds EF and SV, SV feeds CO, and so on.
 * Returns the new values and the set of keys that are now computed.
 */
export function applyEchoCalculations(fields: TemplateField[], values: Values, auto: ReadonlySet<string>, today: Date = new Date()): { values: Values; auto: Set<string> } {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const keys = new Set(byKey.keys());
  const out: Values = { ...values };
  const nextAuto = new Set<string>();
  for (const rule of RULES) {
    const target = keyIn(keys, rule.target);
    const needs = rule.needs.map((k) => keyIn(keys, k));
    if (!target || needs.some((k) => !k)) continue;
    const typedByDoctor = (out[target] ?? "").trim() !== "" && !auto.has(target);
    if (typedByDoctor) continue;
    const read = (canonical: string) => {
      const key = keyIn(keys, canonical)!;
      const n = toNumber(out[key]);
      return LENGTH_KEYS.has(canonical) ? toCm(n, lengthUnit(canonical, byKey.get(key)!.unit)) : n;
    };
    const raw = (canonical: string) => out[keyIn(keys, canonical)!] ?? "";
    const ready = rule.needs.every((c, i) => (out[needs[i]!] ?? "").trim() !== "" && (TEXT_INPUTS.has(c) || Number.isFinite(toNumber(out[needs[i]!]))));
    const result = ready ? rule.calc(read, raw, today) : null;
    if (result === null || (typeof result === "number" && (!Number.isFinite(result) || result < 0))) {
      if (auto.has(target)) out[target] = ""; // inputs gone: clear what the program had filled
      continue;
    }
    out[target] = typeof result === "string" ? result : format(result, rule.digits);
    nextAuto.add(target);
  }
  return { values: out, auto: nextAuto };
}
