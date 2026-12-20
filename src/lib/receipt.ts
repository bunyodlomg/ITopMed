/**
 * What the patient had already paid, before today, on the bills that stand on
 * today's receipt. Without it a bill paid in two parts would not add up on paper.
 */
export function paidEarlier(a: {
  paidTodayLines: { invoiceId: string; totalMinor: bigint }[];
  paidToday: { invoiceId: string; amountMinor: bigint }[];
  open: { id: string; paidMinor: bigint }[];
}): bigint {
  let earlier = 0n;
  for (const id of new Set(a.paidTodayLines.map((l) => l.invoiceId))) {
    const total = a.paidTodayLines.reduce((s, l) => (l.invoiceId === id ? s + l.totalMinor : s), 0n);
    const today = a.paidToday.reduce((s, p) => (p.invoiceId === id ? s + p.amountMinor : s), 0n);
    // A bill that is no longer open is paid in full.
    const paid = a.open.find((i) => i.id === id)?.paidMinor ?? total;
    if (paid > today) earlier += paid - today;
  }
  return earlier;
}
