"use client";

import { Check, FlaskConical, Printer, Search, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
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
 * or Cyrillic, then save or save-and-print. What is ticked stays listed on top
 * as chips, so the doctor sees the whole referral at a glance.
 */
export function LabReferralPicker({
  action,
  slug,
  encounterId,
  groups,
  initial,
  initialNote,
  names,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  encounterId: string;
  groups: PickerGroup[];
  initial: string[];
  initialNote: string;
  /** Printed name of every item key ("toxo.igm" → "Toxoplasma gondii IgM"), for the chips. */
  names: Record<string, string>;
}) {
  const t = useTranslations("labRef");
  const [chosen, setChosen] = useState<string[]>(initial);
  const [q, setQ] = useState("");
  const has = (k: string) => chosen.includes(k);
  const toggle = (k: string) => setChosen((c) => (c.includes(k) ? c.filter((x) => x !== k) : [...c, k]));
  const needle = searchText(q);
  const shown = useMemo(
    () =>
      needle
        ? groups
            .map((g) => ({ ...g, tests: searchText(g.label).includes(needle) ? g.tests : g.tests.filter((x) => searchText(x.label).includes(needle)) }))
            .filter((g) => g.tests.length)
        : groups,
    [groups, needle],
  );

  return (
    <Form action={action} className="space-y-4">
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />
      {chosen.map((k) => (
        <input key={k} type="hidden" name="items" value={k} />
      ))}

      {/* One line that never changes height: ticking a test does not move the blank under the pointer */}
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 rounded-[12px] border border-border-strong bg-surface-2 px-3">
        <p className="text-[0.875rem] font-semibold" role="status">
          {chosen.length ? t("chosen", { count: chosen.length }) : t("none")}
        </p>
        {chosen.length ? (
          <button type="button" onClick={() => setChosen([])} className="min-h-9 px-2 text-[0.8125rem] font-medium text-text-2 hover:text-danger">
            {t("clear")}
          </button>
        ) : null}
      </div>

      <label className="relative block">
        <span className="sr-only">{t("search")}</span>
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("search")}
          className="h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-2 pl-9 pr-3 text-[0.9375rem] text-text placeholder:text-text-3 focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
        />
      </label>

      {/* The blank: groups in the order of the paper, in columns on a wide screen */}
      {shown.length ? (
        <div className="gap-4 md:columns-2 2xl:columns-3 [&>*]:mb-4 [&>*]:break-inside-avoid">
          {shown.map((g) => (
            <fieldset key={g.key} className="rounded-[14px] border border-border-strong bg-surface">
              <legend className="sr-only">{g.label}</legend>
              <p aria-hidden className="rounded-t-[13px] bg-accent-soft px-3 py-1.5 text-[0.78125rem] font-bold uppercase tracking-[0.04em] text-accent">
                {g.label}
              </p>
              <ul className="divide-y divide-border">
                {g.tests.map((x) =>
                  x.variants.length ? (
                    <li key={x.code} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-1.5">
                      <span className="min-w-0 text-[0.875rem]">{x.label}</span>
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
                              className={cx("inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 text-[0.75rem] font-semibold", has(k) ? "border-accent bg-accent-soft text-accent" : "border-border-strong bg-surface-2 text-text-2 hover:border-accent")}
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
                      <label className="flex min-h-10 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-[0.875rem] hover:bg-surface-2 has-[:checked]:bg-accent-soft/60 has-[:checked]:font-medium">
                        <input type="checkbox" checked={has(x.code)} onChange={() => toggle(x.code)} className="size-4 shrink-0 accent-[var(--accent)]" />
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

      {/* The whole referral at a glance, next to the buttons that save and print it */}
      {chosen.length ? (
        <ul aria-label={t("chosen", { count: chosen.length })} className="flex flex-wrap gap-1.5 rounded-[14px] border border-accent/40 bg-accent-soft/40 p-3">
          {chosen.map((k) => (
            <li key={k}>
              <button type="button" onClick={() => toggle(k)} aria-label={t("remove", { name: names[k] ?? k })} className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border border-accent/50 bg-surface px-3 text-left text-[0.8125rem] font-medium text-text hover:border-danger">
                <span className="truncate">{names[k] ?? k}</span>
                <X aria-hidden className="size-3.5 shrink-0 text-text-2" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <label className="block">
        <span className="mb-1.5 block text-[0.875rem] font-semibold">{t("note")}</span>
        <textarea name="note" defaultValue={initialNote} rows={2} maxLength={1000} className="block w-full rounded-[10px] border border-border-strong bg-surface-2 px-3 py-2 text-[0.9375rem] text-text focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--focus)]" />
      </label>

      <div className="flex flex-wrap gap-2">
        <button name="op" value="print" className={buttonClass("primary", "md")}>
          <Printer aria-hidden className="size-4" /> {t("saveAndPrint")}
        </button>
        <button name="op" value="save" className={buttonClass("secondary", "md")}>
          <FlaskConical aria-hidden className="size-4" /> {t("save")}
        </button>
      </div>
    </Form>
  );
}
