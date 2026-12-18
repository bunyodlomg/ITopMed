"use client";

import { Moon, Pill, Sun, Sunrise, Sunset } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { useFormResult } from "@/components/ui/form";
import { medicineLabel, type MedicineOption } from "@/lib/medicines";
import { rxHowText, type RxWords } from "@/lib/rx";
import { parseTimes, SLOT_TIME, SLOTS, slotOf, slotsOf, type Slot } from "@/lib/rx-schedule";
import { TimesField } from "@/components/rx-times";
import { TabletFractionPicture } from "@/components/tablet-fraction";

const SLOT_ICON = { morning: Sunrise, noon: Sun, evening: Sunset, bedtime: Moon } as const;

const inputClass =
  "block h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-2 px-4 text-[0.9375rem] text-text placeholder:text-text-3 transition-[background-color,border-color,box-shadow] duration-150 hover:border-text-3 focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)] aria-[invalid=true]:border-danger";
const chipClass = "inline-flex min-h-8 items-center rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.78125rem] font-medium text-text hover:border-accent hover:text-accent";

type Fields = { drug: string; inn: string; dose: string; frequency: string; route: string; durationDays: string; times: string; instructions: string };
const EMPTY: Fields = { drug: "", inn: "", dose: "", frequency: "", route: "", durationDays: "", times: "", instructions: "" };

/**
 * The prescription's medicine fields with a live search of the clinic's
 * medicine catalog: type a few letters of the trade name or the INN (Latin or
 * Cyrillic), pick with the mouse or the arrow keys + Enter, and the name, INN,
 * dose, frequency, times and days are filled from the catalog - all of them
 * stay editable. A typed medicine can be kept in the catalog for next time.
 */
