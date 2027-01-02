"use client";

import { CatalogName } from "@/components/catalog-name";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { useFormResult } from "@/components/ui/form";
import { matchesSearch } from "@/lib/search-text";
import { formatMoneyText, parseMoney } from "@/lib/money";
import { priceAfterRules, ruleFields, type PricedService, type PriceRules } from "@/lib/price-rules";
import { echoWithoutEcg, isEcg, otherSexService } from "@/lib/service-hints";
import { History, Sparkles } from "lucide-react";

/** Offers made before anything is typed (see deskSuggestions on the server). */
export interface PickerSuggest {
  /** The patient's services of last time, with the date already formatted. */
  last?: { serviceIds: string[]; when: string } | null;
  /** The clinic's usual services, most chosen first. */
  popular?: string[];
  /** serviceId → doctors who provide it: the doctor field follows the ticked services. */
  providers?: Record<string, string[]>;
}

export interface PickerService extends PricedService {
  name: string;
  currency: string;
}

const METHODS = ["CASH", "CARD", "PAYME", "CLICK", "UZUM", "BANK_TRANSFER"] as const;
/** Methods offered in a split payment (cash + card + transfer, as the clinics pay). */
const SPLIT_METHODS = ["CASH", "CARD", "BANK_TRANSFER"] as const;
type PayMode = "full" | "partial" | "split" | "debt";

/**
 * Services with prices as large tap targets, a live total and how the patient
 * pays: in full, in part, or on debt. Posts serviceIds[], payMode, amount and
 * method with the surrounding form. Prices are display only - the server
 * recomputes everything from the service catalogue.
 */
