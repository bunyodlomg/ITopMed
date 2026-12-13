/** A lab value's usual range as the lab gives it ("3,9–5,5", "< 5", "> 60"); `dec` writes the paper's decimal separator. */
export function labNorm(r: { refLow: string | null; refHigh: string | null }, dec: (v: string) => string): string {
  if (r.refLow !== null && r.refHigh !== null) return `${dec(r.refLow)}–${dec(r.refHigh)}`;
  if (r.refHigh !== null) return `< ${dec(r.refHigh)}`;
  if (r.refLow !== null) return `> ${dec(r.refLow)}`;
  return "—";
}
