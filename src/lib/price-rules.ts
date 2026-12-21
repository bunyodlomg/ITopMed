/**
 * What the clinic's price rules make of the chosen services, before the bill exists. The bill itself
 * is made by src/server/billing/rules.ts with the same arithmetic (tests/price-preview.test.ts
 * compares the two), so the sum the desk asks for is the sum on the bill.
 */
export interface PricedService {
  id: string;
  /** Price in minor units as a string (bigint is not serialisable to the client). */
  priceMinor: string;
  /** A repeat consultation that is free for this patient: the last free day, already formatted. */
  freeUntil?: string;
  /** Free too once the desk ticks "exception: free follow-up" in the same form. */
  consultation?: boolean;
}

export interface PriceRules {
  /** The known patient's privileged category, percent (0 = none). */
  benefitPercent: number;
  /** Category id -> percent, for a new patient whose category is chosen in the same form. */
  benefits: Record<string, number>;
  packages: { percent: number; serviceIds: string[] }[];
}

/** Whole so'm (minor units of 100): a percentage never produces tiyin. */
export function percentOf(amount: bigint, percent: number): bigint {
  return ((amount * BigInt(percent)) / 100n / 100n) * 100n;
}

/** What the patient pays for one service among the chosen ones: the best single rule wins. */
export function priceAfterRules(s: PricedService, chosen: ReadonlySet<string>, rules: PriceRules | undefined, form: { exception?: boolean; benefitId?: string } = {}): bigint {
  const gross = BigInt(s.priceMinor);
  if (s.freeUntil || (form.exception && s.consultation)) return 0n;
  const percents = [
    form.benefitId ? (rules?.benefits[form.benefitId] ?? 0) : (rules?.benefitPercent ?? 0),
    ...(rules?.packages ?? []).filter((p) => p.serviceIds.includes(s.id) && p.serviceIds.every((id) => chosen.has(id))).map((p) => p.percent),
  ];
  return gross - percentOf(gross, Math.max(...percents));
}

/** The form fields the rules depend on, wherever they sit in the form. */
export function ruleFields(form: HTMLFormElement | null | undefined): { exception: boolean; benefitId: string } {
  return {
    exception: Boolean(form?.querySelector<HTMLInputElement>('input[name="freeVisit"]')?.checked),
    benefitId: (form?.elements.namedItem("benefitCategoryId") as HTMLSelectElement | null)?.value ?? "",
  };
}
