/** Nights between two local dates ("2026-01-30" → "2026-02-02" = 3), never negative. */
export function stayNights(from: string, to: string): number {
  return Math.max(0, Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));
}
