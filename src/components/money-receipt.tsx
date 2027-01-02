import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { Letterhead as LetterheadData } from "@/server/clinic/branding";
import { Letterhead } from "./letterhead";
import type { PaperWidth } from "./paper";

export interface MoneyReceiptData {
  title: string;
  /** Bill number, when the receipt is for one bill. */
  number?: string | null;
  patient: string;
  mrn: string;
  /** When the money was taken, already in the clinic's time zone. */
  at: string;
  lines: { id: string; name: string; quantity: number; unitMinor: bigint; discountMinor: bigint; totalMinor: bigint }[];
  totalMinor: bigint;
  earlierMinor?: bigint;
  paidMinor: bigint;
  payments: { label: string; amountMinor: bigint }[];
  owedMinor: bigint;
  /** Money waiting to be handed back, with its wording (kept out of the texts sent to the browser). */
  toReturn?: { label: string; amountMinor: bigint };
  /** The last day a return visit is free, already formatted (the patient takes it home). */
  freeUntil?: string;
}

function Row({ label, value, strong = false }: { label: ReactNode; value: string; strong?: boolean }) {
  return (
    <p className={`flex flex-wrap items-baseline justify-between gap-x-2 ${strong ? "text-[0.875rem] font-bold" : ""}`}>
      <span className="min-w-0 break-words">{label}</span>
      <span className="ml-auto text-right tabular-nums">{value}</span>
    </p>
  );
}

/**
 * The receipt the patient leaves with. Drawn for the 58 mm roll first (48 mm of
 * print, black only: a thermal head prints greys as dust), so nothing depends on
 * colour or fills: the sum paid stands large in a frame, each service's name has
 * the full width with its price under it. The same paper fits 80 mm and A4.
 * NOT a fiscal receipt. Services and amounts only, no clinical content.
 */
export async function MoneyReceipt({ head, data, width, money }: { head: LetterheadData; data: MoneyReceiptData; width: PaperWidth; money: (minor: bigint) => string }) {
  const t = await getTranslations();
  const part = "space-y-1 border-b border-dashed border-text py-2.5";
  return (
    <article
      className={`paper rounded-[16px] border border-border bg-surface leading-snug text-text print:border-0 print:p-0 ${width === "a4" ? "p-6 text-[0.875rem]" : width === "58" ? "px-7 py-4 text-[0.75rem] font-medium" : "p-4 text-[0.8125rem]"}`}
    >
      <Letterhead data={head} compact />
      <div className={part}>
        <p className="text-center text-[0.875rem] font-bold uppercase tracking-[0.04em]">{data.title}</p>
        <p className="text-center tabular-nums">{data.at}</p>
        {data.number ? <p className="text-center tabular-nums">№ {data.number}</p> : null}
      </div>
      <div className={part}>
        <p className="break-words text-[0.875rem] font-bold">{data.patient}</p>
        <Row label={t("clinic.patients.mrn")} value={data.mrn} />
      </div>
      <ol className={`${part} space-y-2`}>
        {data.lines.map((l, i) => (
          <li key={l.id} className="break-inside-avoid">
            <p className="break-words">{i + 1}. {l.name}</p>
            <p className="flex flex-wrap items-baseline justify-between gap-x-2">
              {l.quantity > 1 ? <span className="tabular-nums">{l.quantity} × {money(l.unitMinor)}</span> : null}
              <span className="ml-auto font-bold tabular-nums">{money(l.totalMinor)}</span>
            </p>
            {l.discountMinor > 0n ? <p className="text-right tabular-nums">{t("clinic.checkout.discount", { amount: money(l.discountMinor) })}</p> : null}
          </li>
        ))}
      </ol>
      <div className={`${part} space-y-1.5`}>
        <Row strong label={t("clinic.billing.total")} value={money(data.totalMinor)} />
        {data.earlierMinor ? <Row label={t("clinic.checkout.alreadyPaid")} value={money(data.earlierMinor)} /> : null}
        <div className="break-inside-avoid rounded-[8px] border-2 border-text px-1.5 py-1.5 text-center">
          <p className="text-[0.75rem] font-bold uppercase tracking-[0.06em]">{t("clinic.checkout.paidTotal")}</p>
          <p className="text-[1.375rem] font-extrabold leading-tight tabular-nums">{money(data.paidMinor)}</p>
        </div>
        {data.payments.map((p, i) => <Row key={i} label={p.label} value={money(p.amountMinor)} />)}
        <Row strong={data.owedMinor > 0n} label={t("clinic.billing.outstanding")} value={money(data.owedMinor)} />
        {data.toReturn ? <Row strong label={data.toReturn.label} value={money(data.toReturn.amountMinor)} /> : null}
      </div>
      <div className="break-inside-avoid space-y-1 pt-2.5 text-center">
        {data.freeUntil ? <p className="pb-1 text-[0.875rem] font-bold">{t("clinic.freeVisit.paper", { date: data.freeUntil })}</p> : null}
        <p className="text-[0.875rem] font-bold">{t("clinic.checkout.thanks")}</p>
        {head.taxId ? <p className="text-[0.6875rem]">{t("clinic.inventory.taxId")} {head.taxId}</p> : null}
        <p className="text-[0.6875rem]">{t("clinic.billing.receiptNotFiscal")}</p>
      </div>
    </article>
  );
}