export function ServicePicker({
  services,
  withPayment,
  initial = [],
  dense = false,
  patientSex,
  suggest,
  rules,
  payDefault = "full",
}: {
  services: PickerService[];
  withPayment: boolean;
  initial?: string[];
  /** Tighter tiles (the desk's step fits on one screen). */
  dense?: boolean;
  /** The patient's sex when known; else read from the form's sex buttons (a new patient at the desk). */
  patientSex?: string | null;
  suggest?: PickerSuggest;
  /** The clinic's discounts: shown on the tiles and in the total, as the bill will have them. */
  rules?: PriceRules;
  /** What is ticked before anyone chooses: at the desk the money is taken, in the doctor's room it is not. */
  payDefault?: PayMode;
}) {
  const t = useTranslations("clinic.desk");
  const tm = useTranslations("paymentMethod");
  const locale = useLocale();
  const [chosen, setChosen] = useState<Set<string>>(new Set(initial));
  const [q, setQ] = useState("");
  const [mode, setMode] = useState<PayMode>(payDefault);
  const [split, setSplit] = useState<Record<string, string>>({});
  const [epoch, setEpoch] = useState(0);
  // Services for the other sex go last and are marked (e.g. "Prostata UTT" for a woman).
  const box = useRef<HTMLDivElement>(null);
  const [formSex, setFormSex] = useState<string | null>(null);
  useEffect(() => {
    // The form the ticks post with (fields may join it by the form= attribute, outside the element).
    const form = box.current?.closest("form") ?? null;
    if (!form || patientSex) return;
    const read = () => {
      const v = (form.elements.namedItem("sex") as RadioNodeList | HTMLInputElement | null)?.value;
      setFormSex(v || null);
    };
    const onChange = (ev: Event) => {
      const el = ev.target as HTMLInputElement | null;
      if (el?.name === "sex" && el.form === form) read();
    };
    read();
    document.addEventListener("change", onChange);
    return () => document.removeEventListener("change", onChange);
  }, [patientSex]);
  const sex = patientSex ?? formSex;
  // After a successful submit the same page stays open (e.g. extra services in a visit):
  // clear the choice so a second click cannot bill the same services twice.
  const result = useFormResult();
  // "Exception: free follow-up" and a new patient's category sit outside this box, in the same form
  // (desk only). Read again after every submit: the form's own reset fires no change event.
  const [fields, setFields] = useState({ exception: false, benefitId: "" });
  useEffect(() => {
    const read = () => setFields(ruleFields(box.current?.closest("form")));
    const raf = requestAnimationFrame(read);
    const onChange = (ev: Event) => {
      const name = (ev.target as HTMLInputElement | null)?.name;
      if (name === "freeVisit" || name === "benefitCategoryId") read();
    };
    document.addEventListener("change", onChange);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener("change", onChange);
    };
  }, [result.nonce]);
  const pays = (s: PickerService) => priceAfterRules(s, chosen, rules, fields);
  const [seenNonce, setSeenNonce] = useState(result.nonce);
  if (result.nonce !== seenNonce) {
    setSeenNonce(result.nonce);
    if (result.ok) {
      setChosen(new Set());
      setMode(payDefault);
      setSplit({});
      setQ("");
    } else {
      // React resets the form after every action (the ticks would clear while the choice stays):
      // a new key re-mounts the controls from the remembered choice.
      setEpoch((n) => n + 1);
    }
  }
  const currency = services[0]?.currency ?? "UZS";
  const money = (minor: bigint) => formatMoneyText(minor, currency, locale);
  const total = services.filter((s) => chosen.has(s.id)).reduce((sum, s) => sum + pays(s), 0n);
  // Split payment: live sum of the parts; what is left is the patient's debt.
  const splitValues = SPLIT_METHODS.map((m) => (split[m]?.trim() ? parseMoney(split[m]!, currency) : 0n));
  const splitInvalid = splitValues.some((v) => v === null);
  const splitSum = splitValues.reduce<bigint>((s, v) => s + (v ?? 0n), 0n);
  const found = q.trim() ? services.filter((s) => matchesSearch(s.name, q)) : services;
  const rank = (id: string) => {
    const i = suggest?.popular?.indexOf(id) ?? -1;
    return i < 0 ? 99 : i;
  };
  const ordered = q.trim() || !suggest?.popular?.length ? found : [...found].sort((a, b) => rank(a.id) - rank(b.id));
  // What is free for this patient today stands first, so nobody has to look for it.
  const fits = ordered.filter((s) => !otherSexService(s.name, sex));
  const visible = [...fits.filter((s) => s.freeUntil), ...fits.filter((s) => !s.freeUntil), ...ordered.filter((s) => otherSexService(s.name, sex))];
  const popularSet = new Set((suggest?.popular ?? []).slice(0, 4));
  const lastServices = (suggest?.last?.serviceIds ?? []).map((id) => services.find((s) => s.id === id)).filter((s): s is PickerService => !!s);
  const lastAll = lastServices.length > 0 && lastServices.every((s) => chosen.has(s.id));

  // The doctor follows the services: when the ticked services are provided by certain doctors
  // and the chosen doctor is not one of them, the first of them who is offered is chosen.
  const [autoDoctor, setAutoDoctor] = useState<string | null>(null);
  useEffect(() => {
    const providers = suggest?.providers;
    if (!providers || chosen.size === 0) return;
    const form = box.current?.closest("form");
    const select = form?.querySelector<HTMLSelectElement>('select[name="doctorProfileId"]');
    if (!select) return;
    const wanted = new Set([...chosen].flatMap((id) => providers[id] ?? []));
    if (wanted.size === 0 || wanted.has(select.value)) return;
    const option = [...select.options].find((o) => wanted.has(o.value));
    if (!option) return;
    select.value = option.value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    setAutoDoctor(option.text.replace(/^S+ · /, ""));
  }, [chosen, suggest?.providers]);
  const toggle = (id: string) =>
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div key={epoch} ref={box} className="@container space-y-4">
      {services.length > 8 ? (
        <label className="block">
          <span className="sr-only">{t("searchServices")}</span>
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("searchServices")}
            className="h-10 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem] focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
          />
        </label>
      ) : null}
      {lastServices.length ? (
        <button
          type="button"
          onClick={() => setChosen((prev) => new Set([...prev, ...lastServices.map((s) => s.id)]))}
          disabled={lastAll}
          className="flex w-full items-start gap-3 rounded-[var(--radius-control)] border border-accent bg-accent-soft px-3.5 py-2.5 text-left text-[0.875rem] transition-colors hover:bg-accent-soft/70 disabled:border-border disabled:bg-surface-2 disabled:text-text-2"
        >
          <History aria-hidden className="mt-0.5 size-4 shrink-0 text-accent-hover" />
          <span className="min-w-0">
            <span className="block font-semibold">{lastAll ? t("suggest.lastAdded") : t("suggest.last", { date: suggest!.last!.when })}</span>
            <span className="block text-text-2">{lastServices.map((s) => s.name).join(", ")}</span>
          </span>
        </button>
      ) : null}
      {autoDoctor ? (
        <p role="status" className="flex items-center gap-2 text-[0.8125rem] text-text-2">
          <Sparkles aria-hidden className="size-4 shrink-0 text-accent-hover" />
          {t("suggest.doctorPicked", { name: autoDoctor })}
        </p>
      ) : null}
      <fieldset>
        <legend className="sr-only">{t("services")}</legend>
        <div className="grid gap-2 @lg:grid-cols-2">
          {visible.map((s) => {
            const on = chosen.has(s.id);
            const other = otherSexService(s.name, sex);
            const price = pays(s);
            return (
              <label
                key={s.id}
                className={`flex min-w-0 cursor-pointer items-center justify-between gap-3 rounded-[var(--radius-control)] border px-3 ${dense ? "py-1.5 text-[0.84375rem] leading-snug" : "py-2.5 text-[0.875rem]"} transition-colors ${on ? (other ? "border-danger bg-danger-soft" : "border-accent bg-accent-soft") : other ? "border-dashed border-border bg-surface text-text-2" : "border-border bg-surface-2 hover:border-border-strong"}`}
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <input type="checkbox" name="serviceIds" value={s.id} checked={on} onChange={() => toggle(s.id)} className="size-4 shrink-0 accent-[var(--accent)]" />
                  <span className="min-w-0 break-words">
                    <span className="font-medium"><CatalogName name={s.name} /></span>
                    {popularSet.has(s.id) && !q.trim() ? <span className="ml-1.5 whitespace-nowrap rounded-[6px] bg-tile px-1.5 py-px text-[0.6875rem] font-semibold text-text-2">{t("suggest.popular")}</span> : null}
                    {other ? <span className={`block text-[0.75rem] ${on ? "font-semibold text-danger" : "text-text-2"}`}>{t(sex === "FEMALE" ? "forMenOnly" : "forWomenOnly")}</span> : null}
                  </span>
                </span>
                {price === 0n ? (
                  <span className="shrink-0 text-right">
                    <span className="block font-semibold text-success">{t("freeNow")}</span>
                    {s.freeUntil ? <span className="block text-[0.75rem] text-text-2">{t("freeUntil", { date: s.freeUntil })}</span> : null}
                  </span>
                ) : price < BigInt(s.priceMinor) ? (
                  <span className="shrink-0 text-right tabular-nums">
                    <span className="block font-semibold text-success">{money(price)}</span>
                    <s className="block text-[0.75rem] text-text-2">{money(BigInt(s.priceMinor))}</s>
                  </span>
                ) : (
                  <span className="shrink-0 tabular-nums text-text-2">{money(price)}</span>
                )}
              </label>
            );
          })}
        </div>
        {/* Chosen services hidden by the search box are still posted. */}
        {[...chosen].filter((id) => !visible.some((s) => s.id === id)).map((id) => (
          <input key={id} type="hidden" name="serviceIds" value={id} />
        ))}
      </fieldset>

      {echoWithoutEcg(services.filter((s) => chosen.has(s.id)).map((s) => s.name)) && services.some((s) => isEcg(s.name)) ? (
        <p role="status" className="rounded-[var(--radius-control)] bg-warning-soft px-3 py-2 text-[0.84375rem] font-medium text-warning">
          {t("echoNeedsEcg")}
        </p>
      ) : null}
      <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-[var(--radius-control)] bg-surface-2 px-4 py-3">
        <span className="text-[0.875rem] text-text-2">
          {t("total")} · {t("chosenCount", { count: chosen.size })}
        </span>
        <span className="text-[1.375rem] font-semibold tabular-nums">{money(total)}</span>
      </div>

      {withPayment && total > 0n ? (
        <fieldset className="space-y-3">
          <legend className="mb-2 text-[0.875rem] font-medium">{t("payment")}</legend>
          <div className="grid grid-cols-2 gap-2 @2xl:grid-cols-4">
            {(["full", "split", "partial", "debt"] as const).map((m) => (
              <label key={m} className={`flex cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border px-3 py-2.5 text-[0.875rem] ${mode === m ? "border-accent bg-accent-soft" : "border-border bg-surface-2"}`}>
                <input type="radio" name="payMode" value={m} checked={mode === m} onChange={() => setMode(m)} className="size-4 accent-[var(--accent)]" />
                <span className="font-medium">{t(`payMode.${m}`)}</span>
              </label>
            ))}
          </div>
          {mode === "partial" ? (
            <label className="block max-w-xs">
              <span className="mb-1.5 block text-[0.875rem] font-medium">{t("amountNow")}</span>
              <input name="amount" inputMode="decimal" required placeholder="50 000" className="h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 text-[0.9375rem] tabular-nums focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]" />
            </label>
          ) : null}
          {mode === "split" ? (
            <div className="space-y-3">
              <p className="text-[0.8125rem] text-text-2">{t("splitHint")}</p>
              <div className="grid gap-3 @lg:grid-cols-3">
                {SPLIT_METHODS.map((m) => (
                  <label key={m} className="block min-w-0">
                    <span className="mb-1.5 block text-[0.875rem] font-medium">{tm(m)}</span>
                    <input
                      name={`split_${m}`}
                      inputMode="decimal"
                      autoComplete="off"
                      value={split[m] ?? ""}
                      onChange={(e) => setSplit((prev) => ({ ...prev, [m]: e.target.value }))}
                      placeholder="0"
                      className="h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 text-[0.9375rem] tabular-nums focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
                    />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-[var(--radius-control)] border border-border px-4 py-2.5 text-[0.875rem]" aria-live="polite">
                <span>
                  {t("splitSum")}: <span className="font-semibold tabular-nums">{money(splitSum)}</span>
                </span>
                {splitInvalid ? (
                  <span className="font-medium text-danger">{t("splitInvalid")}</span>
                ) : splitSum > total ? (
                  <span className="font-medium text-danger">{t("splitOver", { amount: money(splitSum - total) })}</span>
                ) : splitSum < total ? (
                  <span className="font-medium text-warning">{t("splitLeft", { amount: money(total - splitSum) })}</span>
                ) : (
                  <span className="font-medium text-success">{t("splitExact")}</span>
                )}
              </div>
            </div>
          ) : mode !== "debt" ? (
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("method")}>
              {METHODS.map((m, i) => (
                <label key={m} className="cursor-pointer">
                  <input type="radio" name="method" value={m} defaultChecked={i === 0} className="peer sr-only" />
                  <span className="inline-flex h-9 items-center rounded-[8px] border border-border bg-surface px-3.5 text-[0.8125rem] font-medium peer-checked:border-accent peer-checked:bg-accent-soft peer-checked:text-accent peer-focus-visible:ring-4 peer-focus-visible:ring-[var(--focus)]">{tm(m)}</span>
                </label>
              ))}
            </div>
          ) : (
            <p className="text-[0.8125rem] text-text-2">{t("debtHint")}</p>
          )}
        </fieldset>
      ) : (
        <input type="hidden" name="payMode" value={withPayment ? "full" : "debt"} />
      )}
    </div>
  );
}
