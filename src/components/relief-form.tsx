"use client";

import { HeartHandshake } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { formatMoneyText, parseMoney } from "@/lib/money";
import { RELIEF_REASONS, reliefPerLine, reliefRoom } from "@/lib/relief";

export interface ReliefFormBill {
  id: string;
  /** Minor units as text (a bigint does not travel to the browser). */
  openMinor: string;
  lines: { id: string; name: string; totalMinor: string }[];
}

/**
 * For a patient who cannot pay, or has less than it costs: which services, free or a part, and why. The sum
 * the patient pays and the sum waived are shown before anything happens (the same arithmetic as the server's).
 */
export function ReliefForm({ bills, currency }: { bills: ReliefFormBill[]; currency: string }) {
  const t = useTranslations("clinic.relief");
  const tc = useTranslations("common");
  const locale = useLocale();
  const money = (m: bigint) => formatMoneyText(m, currency, locale);
  const all = bills.flatMap((b) => b.lines);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(all.map((l) => l.id)));
  const [mode, setMode] = useState<"free" | "part">("free");
  const [pays, setPays] = useState("");

  const real = bills.map((b) => ({ id: b.id, openMinor: BigInt(b.openMinor), lines: b.lines.map((l) => ({ id: l.id, totalMinor: BigInt(l.totalMinor) })) }));
  const room = reliefRoom(real, chosen);
  const typed = mode === "part" ? (pays.trim() ? parseMoney(pays, currency) : null) : 0n;
  const ok = room > 0n && typed !== null && typed >= 0n && typed < room && (mode === "free" || typed > 0n);
  const less = ok ? reliefPerLine(real, chosen, typed) : null;

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-[0.875rem] font-medium">{t("services")}</legend>
        {all.map((l) => (
          <label key={l.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[8px] border border-border px-3 py-2 text-[0.875rem] has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
            <input
              type="checkbox"
              name="lineIds"
              value={l.id}
              checked={chosen.has(l.id)}
              onChange={(e) => {
                const next = new Set(chosen);
                if (e.target.checked) next.add(l.id);
                else next.delete(l.id);
                setChosen(next);
              }}
              className="size-4 shrink-0 accent-[var(--accent)]"
            />
            <span className="min-w-0 flex-1 break-words font-medium">{l.name}</span>
            <span className="text-right tabular-nums">
              {less?.get(l.id) ? (
                <>
                  <s className="text-text-2">{money(BigInt(l.totalMinor))}</s> <span className="font-semibold">{money(BigInt(l.totalMinor) - less.get(l.id)!)}</span>
                </>
              ) : (
                money(BigInt(l.totalMinor))
              )}
            </span>
          </label>
        ))}
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-[0.875rem] font-medium">{t("how")}</legend>
        <div className="grid grid-cols-2 gap-2">
          {(["free", "part"] as const).map((m) => (
            <label key={m} className={`flex min-h-12 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border px-2 text-center text-[0.875rem] font-semibold has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-[var(--focus-field)] ${mode === m ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2"}`}>
              <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="sr-only" />
              {t(`mode.${m}`)}
            </label>
          ))}
        </div>
      </fieldset>

      {mode === "part" ? (
        <label className="block">
          <span className="mb-1.5 block text-[0.875rem] font-medium">{t("pays")}</span>
          <input
            name="pays"
            inputMode="decimal"
            autoComplete="off"
            value={pays}
            onChange={(e) => setPays(e.target.value)}
            placeholder="50 000"
            className="h-12 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 text-[1.0625rem] tabular-nums focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
          />
        </label>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="reason" label={t("reason")} options={RELIEF_REASONS.map((r) => ({ value: r, label: t(`reasons.${r}`) }))} />
        <TextField name="note" label={t("note")} optionalLabel={tc("optional")} autoComplete="off" />
      </div>

      <dl className="space-y-1 rounded-[var(--radius-control)] bg-surface-2 px-4 py-3 text-[0.9375rem]" aria-live="polite">
        <div className="flex flex-wrap justify-between gap-x-4">
          <dt>{t("willPay")}</dt>
          <dd className="font-bold tabular-nums">{ok ? money(typed) : "—"}</dd>
        </div>
        <div className="flex flex-wrap justify-between gap-x-4 text-success">
          <dt>{t("waived")}</dt>
          <dd className="font-bold tabular-nums">{ok ? money(room - typed) : "—"}</dd>
        </div>
      </dl>
      {mode === "part" && typed !== null && typed >= room && room > 0n ? (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {t("tooMuch", { amount: money(room) })}
        </p>
      ) : null}
      <fieldset disabled={!ok}>
        <SubmitButton full>
          <HeartHandshake aria-hidden className="size-4" /> {t("submit")}
        </SubmitButton>
      </fieldset>
      <p className="text-[0.8125rem] text-text-2">{t("final")}</p>
    </div>
  );
}
