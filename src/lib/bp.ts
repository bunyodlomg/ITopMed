/**
 * Display band for the doctor's list of blood pressure the patient measured at
 * home (readings sent before patients stopped entering them), after the
 * office/home thresholds of the 2023 ESH guidelines (home BP ≥ 135/85 is
 * elevated; ≥ 180/110 is grade 3 in the office). Only a colour cue for the
 * doctor — the patient gets no automatic advice.
 */
export function readingBand(r: { systolic: number; diastolic: number }): "low" | "normal" | "high" | "veryHigh" {
  if (r.systolic >= 180 || r.diastolic >= 110) return "veryHigh";
  if (r.systolic >= 135 || r.diastolic >= 85) return "high";
  if (r.systolic < 90 || r.diastolic < 60) return "low";
  return "normal";
}
