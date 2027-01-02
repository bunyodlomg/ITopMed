/**
 * The arithmetic of a relief (a patient who cannot pay), shared by the form that shows the sum and the
 * server that changes the bill, so that what was read on the screen is what happens.
 */
export const RELIEF_REASONS = ["HARDSHIP", "SHORT_OF_MONEY", "OTHER"] as const;
export type ReliefReason = (typeof RELIEF_REASONS)[number];

export interface ReliefBill {
  id: string;
  /** Still unpaid on this bill. */
  openMinor: bigint;
  lines: { id: string; totalMinor: bigint }[];
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** What can still be waived of one bill for the chosen services: never money that was already paid. */
function roomOf(b: ReliefBill, chosen: ReadonlySet<string>): bigint {
  return min(b.lines.reduce((s, l) => s + (chosen.has(l.id) ? l.totalMinor : 0n), 0n), b.openMinor);
}

/** What the patient still owes for the chosen services. */
export function reliefRoom(bills: ReliefBill[], chosen: ReadonlySet<string>): bigint {
  return bills.reduce((s, b) => s + roomOf(b, chosen), 0n);
}

/** Splits `amount` over the caps in proportion, whole so'm (100 minor units) where it can be; never over a cap. */
export function spread(amount: bigint, caps: bigint[]): bigint[] {
  const all = caps.reduce((s, c) => s + c, 0n);
  if (amount <= 0n || all <= 0n) return caps.map(() => 0n);
  if (amount >= all) return [...caps];
  const out = caps.map((c) => ((amount * c) / all / 100n) * 100n);
  let left = amount - out.reduce((s, x) => s + x, 0n);
  for (let i = 0; i < caps.length && left > 0n; i++) {
    const more = min(left, caps[i]! - out[i]!);
    out[i] = out[i]! + more;
    left -= more;
  }
  return out;
}

/** line id -> how much cheaper it becomes, when the patient pays `paysMinor` more for the chosen services. */
export function reliefPerLine(bills: ReliefBill[], chosen: ReadonlySet<string>, paysMinor: bigint): Map<string, bigint> {
  const rooms = bills.map((b) => roomOf(b, chosen));
  const perBill = spread(rooms.reduce((s, r) => s + r, 0n) - paysMinor, rooms);
  const out = new Map<string, bigint>();
  bills.forEach((b, i) => {
    const lines = b.lines.filter((l) => chosen.has(l.id));
    spread(perBill[i]!, lines.map((l) => l.totalMinor)).forEach((x, j) => {
      if (x > 0n) out.set(lines[j]!.id, x);
    });
  });
  return out;
}
