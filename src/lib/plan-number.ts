/** A recommendation line without the number or bullet the doctor typed ("2) Parhez" → "Parhez"). */
export const planLineText = (line: string) => line.trim().replace(/^(?:\d{1,2}\s*[.)](?!\d)\s*|[-•*·]\s+)/, "").trim();

/**
 * The visit paper's "Recommendations" as one numbered list going on after the medicines above it,
 * the way it prints: every line gets its number (from `after + 1`), whatever the doctor typed.
 * A page of plain text with no medicines above it stays as written.
 */
export function numberPlan(plan: string, after: number): string {
  const lines = plan.split("\n").map(planLineText).filter(Boolean);
  if (!lines.length) return plan.trim() ? "" : plan;
  const numbered = /^\s*\d{1,2}\s*[.)]\s/m.test(plan);
  if (!numbered && after === 0) return plan;
  return lines.map((l, i) => `${after + i + 1}. ${l}`).join("\n");
}
