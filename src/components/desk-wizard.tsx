"use client";

import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatMoneyText } from "@/lib/money";
import { priceAfterRules, ruleFields, type PricedService, type PriceRules } from "@/lib/price-rules";
import { buttonClass } from "./ui/primitives";

/** Steps side by side on a wide screen (two by two on a phone). */
const STEP_COLS: Record<number, string> = { 2: "sm:grid-cols-2", 3: "sm:grid-cols-3", 4: "sm:grid-cols-4" };

export interface DeskWizardStep {
  key: "patient" | "services" | "vitals" | "doctor";
  label: string;
}

/**
 * The reception desk as steps on one screen: patient → services and payment → measurements →
 * doctor. Everything stays one form (the server action is unchanged); a step only shows the
 * panels marked `data-step="<index>"` anywhere inside (the patient search, which is its own
 * GET form, sits outside the check-in form but in step 0). The hiding is plain CSS keyed on
 * `data-wizard-active` (globals.css), so the server-rendered page already shows one step.
 * "Next" checks the visible step's required fields; Enter in a field moves on instead of
 * submitting early; a server error on a field opens the step that holds it.
 */
export function DeskWizard({
  steps,
  initial = 0,
  formId,
  patientLabel,
  services,
  rules,
  currency,
  children,
}: {
  steps: DeskWizardStep[];
  initial?: number;
  formId: string;
  /** The chosen patient's name (else read from the new-patient fields). */
  patientLabel?: string;
  /** The services offered and the clinic's discounts, for the live summary. */
  services: PricedService[];
  rules?: PriceRules;
  currency: string;
  children: ReactNode;
}) {
  const t = useTranslations("clinic.desk.wizard");
  const locale = useLocale();
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(Math.min(Math.max(initial, 0), steps.length - 1));
  const [summary, setSummary] = useState<Partial<Record<DeskWizardStep["key"], string>>>({});
  const last = steps.length - 1;
  const moved = useRef(false);

  const form = useCallback(() => document.getElementById(formId) as HTMLFormElement | null, [formId]);

  const read = useCallback(() => {
    const f = form();
    if (!f) return;
    const v = (name: string) => (f.elements.namedItem(name) as HTMLInputElement | null)?.value?.trim() ?? "";
    const next: Partial<Record<DeskWizardStep["key"], string>> = {};
    const name = patientLabel ?? [v("lastName"), v("firstName")].filter(Boolean).join(" ");
    if (name) next.patient = name;
    const ids = new Set<string>();
    f.querySelectorAll<HTMLInputElement>('input[name="serviceIds"]').forEach((el) => {
      if (el.type === "hidden" || el.checked) ids.add(el.value);
    });
    if (ids.size) {
      let total = 0n;
      const fields = ruleFields(f);
      for (const s of services) if (ids.has(s.id)) total += priceAfterRules(s, ids, rules, fields);
      next.services = t("servicesSummary", { count: ids.size, total: formatMoneyText(total, currency, locale) });
    }
    const sys = v("SYSTOLIC_BP");
    const dia = v("DIASTOLIC_BP");
    const filled = ["HEIGHT", "WEIGHT", "SYSTOLIC_BP", "DIASTOLIC_BP", "HEART_RATE"].filter((n) => v(n)).length;
    if (sys && dia) next.vitals = t("bpSummary", { bp: `${sys}/${dia}` });
    else if (filled) next.vitals = t("filledSummary", { count: filled });
    const doctor = f.elements.namedItem("doctorProfileId") as HTMLSelectElement | null;
    const label = doctor?.selectedOptions?.[0]?.textContent ?? "";
    if (label) next.doctor = label.split(" · ").find((part, i, all) => (all.length > 2 ? i === 1 : i === 0)) ?? label;
    setSummary(next);
  }, [form, patientLabel, services, rules, currency, locale, t]);

  const readLater = useRef(read);
  useEffect(() => {
    readLater.current = read;
  }, [read]);

  const fields = (i: number) => [...(root.current?.querySelectorAll<HTMLElement>(`[data-step="${i}"]`) ?? [])].flatMap((p) => [...p.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea")]);

  /**
   * The visible step's fields: the first empty required one, or a number outside
   * its plausible range (data-min / data-max, e.g. height 9999 or weight -5), is
   * reported in the interface language before the step can be left.
   */
  const check = (i: number) => {
    // "Is this one of your patients?" (KnownPatients) is answered before the step can be left.
    const asked = root.current?.querySelector<HTMLElement>(`[data-step="${i}"] [data-known-open]`);
    if (asked) {
      asked.scrollIntoView({ block: "center", behavior: "smooth" });
      asked.focus({ preventScroll: true });
      return false;
    }
    for (const el of fields(i)) {
      if (el.form?.id !== formId) continue;
      el.setCustomValidity("");
      const value = el.value.trim();
      let problem = "";
      if (el.required && !value) problem = t("required");
      else if (value && (el.dataset.min || el.dataset.max)) {
        const n = Number(value.replace(",", "."));
        const min = Number(el.dataset.min ?? -Infinity);
        const max = Number(el.dataset.max ?? Infinity);
        if (!Number.isFinite(n) || n < min || n > max) problem = t("range", { min: el.dataset.min ?? "", max: el.dataset.max ?? "" });
      }
      if (problem) {
        el.setCustomValidity(problem);
        el.reportValidity();
        el.focus();
        el.addEventListener("input", () => el.setCustomValidity(""), { once: true });
        return false;
      }
    }
    return true;
  };

  const go = (i: number) => {
    if (i === active || i < 0 || i > last) return;
    if (i > active && !check(active)) return;
    moved.current = true;
    setActive(i);
  };

  // A new step: its first empty field gets the cursor; the step header comes into view.
  useEffect(() => {
    const raf = requestAnimationFrame(read);
    if (moved.current) {
      window.scrollTo({ top: 0, behavior: "smooth" });
      const first = fields(active).find((el) => el.form?.id === formId && el.type !== "hidden" && el.type !== "checkbox" && el.type !== "radio" && !el.value);
      first?.focus({ preventScroll: true });
    }
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the step changes
  }, [active]);

  // A server error on a field (or a duplicate-patient warning) opens the step that holds it.
  useEffect(() => {
    const box = root.current;
    if (!box) return;
    // Only a new error counts: the same message must not pull the desk back on every re-render.
    const seen = new WeakSet<Element>();
    const obs = new MutationObserver(() => {
      requestAnimationFrame(() => readLater.current());
      const bad = box.querySelector<HTMLElement>('[aria-invalid="true"]');
      const alert = box.querySelector(`#${CSS.escape(formId)} > [role="alert"]`);
      const fresh = bad && !seen.has(bad) ? bad : alert && !seen.has(alert) ? alert : null;
      if (bad) seen.add(bad);
      if (alert) seen.add(alert);
      if (!fresh) return;
      const step = fresh.closest<HTMLElement>("[data-step]")?.dataset.step;
      setActive(step !== undefined ? Number(step) : 0);
    });
    obs.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-invalid"] });
    return () => obs.disconnect();
  }, [formId]);

  // The answer about a known patient came after the desk had already gone on.
  useEffect(() => {
    const box = root.current;
    const back = (e: Event) => {
      const step = (e.target as HTMLElement).closest<HTMLElement>("[data-step]")?.dataset.step;
      if (step !== undefined) setActive(Number(step));
    };
    box?.addEventListener("itm:known-patient", back);
    return () => box?.removeEventListener("itm:known-patient", back);
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (e.key !== "Enter" || active === last || el.tagName !== "INPUT") return;
    if ((el as HTMLInputElement).form?.id !== formId) return;
    e.preventDefault();
    go(active + 1);
  };

  return (
    <div ref={root} data-wizard-active={active} onKeyDown={onKeyDown} onInput={() => requestAnimationFrame(read)} onChange={() => requestAnimationFrame(read)} className="scroll-mt-4 space-y-4">
      <nav aria-label={t("label")}>
        <ol className={`grid grid-cols-2 gap-px overflow-hidden rounded-[10px] bg-border shadow-card ${STEP_COLS[steps.length] ?? "sm:grid-cols-4"}`}>
          {steps.map((s, i) => {
            const state = i === active ? "active" : i < active ? "done" : "todo";
            const sub = summary[s.key] ?? (state === "active" ? "" : t("pending"));
            return (
              <li key={s.key} className="min-w-0 bg-surface">
                <button
                  type="button"
                  onClick={() => go(i)}
                  aria-current={state === "active" ? "step" : undefined}
                  className={`flex h-full min-h-14 w-full min-w-0 items-center gap-2.5 px-3 py-2 text-left transition-colors sm:px-4 ${state === "active" ? "shadow-[inset_0_-2px_0_var(--brand-ink)]" : "hover:bg-surface-2"}`}
                >
                  <span
                    className={`grid size-7 shrink-0 place-items-center rounded-full text-[0.8125rem] font-semibold tabular-nums ${
                      state === "active" ? "bg-accent-solid text-on-accent" : state === "done" ? "bg-success-soft text-success" : "bg-sunken text-text-2"
                    }`}
                  >
                    {state === "done" ? <Check aria-hidden className="size-4" /> : i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate text-[0.8125rem] font-semibold">{s.label}</span>
                    {sub ? (
                      <span className="block truncate text-[0.75rem] text-text-3" title={summary[s.key]}>
                        {sub}
                      </span>
                    ) : null}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* One card for the whole check-in: the visible step, and the way forward docked under it. */}
      <div className="rounded-[var(--radius-card)] bg-surface shadow-card">
        {active === last && last > 0 ? (
          // Before the queue number: the whole check-in at a glance; a tap goes back to fix a step.
          <section aria-label={t("check")} className="grid gap-2 border-b border-border p-4 sm:grid-cols-3 sm:px-6">
            {steps.slice(0, last).map((s, i) => (
              <button key={s.key} type="button" onClick={() => go(i)} className="min-w-0 rounded-[8px] border border-border bg-surface-2 px-3 py-2 text-left transition-colors hover:border-border-strong">
                <span className="block text-[0.75rem] text-text-3">{s.label}</span>
                <span className="block truncate text-[0.875rem] font-semibold">{summary[s.key] ?? t("empty")}</span>
              </button>
            ))}
          </section>
        ) : null}

        {children}

        {/* Always in reach: the way forward stays at the bottom of the screen however long the step is. */}
        <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 flex flex-wrap items-center justify-between gap-3 rounded-b-[var(--radius-card)] border-t border-border bg-surface-2 px-4 py-3 sm:px-6 lg:bottom-0">
          <div className="flex min-w-0 items-center gap-3">
            {active > 0 ? (
              <button type="button" onClick={() => go(active - 1)} className={buttonClass("secondary", "md")}>
                <ArrowLeft aria-hidden className="size-4" /> {t("back")}
              </button>
            ) : null}
            <p className="min-w-0 text-[0.8125rem] text-text-2">
              {t("stepOf", { n: active + 1, total: steps.length })} · {steps[active]!.label}
              {summary.services && active > 0 && active < last ? <span className="ml-2 font-semibold tabular-nums text-text">{summary.services}</span> : null}
            </p>
          </div>
          {active < last ? (
            <button type="button" onClick={() => go(active + 1)} className={buttonClass("primary", "md", "max-sm:w-full")}>
              {t("next", { step: steps[active + 1]!.label })} <ArrowRight aria-hidden className="size-4" />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
