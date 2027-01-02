import { ChevronDown, HeartHandshake } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { reliefAction } from "@/app/desk-actions";
import type { ReliefOffer } from "@/server/billing/relief";
import { ReliefForm } from "./relief-form";
import { Form } from "./ui/form";

/** "The patient cannot pay": folded away until it is needed. `from` is where the person returns to. */
export async function ReliefCard({ offer, slug, patientId, from, open }: { offer: ReliefOffer | null; slug: string; patientId: string; from: "checkout" | "patient"; open?: boolean }) {
  if (!offer || offer.owedMinor <= 0n) return null;
  const t = await getTranslations("clinic.relief");
  return (
    <details id="relief" open={open} className="group scroll-mt-24 rounded-[var(--radius-card)] bg-surface shadow-card">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-5 py-3 [&::-webkit-details-marker]:hidden">
        <HeartHandshake aria-hidden className="size-5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1">
          <span className="block text-[0.9375rem] font-semibold">{t("title")}</span>
          <span className="block text-[0.8125rem] text-text-2">{t("hint")}</span>
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-text-2 transition-transform group-open:rotate-180" />
      </summary>
      <Form action={reliefAction} className="border-t border-border px-5 pb-5 pt-4">
        <input type="hidden" name="$slug" value={slug} />
        <input type="hidden" name="$from" value={from} />
        <input type="hidden" name="patientId" value={patientId} />
        {/* Another bill, another form: nothing ticked before stays. */}
        <ReliefForm
          key={offer.bills.map((b) => `${b.id}:${b.openMinor}`).join()}
          currency={offer.currency}
          bills={offer.bills.map((b) => ({ id: b.id, openMinor: b.openMinor.toString(), lines: b.lines.map((l) => ({ ...l, totalMinor: l.totalMinor.toString() })) }))}
        />
      </Form>
    </details>
  );
}
