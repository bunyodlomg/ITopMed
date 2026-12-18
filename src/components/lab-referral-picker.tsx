"use client";

import { Check, FlaskConical, Plus, Printer, Search } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Form } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { searchText } from "@/lib/search-text";

export interface PickerGroup {
  key: string;
  label: string;
  tests: { code: string; label: string; variants: { key: string; label: string }[] }[];
}

/**
 * The clinic's lab blank on screen, in the order of the paper: tick tests (and
 * IgM / IgG / avidity where the paper has those boxes), search by name in Latin
 * or Cyrillic, then save or save-and-print. A ticked test is filled with the
 * accent colour in its own place on the blank; "only the chosen" shows just those.
 */
export function LabReferralPicker({
  action,
  slug,
  encounterId,
  groups,
  initial,
  initialNote,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  encounterId: string;
  groups: PickerGroup[];
  initial: string[];
  initialNote: string;
}) {
  const t = useTranslations("labRef");
  const [chosen, setChosen] = useState<string[]>(initial);
  const [q, setQ] = useState("");
  const [only, setOnly] = useState(false);
  const has = (k: string) => chosen.includes(k);
  const toggle = (k: string) => setChosen((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  const needle = searchText(q);
  const isOn = (x: PickerGroup["tests"][number]) => chosen.some((k) => k === x.code || k.startsWith(`${x.code}.`));
  const shown = useMemo(
    () =>
      needle
        ? groups
            .map((g) => ({ ...g, tests: searchText(g.label).includes(needle) ? g.tests : g.tests.filter((x) => searchText(x.label).includes(needle)) }))
            .filter((g) => g.tests.length)
        : groups,
    [groups, needle],
  );
  // In the visit's tool rail the count and the save buttons go into the tab's fixed foot: they never
  // scroll away and never cover the list. Anywhere else they stay at the end of the form.
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the rail's foot exists only in the browser
    setFoot(document.getElementById("rail-foot-lab"));
  }, []);
  const formId = `lab-ref-${encounterId}`;
  // Outside the form in the page, the buttons still send it (form="…").
  const bar = (
    <div className="space-y-2">
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
        <p className="text-[0.875rem] font-semibold" role="status">
          {chosen.length ? t("chosen", { count: chosen.length }) : t("none")}
        </p>
        {chosen.length ? (
          <span className="flex gap-1">
            <button type="button" aria-pressed={only} onClick={() => setOnly((o) => !o)} className={cx("min-h-9 rounded-[8px] px-2.5 text-[0.8125rem] font-medium", only ? "bg-accent-soft text-accent" : "text-text-2 hover:text-accent")}>
              {t("onlyChosen")}
            </button>
            <button
              type="button"
              onClick={() => {
                setChosen([]);
                setOnly(false);
              }}
              className="min-h-9 px-2 text-[0.8125rem] font-medium text-text-2 hover:text-danger"
            >
              {t("clear")}
            </button>
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <button form={formId} name="op" value="print" className={buttonClass("primary", "md")}>
          <Printer aria-hidden className="size-4" /> {t("saveAndPrint")}
        </button>
        <button form={formId} name="op" value="save" className={buttonClass("secondary", "md")}>
          <FlaskConical aria-hidden className="size-4" /> {t("save")}
        </button>
      </div>
    </div>
  );

  return (
    <Form action={action} id={formId} className="space-y-4">
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />
      {chosen.map((k) => (
        <input key={k} type="hidden" name="items" value={k} />
      ))}

      <label className="relative block">
        <span className="sr-only">{t("search")}</span>
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("search")}
          className="h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-2 pl-9 pr-3 text-[0.9375rem] text-text placeholder:text-text-3 focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
        />
      </label>

      {/* The blank: groups in the order of the paper, in columns on a wide screen */}
      {shown.length ? (
        <div className="space-y-3">
          {shown.map((g) => ({ ...g, tests: only && chosen.length ? g.tests.filter(isOn) : g.tests })).filter((g) => g.tests.length).map((g) => (
            <fieldset key={g.key} className="rounded-[10px] border border-border-strong bg-surface">
              <legend className="sr-only">{g.label}</legend>
              <p aria-hidden className="rounded-t-[8px] bg-accent-soft px-3 py-1.5 text-[0.78125rem] font-bold uppercase tracking-[0.04em] text-accent">
                {g.label}
                {g.tests.some(isOn) ? <span className="ml-2 rounded-[6px] bg-accent-solid px-2 py-0.5 text-[0.75rem] tabular-nums text-on-accent">{g.tests.filter(isOn).length}</span> : null}
              </p>
              <ul className="divide-y divide-border">
                {g.tests.map((x) =>
                  x.variants.length ? (
                    <li key={x.code} className={cx("flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-l-4 px-3 py-1.5", isOn(x) ? "border-accent bg-accent-soft" : "border-transparent")}>
                      <span className={cx("min-w-0 text-[0.875rem]", isOn(x) && "font-bold text-accent")}>{x.label}</span>
                      <span className="flex flex-wrap gap-1">
                        {x.variants.map((v) => {
                          const k = `${x.code}.${v.key}`;
                          return (
                            <button
                              key={k}
                              type="button"
                              aria-pressed={has(k)}
                              aria-label={t("variantOf", { name: x.label, variant: v.label })}
                              onClick={() => toggle(k)}
                              className={cx("inline-flex min-h-8 items-center gap-1 rounded-[8px] border px-2.5 text-[0.75rem] font-semibold", has(k) ? "border-accent bg-accent-solid text-on-accent" : "border-border-strong bg-surface-2 text-text-2 hover:border-accent")}
                            >
                              {has(k) ? <Check aria-hidden className="size-3" /> : null}
                              {v.label}
                            </button>
                          );
                        })}
                      </span>
                    </li>
                  ) : (
                    <li key={x.code}>
                      <label className={cx("flex min-h-10 cursor-pointer items-center gap-2.5 border-l-4 px-3 py-1.5 text-[0.875rem]", has(x.code) ? "border-accent bg-accent-solid font-bold text-on-accent" : "border-transparent hover:bg-surface-2", "focus-within:ring-4 focus-within:ring-inset focus-within:ring-[var(--focus)]")}>
                        <input type="checkbox" checked={has(x.code)} onChange={() => toggle(x.code)} className="sr-only" />
                        <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-[6px] border-2", has(x.code) ? "border-on-accent" : "border-border-strong")}>
                          {has(x.code) ? <Check className="size-3.5" strokeWidth={3} /> : null}
                        </span>
                        <span className="min-w-0">{x.label}</span>
                      </label>
                    </li>
                  ),
                )}
              </ul>
            </fieldset>
          ))}
        </div>
      ) : (
        <p className="text-[0.875rem] text-text-2">{t("nothingFound")}</p>
      )}

      {/* Tests not on the blank: rarely needed, folded away (open when there already is one). */}
      <details open={Boolean(initialNote)} className="group rounded-[10px] border border-border">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-[0.875rem] font-medium text-text-2 hover:text-text [&::-webkit-details-marker]:hidden">
          <Plus aria-hidden className="size-4 shrink-0 text-accent transition-transform group-open:rotate-45" />
          <span className="min-w-0 flex-1">{t("note")}</span>
        </summary>
        <div className="border-t border-border p-3">
          <label className="block">
            <span className="sr-only">{t("note")}</span>
            <textarea name="note" defaultValue={initialNote} rows={2} maxLength={1000} className="block w-full rounded-[8px] border border-border-strong bg-surface-2 px-3 py-2 text-[0.9375rem] text-text focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]" />
          </label>
        </div>
      </details>

      {/* How many are ticked, save, save and print: in the rail's fixed foot, else here. */}
      {foot ? createPortal(bar, foot) : <div className="border-t border-border pt-3">{bar}</div>}
    </Form>
  );
}
