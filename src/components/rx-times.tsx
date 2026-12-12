"use client";

import { Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { parseTimes, SLOT_TIME, SLOTS, slotOf } from "@/lib/rx-schedule";

/** The hours a medicine is taken, each changed on its own ("08:00" → "08:30"); up to eight a day. */
export function TimesField({ value, onChange, name }: { value: string; onChange: (v: string) => void; name: string }) {
  const t = useTranslations("clinic.rx");
  const times = parseTimes(value).map((x) => x.padStart(5, "0"));
  const put = (list: string[]) => onChange([...new Set(list)].join(", "));
  const add = () => {
    const free = SLOTS.find((s) => !times.some((x) => slotOf(x) === s));
    const next = free ? SLOT_TIME[free] : ["10:00", "12:00", "16:00", "18:00", "00:00", "04:00"].find((x) => !times.includes(x));
    if (next) put([...times, next].sort());
  };
  return (
    <div role="group" aria-label={t("timesOf", { name })} className="flex flex-wrap items-center gap-1.5">
      {times.map((x, i) => (
        <span key={i} className="inline-flex items-center rounded-[10px] border border-border-strong bg-surface-2 pl-1 focus-within:border-accent">
          <input
            type="time"
            value={x}
            aria-label={t("timeN", { n: i + 1 })}
            // Half-typed hours give an empty value: the last whole one stays.
            onChange={(e) => e.target.value && put(times.map((y, j) => (j === i ? e.target.value : y)))}
            className="h-9 rounded-[8px] bg-transparent px-1 text-[0.875rem] tabular-nums text-text focus:outline-none focus:ring-2 focus:ring-[var(--focus)]"
          />
          <button type="button" onClick={() => put(times.filter((_, j) => j !== i))} aria-label={t("timeRemove", { time: x })} className="grid size-9 place-items-center rounded-[8px] text-text-3 hover:text-danger">
            <X aria-hidden className="size-3.5" />
          </button>
        </span>
      ))}
      {times.length < 8 ? (
        <button type="button" onClick={add} className="inline-flex min-h-9 items-center gap-1 rounded-[10px] border border-dashed border-border-strong px-2.5 text-[0.8125rem] font-medium text-text-2 hover:border-accent hover:text-accent">
          <Plus aria-hidden className="size-3.5" /> {t("timeAdd")}
        </button>
      ) : null}
    </div>
  );
}
