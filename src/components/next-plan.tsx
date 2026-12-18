"use client";

import { FlaskConical, Plus, Stethoscope, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";
import { matchesSearch } from "@/lib/search-text";

export interface PlanOption {
  id: string;
  name: string;
}

const split = (v: string) => v.split(",").filter(Boolean);

/**
 * "Next time": what the clinic will do and which results the patient brings.
 * Not a charge today - the desk gets the services ticked when the patient is
 * back. Values are posted with the sheet (ids and lab keys, comma separated).
 */
export function NextPlan({ services, labs, value, onChange }: { services: PlanOption[]; labs: PlanOption[]; value: { nextServices: string; nextLabs: string; nextNote: string }; onChange: (f: "nextServices" | "nextLabs" | "nextNote", v: string) => void }) {
  const t = useTranslations("nextPlan");
  const id = useId();
  return (
    <div className="space-y-2.5 rounded-[8px] border border-border bg-surface-2/50 p-3 text-[0.875rem] print:hidden">
      <div>
        <p className="font-semibold">{t("title")}</p>
        <p className="text-[0.8125rem] text-text-2">{t("hint")}</p>
      </div>
      <input type="hidden" name="nextServices" value={value.nextServices} />
      <input type="hidden" name="nextLabs" value={value.nextLabs} />
      <div className="grid gap-2.5 sm:grid-cols-2">
        {services.length ? <PlanPick icon={<Stethoscope aria-hidden className="size-4 text-accent" />} label={t("services")} placeholder={t("servicesFind")} options={services} chosen={split(value.nextServices)} onChange={(l) => onChange("nextServices", l.join(","))} max={30} /> : null}
        <PlanPick icon={<FlaskConical aria-hidden className="size-4 text-accent" />} label={t("labs")} placeholder={t("labsFind")} options={labs} chosen={split(value.nextLabs)} onChange={(l) => onChange("nextLabs", l.join(","))} max={60} />
      </div>
      <div>
        <label htmlFor={`${id}-n`} className="sr-only">
          {t("note")}
        </label>
        <input id={`${id}-n`} name="nextNote" value={value.nextNote} maxLength={1000} onChange={(e) => onChange("nextNote", e.target.value)} placeholder={t("note")} className="h-10 w-full rounded-[8px] border border-border-strong bg-surface px-3 text-[0.875rem] focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]" />
      </div>
    </div>
  );
}

function PlanPick({ icon, label, placeholder, options, chosen, onChange, max }: { icon: ReactNode; label: string; placeholder: string; options: PlanOption[]; chosen: string[]; onChange: (l: string[]) => void; max: number }) {
  const t = useTranslations("nextPlan");
  const id = useId();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const found = open ? options.filter((o) => !chosen.includes(o.id) && (!q.trim() || matchesSearch(o.name, q))).slice(0, 8) : [];
  const add = (x: string) => {
    if (chosen.length < max) onChange([...chosen, x]);
    setQ("");
  };
  return (
    <div className="min-w-0 space-y-1.5" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <label htmlFor={id} className="flex items-center gap-1.5 text-[0.8125rem] font-medium">
        {icon} {label}
      </label>
      {chosen.length ? (
        <ul className="flex flex-wrap gap-1">
          {chosen.map((c) => {
            const name = options.find((o) => o.id === c)?.name ?? "—";
            return (
              <li key={c} className="inline-flex max-w-full items-center rounded-[6px] border border-accent/50 bg-accent-soft pl-2.5 text-[0.8125rem] font-medium">
                <span className="min-w-0 break-words py-1">{name}</span>
                <button type="button" onClick={() => onChange(chosen.filter((x) => x !== c))} aria-label={t("remove", { name })} className="grid size-8 shrink-0 place-items-center rounded-[8px] text-text-2 hover:text-danger">
                  <X aria-hidden className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <div className="relative">
        <input
          id={id}
          value={q}
          autoComplete="off"
          placeholder={placeholder}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQ(e.target.value);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
              e.preventDefault();
              if (q.trim() && found[0]) add(found[0].id);
            } else if (e.key === "Escape") setOpen(false);
          }}
          className="h-10 w-full rounded-[8px] border border-border-strong bg-surface px-3 text-[0.875rem] focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
        />
        {found.length ? (
          <ul aria-label={label} className="absolute inset-x-0 top-[calc(100%+4px)] z-30 max-h-64 overflow-y-auto rounded-[8px] border border-border-strong bg-surface p-1 shadow-pop">
            {found.map((o) => (
              <li key={o.id}>
                {/* Safari does not focus a button on click: keep the field's focus so the list stays until the choice. */}
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => add(o.id)} className="flex min-h-9 w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left hover:bg-accent-soft">
                  <Plus aria-hidden className="size-3.5 shrink-0 text-accent" />
                  <span className="min-w-0 break-words">{o.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}
