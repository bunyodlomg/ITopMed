"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { paperOptionAction } from "@/app/care-actions";
import type { PaperOptionKey } from "@/server/clinic/paper-options";

/**
 * The doctor's own paper choices, switched right above the paper and kept for every next paper
 * (whoever prints it, the desk too): lab results on the visit paper, one sheet, drafted conclusion.
 * Not printed.
 */
export function PaperOptionsBar({ slug, options }: { slug: string; options: Partial<Record<PaperOptionKey, boolean>> }) {
  const t = useTranslations("clinic.paperOptions");
  const router = useRouter();
  const [state, setState] = useState(options);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const keys = Object.keys(options) as PaperOptionKey[];
  if (!keys.length) return null;
  return (
    <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] border border-border bg-surface px-3 py-2 text-[0.8125rem] print:hidden" disabled={pending}>
      <legend className="sr-only">{t("legend")}</legend>
      <span aria-hidden className="font-semibold text-text-2">{t("legend")}</span>
      {keys.map((k) => (
        <label key={k} className="inline-flex min-h-9 cursor-pointer items-center gap-2" title={t(`${k}Hint`)}>
          <input
            type="checkbox"
            className="size-4 accent-[var(--accent-solid)]"
            checked={Boolean(state[k])}
            onChange={(e) => {
              const on = e.target.checked;
              setState((s) => ({ ...s, [k]: on }));
              setError(null);
              start(async () => {
                const r = await paperOptionAction(slug, k, on);
                if (r.ok) router.refresh();
                else {
                  setState((s) => ({ ...s, [k]: !on }));
                  setError(r.message ?? "errors.generic");
                }
              });
            }}
          />
          {t(k)}
        </label>
      ))}
      {error ? (
        <span role="alert" className="font-medium text-danger">
          {t("failed")}
        </span>
      ) : null}
    </fieldset>
  );
}