export function MedicinePicker({ slug, canManage, doseSuggestions, tabletWord }: { slug: string; canManage: boolean; doseSuggestions: string[]; tabletWord: string }) {
  const t = useTranslations("clinic.rx");
  const tm = useTranslations("medicines");
  const result = useFormResult();
  const id = useId();
  const [f, setF] = useState<Fields>(() => ({ ...EMPTY, ...Object.fromEntries(Object.entries(result.values ?? {}).filter(([k]) => k in EMPTY)) }));
  const [medicineId, setMedicineId] = useState("");
  const [items, setItems] = useState<MedicineOption[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState<MedicineOption | null>(null);
  const [save, setSave] = useState(true);
  const seq = useRef(0);
  const [seenNonce, setSeenNonce] = useState(result.nonce);
  // After a medicine was added the form stays open for the next one: start empty.
  if (result.nonce !== seenNonce) {
    setSeenNonce(result.nonce);
    if (result.ok) {
      setF(EMPTY);
      setMedicineId("");
      setPicked(null);
      setItems([]);
    }
  }

  useEffect(() => {
    if (!open) return;
    const q = f.drug.trim();
    const n = ++seq.current;
    const timer = setTimeout(async () => {
      try {
        const r = await fetch(`/c/${encodeURIComponent(slug)}/medicines/search?q=${encodeURIComponent(q)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!r.ok || n !== seq.current) return;
        const data = (await r.json()) as { items: MedicineOption[] };
        if (n === seq.current) {
          setItems(data.items);
          setActive(data.items.length ? 0 : -1);
        }
      } catch {
        /* offline or signed out: the fields keep working as plain text */
      }
    }, q ? 150 : 0);
    return () => clearTimeout(timer);
  }, [f.drug, open, slug]);

  const set = (k: keyof Fields, v: string) => setF((p) => ({ ...p, [k]: v }));
  const choose = (m: MedicineOption) => {
    setF((p) => ({
      drug: medicineLabel(m),
      inn: m.inn ?? "",
      dose: m.defaultDose ?? p.dose,
      frequency: m.defaultFrequency ?? p.frequency,
      route: m.defaultRoute ?? p.route,
      durationDays: m.defaultDays ? String(m.defaultDays) : p.durationDays,
      times: m.defaultTimes ?? p.times,
      instructions: m.instructions ?? p.instructions,
    }));
    setMedicineId(m.id);
    setPicked(m);
    setOpen(false);
  };
  const err = (k: string) => {
    const e = result.fieldErrors?.[k];
    return e ? e : null;
  };
  const tErr = useTranslations();
  const listId = `${id}-list`;
  const food = t.raw("foodPresets") as string[];
  const notes = t.raw("notePresets") as string[];
  const words: RxWords = {
    slot: Object.fromEntries(SLOTS.map((s) => [s, t(`slot.${s}`)])) as RxWords["slot"],
    perDay: (count) => t("perDay", { count }),
    days: (count) => t("days", { count }),
    months: (count) => t("months", { count }),
    total: (amount, unit) => t("totalShort", { amount, unit: unit || tabletWord }),
  };

  // When: the four times of the day. A slot keeps the doctor's own clock time if one was typed.
  const chosen = slotsOf(f.times);
  const [autoFreq, setAutoFreq] = useState(true);
  const toggleSlot = (slot: Slot) => {
    const now = parseTimes(f.times);
    const rest = now.filter((x) => slotOf(x) !== slot);
    setTimes(rest.length < now.length ? rest : [...now, SLOT_TIME[slot]]);
  };
  const setTimes = (list: string[]) => {
    const ordered = SLOTS.flatMap((s) => list.filter((x) => slotOf(x) === s));
    setF((p) => ({
      ...p,
      times: ordered.join(", "),
      // "kuniga 2 mahal" follows the ticks until the doctor writes the frequency by hand.
      frequency: autoFreq || !p.frequency.trim() ? (ordered.length ? t("perDay", { count: ordered.length }) : "") : p.frequency,
    }));
  };
  // With food: one choice, kept at the start of the instructions.
  const foodNow = food.find((x) => f.instructions.toLocaleLowerCase().includes(x.toLocaleLowerCase())) ?? null;
  const setFood = (x: string | null) => {
    let rest = f.instructions;
    for (const o of food) rest = rest.replace(new RegExp(`\\s*${o.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*,?`, "i"), " ");
    rest = rest.replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s{2,}/g, " ");
    set("instructions", [x, rest].filter(Boolean).join(", "));
  };
  const addNote = (x: string) => set("instructions", f.instructions.toLocaleLowerCase().includes(x.toLocaleLowerCase()) ? f.instructions : [f.instructions.trim(), x].filter(Boolean).join(", "));
  const dayChoices = [3, 5, 7, 10, 14, 21, 30, 60, 90];
  // Long-term treatment (e.g. blood pressure tablets): no number of days, the note says so.
  const longTermNote = t("daysLongTermNote");
  const longTerm = f.instructions.toLocaleLowerCase().includes(longTermNote.toLocaleLowerCase());
  const withoutLongTerm = (s: string) =>
    s
      .replace(new RegExp(`\\s*,?\\s*${longTermNote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"), "")
      .replace(/^[\s,]+|[\s,]+$/g, "");
  const setDays = (v: string) => setF((p) => ({ ...p, durationDays: v, instructions: v ? withoutLongTerm(p.instructions) : p.instructions }));
  const toggleLongTerm = () =>
    setF((p) => (longTerm ? { ...p, instructions: withoutLongTerm(p.instructions) } : { ...p, durationDays: "", instructions: [p.instructions.trim(), longTermNote].filter(Boolean).join(", ") }));
  const preview = f.drug.trim() && f.dose.trim() ? `${f.drug.trim()}${f.inn.trim() ? ` (${f.inn.trim()})` : ""} — ${rxHowText({ ...f, durationDays: Number(f.durationDays) || null }, words)}` : "";

  const field = (k: keyof Fields, label: string, opts: { hint?: string; placeholder?: string; optional?: boolean; inputMode?: "numeric"; required?: boolean; className?: string; onEdit?: () => void } = {}) => (
    <div className={`min-w-0 space-y-1.5 ${opts.className ?? ""}`}>
      <label htmlFor={`${id}-${k}`} className="block text-[0.8125rem] font-medium">
        {label}
        {opts.optional ? <span className="ml-1 font-normal text-text-3">({tm("optional")})</span> : null}
      </label>
      <input
        id={`${id}-${k}`}
        name={k}
        value={f[k]}
        onChange={(e) => {
          set(k, e.target.value);
          opts.onEdit?.();
        }}
        placeholder={opts.placeholder}
        inputMode={opts.inputMode}
        required={opts.required}
        autoComplete="off"
        aria-invalid={err(k) ? true : undefined}
        aria-describedby={err(k) || opts.hint ? `${id}-${k}-msg` : undefined}
        className={inputClass}
      />
      {err(k) ? (
        <p id={`${id}-${k}-msg`} className="text-[0.8125rem] text-danger">
          {tErr(err(k) as never)}
        </p>
      ) : opts.hint ? (
        <p id={`${id}-${k}-msg`} className="text-[0.78125rem] text-text-3">
          {opts.hint}
        </p>
      ) : null}
    </div>
  );

  const groupLabel = "mb-2 block text-[0.84375rem] font-semibold text-text";

  return (
    <div className="space-y-5">
      <input type="hidden" name="medicineId" value={medicineId} />
      <div className="relative">
        <label htmlFor={`${id}-drug`} className={groupLabel}>
          {t("drug")}
        </label>
        <div className="relative">
          {picked?.hasPhoto ? (
            // eslint-disable-next-line @next/next/no-img-element -- small private thumbnail served by our own route
            <img src={`/c/${slug}/medicines/${picked.id}/photo`} alt="" className="pointer-events-none absolute left-2 top-1/2 size-8 -translate-y-1/2 rounded-[6px] object-cover" />
          ) : (
            <Pill aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-text-3" />
          )}
          <input
            id={`${id}-drug`}
            name="drug"
            role="combobox"
            aria-expanded={open && items.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && active >= 0 ? `${id}-opt-${active}` : undefined}
            aria-invalid={err("drug") ? true : undefined}
            aria-describedby={`${id}-drug-msg`}
            value={f.drug}
            required
            autoComplete="off"
            spellCheck={false}
            placeholder={tm("searchPlaceholder")}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onChange={(e) => {
              set("drug", e.target.value);
              setOpen(true);
              if (medicineId) {
                setMedicineId("");
                setPicked(null);
              }
            }}
            onKeyDown={(e) => {
              if (!open || !items.length) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => (a + 1) % items.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
              } else if (e.key === "Enter" && active >= 0) {
                e.preventDefault();
                choose(items[active]!);
              } else if (e.key === "Escape") setOpen(false);
            }}
            className={`${inputClass} h-12 pl-12 text-[1rem] font-medium`}
          />
        </div>
        {err("drug") ? (
          <p id={`${id}-drug-msg`} className="mt-1.5 text-[0.8125rem] text-danger">
            {tErr(err("drug") as never)}
          </p>
        ) : (
          <p id={`${id}-drug-msg`} className="mt-1.5 text-[0.78125rem] text-text-3">
            {picked ? tm("pickedHint") : tm("searchHint")}
          </p>
        )}
        {open && items.length > 0 ? (
          <ul id={listId} role="listbox" aria-label={tm("results")} className="absolute inset-x-0 top-[5rem] z-30 max-h-80 overflow-y-auto rounded-[var(--radius-control)] border border-border-strong bg-surface p-1 shadow-lg">
            {items.map((m, i) => (
              <li
                key={m.id}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === active}
                onMouseDown={(e) => {
                  e.preventDefault();
                  choose(m);
                }}
                onMouseEnter={() => setActive(i)}
                className={`flex cursor-pointer items-center gap-3 rounded-[8px] px-2.5 py-2 ${i === active ? "bg-accent-soft" : ""}`}
              >
                {m.hasPhoto ? (
                  // eslint-disable-next-line @next/next/no-img-element -- small private thumbnail served by our own route
                  <img src={`/c/${slug}/medicines/${m.id}/photo`} alt="" className="size-10 shrink-0 rounded-[8px] border border-border object-cover" loading="lazy" />
                ) : (
                  <span className="grid size-10 shrink-0 place-items-center rounded-[8px] bg-surface-2 text-text-3">
                    <Pill aria-hidden className="size-5" />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block truncate text-[0.875rem] font-semibold">
                    {medicineLabel(m)}
                    {m.inn ? <span className="font-normal text-text-2"> ({m.inn})</span> : null}
                  </span>
                  <span className="block truncate text-[0.78125rem] text-text-3">{[tm(`form.${m.form}` as never), m.drugGroup, m.defaultDose, m.defaultFrequency].filter(Boolean).join(" · ")}</span>
                </span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {!medicineId && canManage && f.drug.trim().length >= 2 ? (
        <label className="flex items-start gap-2 text-[0.84375rem]">
          <input type="checkbox" name="saveToCatalog" checked={save} onChange={(e) => setSave(e.target.checked)} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
          <span>{tm("saveToCatalog")}</span>
        </label>
      ) : null}

      {/* Dose: the tablet piece as a picture, one tap */}
      <fieldset>
        <legend className={groupLabel}>{t("doseLabel")}</legend>
        <div className="flex flex-wrap items-center gap-2">
          {doseSuggestions.map((d) => {
            const v = `${d} ${tabletWord}`;
            const on = f.dose.trim() === v;
            return (
              <button key={d} type="button" aria-pressed={on} onClick={() => set("dose", v)} className={pick(on, "min-h-11 gap-2 px-3")}>
                <TabletFractionPicture dose={d} wholeToo />
                <span className="text-[0.9375rem] font-bold tabular-nums">{d.replace("1/2", "½").replace("1/4", "¼").replace("3/4", "¾").replace("1/8", "⅛")}</span>
              </button>
            );
          })}
          <input
            name="dose"
            aria-label={t("doseLabel")}
            value={f.dose}
            onChange={(e) => set("dose", e.target.value)}
            required
            placeholder={t("doseOther")}
            autoComplete="off"
            aria-invalid={err("dose") ? true : undefined}
            className={`${inputClass} h-11 w-auto min-w-[12rem] flex-1`}
          />
        </div>
        {err("dose") ? <p className="mt-1.5 text-[0.8125rem] text-danger">{tErr(err("dose") as never)}</p> : null}
      </fieldset>

      {/* When: morning / noon / evening / bedtime */}
      <fieldset>
        <legend className={groupLabel}>{t("whenLabel")}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {SLOTS.map((s) => {
            const c = chosen.find((x) => x.slot === s);
            const Icon = SLOT_ICON[s];
            return (
              <button key={s} type="button" aria-pressed={Boolean(c)} onClick={() => toggleSlot(s)} className={pick(Boolean(c), "min-h-14 flex-col justify-center gap-0.5 px-2 py-2")}>
                <span className="flex items-center gap-1.5 text-[0.875rem] font-semibold">
                  <Icon aria-hidden className="size-4" />
                  {t(`slot.${s}`)}
                </span>
                <span className="text-[0.78125rem] tabular-nums opacity-80">{c?.time ?? SLOT_TIME[s]}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[0.78125rem] text-text-3">{chosen.length ? <strong className="font-semibold text-text">{f.frequency || t("perDay", { count: chosen.length })}</strong> : t("whenHint")}</p>
        {chosen.length ? (
          <div className="mt-2">
            <TimesField value={f.times} onChange={(v) => setTimes(parseTimes(v))} name={f.drug.trim() || t("drug")} />
          </div>
        ) : null}
        <input type="hidden" name="frequency" value={f.frequency || (chosen.length ? t("perDay", { count: chosen.length }) : "")} />
        <input type="hidden" name="times" value={f.times} />
        {err("frequency") ? <p className="mt-1.5 text-[0.8125rem] text-danger">{tErr(err("frequency") as never)}</p> : null}
      </fieldset>

      <div className="grid gap-5 lg:grid-cols-2">
        {/* With food */}
        <fieldset>
          <legend className={groupLabel}>{t("foodLabel")}</legend>
          <div className="flex flex-wrap gap-2">
            {food.map((x) => (
              <button key={x} type="button" aria-pressed={foodNow === x} onClick={() => setFood(foodNow === x ? null : x)} className={pick(foodNow === x, "min-h-10 px-3 text-[0.84375rem] font-medium")}>
                {x}
              </button>
            ))}
            <button type="button" aria-pressed={!foodNow} onClick={() => setFood(null)} className={pick(!foodNow, "min-h-10 px-3 text-[0.84375rem] font-medium")}>
              {t("foodAny")}
            </button>
          </div>
        </fieldset>

        {/* How many days: optional. A second tap clears it; "long-term" = no end date. */}
        <fieldset>
          <legend className={groupLabel}>
            {t("daysLabel")}
            <span className="ml-1 font-normal text-text-3">({tm("optional")})</span>
          </legend>
          <div className="flex flex-wrap items-center gap-2">
            {dayChoices.map((n) => (
              <button key={n} type="button" aria-pressed={f.durationDays === String(n)} onClick={() => setDays(f.durationDays === String(n) ? "" : String(n))} className={pick(f.durationDays === String(n), "min-h-10 min-w-11 justify-center px-2.5 text-[0.875rem] font-semibold tabular-nums")}>
                {n}
              </button>
            ))}
            <button type="button" aria-pressed={longTerm} onClick={() => toggleLongTerm()} className={pick(longTerm, "min-h-10 px-3 text-[0.84375rem] font-medium")}>
              {t("daysLongTerm")}
            </button>
            <button type="button" aria-pressed={!f.durationDays && !longTerm} onClick={() => setDays("")} className={pick(!f.durationDays && !longTerm, "min-h-10 px-3 text-[0.84375rem] font-medium")}>
              {t("daysNone")}
            </button>
            <input
              name="durationDays"
              aria-label={t("duration")}
              inputMode="numeric"
              value={f.durationDays}
              onChange={(e) => setDays(e.target.value.replace(/\D/g, "").slice(0, 4))}
              placeholder={t("daysOther")}
              className={`${inputClass} h-10 w-24`}
            />
          </div>
          {err("durationDays") ? <p className="mt-1.5 text-[0.8125rem] text-danger">{tErr(err("durationDays") as never)}</p> : <p className="mt-1.5 text-[0.78125rem] text-text-3">{t("daysHint")}</p>}
        </fieldset>
      </div>

      <div className="space-y-2">
        <label htmlFor={`${id}-instructions`} className={groupLabel}>
          {t("noteLabel")}
          <span className="ml-1 font-normal text-text-3">({tm("optional")})</span>
        </label>
        <textarea id={`${id}-instructions`} name="instructions" rows={2} value={f.instructions} onChange={(e) => set("instructions", e.target.value)} className={`${inputClass} h-auto py-2.5`} />
        <div className="flex flex-wrap gap-1.5">
          {notes.map((x) => (
            <button key={x} type="button" onClick={() => addNote(x)} className={chipClass}>
              + {x}
            </button>
          ))}
        </div>
      </div>

      <details className="group rounded-[var(--radius-control)] border border-border">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[0.84375rem] font-medium text-text-2">{t("more")}</summary>
        <div className="grid gap-3 border-t border-border p-4 sm:grid-cols-2">
          {field("inn", t("inn"), { hint: t("innHint"), optional: true, className: "sm:col-span-2" })}
          {field("route", t("route"), { placeholder: t("routePlaceholder"), optional: true })}
          <div className="min-w-0 space-y-1.5">
            <label htmlFor={`${id}-times-edit`} className="block text-[0.8125rem] font-medium">
              {t("timesLabel")}
            </label>
            <input id={`${id}-times-edit`} value={f.times} onChange={(e) => set("times", e.target.value)} placeholder="08:00, 20:00" className={inputClass} />
            <p className="text-[0.78125rem] text-text-3">{t("timesHint")}</p>
          </div>
          <div className="min-w-0 space-y-1.5 sm:col-span-2">
            <label htmlFor={`${id}-freq-edit`} className="block text-[0.8125rem] font-medium">
              {t("frequency")}
            </label>
            <input
              id={`${id}-freq-edit`}
              value={f.frequency}
              onChange={(e) => {
                set("frequency", e.target.value);
                setAutoFreq(false);
              }}
              placeholder={t("frequencyPlaceholder")}
              className={inputClass}
            />
          </div>
        </div>
      </details>

      {/* What the patient will read */}
      {preview ? (
        <div className="rounded-[var(--radius-control)] border border-accent/40 bg-accent-soft px-4 py-3" aria-live="polite">
          <p className="text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-accent">{t("preview")}</p>
          <p className="mt-1 text-[0.9375rem] font-medium text-text">{preview}</p>
        </div>
      ) : null}
    </div>
  );
}

/** A toggle tile: chosen = accent, otherwise a plain bordered tile, clear in light and dark. */
function pick(on: boolean, extra: string) {
  return `inline-flex items-center rounded-[8px] border transition-colors ${on ? "border-accent bg-accent-soft text-accent ring-1 ring-accent" : "border-border-strong bg-surface-2 text-text hover:border-accent"} ${extra}`;
}
