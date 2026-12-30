"use client";

import { CatalogName } from "@/components/catalog-name";
import { Clock, History, Plus, Search, Sparkles, Star, X, Zap } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Form } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import { TimesField } from "@/components/rx-times";
import { TabletFractionPicture } from "@/components/tablet-fraction";
import type { FormState } from "@/lib/form-state";
import { rxDrugLabel, rxHowText, type RxWords } from "@/lib/rx";
import { parseTimes, SLOTS } from "@/lib/rx-schedule";
import { findMedicines, matchScore, medicineLabel, medicineQuickLine, medicineSearchKey, type MedicineOption } from "@/lib/medicines";
import { drugKey, knowledgeFor, suggestedMeds, type DxKnowledge, type RxLine } from "@/lib/treatment-assist";
import { RX_WRITE_EVENT } from "@/components/rx-quick-write";
import { useMedicineBase } from "@/components/use-medicine-base";
import { SHEET_DX_EVENT } from "@/components/visit-sheet";

/**
 * Quick treatment on the visit sheet: one click adds what the doctor would
 * write anyway — the medicines they usually prescribe for the diagnosis now on
 * the sheet (learned from their own visits, ticked when used in at least half
 * of them), the patient's previous treatment, their most prescribed medicines
 * and the clinic's schemes. Everything goes through the normal prescription
 * checks (allergy screen included) and each line can be cancelled afterwards.
 */
export function TreatmentAssist({
  action,
  slug,
  encounterId,
  kb,
  favorites,
  previous,
  schemes,
  active,
  initialDx,
  allergies,
  tabletWord,
  hideAction,
  mine = [],
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  /** Takes a medicine off "Your most prescribed" for good. */
  hideAction?: (s: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  encounterId: string;
  kb: DxKnowledge[];
  favorites: (RxLine & { uses: number })[];
  /** Every medicine this doctor ever prescribed, the way they last wrote it: found by a few letters. */
  mine?: RxLine[];
  previous: { when: string; lines: RxLine[] } | null;
  schemes: { id: string; name: string; lines: RxLine[] }[];
  /** Medicines already prescribed in this visit (not offered again). */
  active: { drug: string }[];
  initialDx: string;
  allergies: string[];
  tabletWord: string;
}) {
  const t = useTranslations("clinic.rx");
  const [dx, setDx] = useState(initialDx);
  useEffect(() => {
    const now = (window as unknown as { __itmSheetDx?: string }).__itmSheetDx;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- picks up the sheet's current text once
    if (typeof now === "string") setDx(now);
    const on = (e: Event) => setDx(String((e as CustomEvent<string>).detail ?? ""));
    window.addEventListener(SHEET_DX_EVENT, on);
    return () => window.removeEventListener(SHEET_DX_EVENT, on);
  }, []);

  const words: RxWords = {
    slot: Object.fromEntries(SLOTS.map((s) => [s, t(`slot.${s}`)])) as RxWords["slot"],
    perDay: (count) => t("perDay", { count }),
    days: (count) => t("days", { count }),
    months: (count) => t("months", { count }),
    total: (amount, unit) => t("totalShort", { amount, unit: unit || tabletWord }),
  };
  const found = useMemo(() => knowledgeFor(dx, kb), [dx, kb]);
  const has = useMemo(() => new Set(active.map(drugKey)), [active]);
  // A returning patient: their previous treatment comes first; the usual medicines add only what it lacks.
  const prevLines = useMemo(() => (previous?.lines ?? []).filter((l) => !has.has(drugKey(l))), [previous, has]);
  const byDx = useMemo(() => suggestedMeds(found, [...active, ...prevLines]), [found, active, prevLines]);
  // Medicines the doctor just took off the list (saved on the server; gone here at once).
  const [gone, setGone] = useState<string[]>([]);
  const hideFav = (drug: string) => {
    setGone((g) => [...g, drug]);
    if (!hideAction) return;
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("kind", "medicine");
    fd.set("key", drug);
    void hideAction({ nonce: 0 }, fd);
  };
  const favs = favorites.filter((l) => !gone.includes(l.drug) && !has.has(drugKey(l)) && !byDx.some((b) => b.drug === l.drug) && !prevLines.some((p) => p.drug === l.drug)).slice(0, 10);

  const linesRef = useRef<HTMLInputElement>(null);
  const send = (lines: RxLine[]) => {
    if (linesRef.current) linesRef.current.value = JSON.stringify(lines.map(clean));
  };

  return (
    <Form action={action} className="space-y-4">
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />
      <input ref={linesRef} type="hidden" name="lines" defaultValue="[]" />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="flex items-center gap-2 text-[0.9375rem] font-semibold">
          <Zap aria-hidden className="size-4 text-accent" /> {t("quickTitle")}
        </p>
        <p className="text-[0.78125rem] text-text-2">{t("quickHint")}</p>
      </div>

      <MyMedicines slug={slug} lines={mine} has={has} words={words} onSend={send} />

      {/* The patient's previous treatment */}
      {prevLines.length ? (
        <Pick
          icon={<History aria-hidden className="size-4 text-text-2" />}
          title={t("previous", { date: previous!.when })}
          lines={prevLines}
          preset={() => true}
          words={words}
          onSend={send}
          addLabel={(n) => t("addChecked", { count: n })}
          primary
        />
      ) : null}

      {/* For the diagnosis on the sheet */}
      {found.length ? (
        byDx.length ? (
          <Pick
            key={found.map((f) => f.dx).join("|") + byDx.length}
            icon={<Sparkles aria-hidden className="size-4 text-accent" />}
            title={t("byDx", { dx: found.map((f) => f.dx).join(", ") })}
            lines={byDx}
            preset={(l) => ((l as RxLine & { share?: number }).share ?? 1) >= 0.5}
            words={words}
            onSend={send}
            addLabel={(n) => t("addChecked", { count: n })}
            primary={!prevLines.length}
          />
        ) : null
      ) : null}

      {/* One click: the doctor's most prescribed medicines, the clinic's schemes */}
      {favs.length || schemes.length ? (
        <div className="space-y-2">
          {favs.length ? (
            <>
              <p className="flex items-center gap-2 text-[0.84375rem] font-semibold text-text-2">
                <Star aria-hidden className="size-4" /> {t("favorites")}
              </p>
              <div className="flex flex-wrap gap-1.5">
                {favs.map((l) => (
                  <span key={l.drug} className="group/fav relative inline-flex max-w-full">
                    <button type="submit" onClick={() => send([l])} title={rxHowText({ ...l, durationDays: Number(l.durationDays) || null }, words)} className={cx("inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.84375rem] font-medium text-text hover:border-accent hover:text-accent", hideAction && "pr-8")}>
                      <Plus aria-hidden className="size-3.5 shrink-0" />
                      <span className="truncate">{rxDrugLabel(l)}</span>
                      <span className="shrink-0 text-text-3">· {l.dose}</span>
                    </button>
                    {hideAction ? (
                      // Shown under the pointer (always on a touch screen, and when reached with Tab).
                      <button
                        type="button"
                        onClick={() => hideFav(l.drug)}
                        aria-label={t("hideFav", { name: rxDrugLabel(l) })}
                        title={t("hideFavHint")}
                        className="absolute right-1 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-text-3 opacity-0 transition-[opacity,background-color,color] hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 group-hover/fav:opacity-100 [@media(hover:none)]:opacity-100"
                      >
                        <X aria-hidden className="size-3.5" />
                      </button>
                    ) : null}
                  </span>
                ))}
              </div>
            </>
          ) : null}
          {schemes.length ? (
            <>
              <p className="pt-1 text-[0.84375rem] font-semibold text-text-2">{t("schemesQuick")}</p>
              <div className="flex flex-wrap gap-1.5">
                {schemes.map((s) => (
                  <button key={s.id} type="submit" onClick={() => send(s.lines)} className={buttonClass("secondary", "sm")}>
                    <Plus aria-hidden className="size-4" /> <CatalogName name={s.name} /> <span className="text-text-3">({s.lines.length})</span>
                  </button>
                ))}
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      {allergies.length ? (
        <div className="space-y-2 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3 text-[0.875rem]">
          <p className="font-medium text-danger">{t("allergyCheck", { list: allergies.join(", ") })}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="allergyOverride" className="mt-0.5 size-4 accent-[var(--accent)]" />
            <span>{t("allergyConfirm")}</span>
          </label>
        </div>
      ) : null}
    </Form>
  );
}

/** A base entry with everything a prescription needs (the clinic's usual dose and how often), or null. */
function completeLine(m: MedicineOption, perDay: (n: number) => string): RxLine | null {
  const n = parseTimes(m.defaultTimes ?? "").length;
  const frequency = m.defaultFrequency ?? (n ? perDay(n) : "");
  if (!m.defaultDose || !frequency) return null;
  return { drug: medicineLabel(m), inn: m.inn ?? "", dose: m.defaultDose, frequency, route: m.defaultRoute ?? "", durationDays: m.defaultDays ? String(m.defaultDays) : "", times: m.defaultTimes ?? "", instructions: m.instructions ?? "", medicineId: m.id };
}

/**
 * A few letters find a medicine: first those the doctor has written before (one click puts it on with the
 * same dose, hours and note), then the rest of the clinic's base, every strength. A base entry without a
 * usual dose goes to the writing field below, where the doctor finishes the line.
 */
function MyMedicines({ slug, lines, has, words, onSend }: { slug: string; lines: RxLine[]; has: Set<string>; words: RxWords; onSend: (lines: RxLine[]) => void }) {
  const t = useTranslations("clinic.rx");
  const [q, setQ] = useState("");
  const { items, load } = useMedicineBase(slug);
  const typed = q.trim();
  const own = typed ? lines.filter((l) => matchScore(typed, { name: l.drug, inn: l.inn, key: medicineSearchKey({ name: l.drug, inn: l.inn }) }) > 0).slice(0, 12) : [];
  const ownKeys = new Set(own.map(drugKey));
  const base = typed ? findMedicines(items ?? [], typed, 30, !own.length).filter((m) => !ownKeys.has(drugKey({ drug: medicineLabel(m) }))) : [];
  const list = useRef<HTMLDivElement>(null);
  const row = "flex w-full items-start gap-2 rounded-[8px] border border-border px-2.5 py-2 text-left hover:border-accent hover:bg-accent-soft disabled:opacity-60 disabled:hover:border-border disabled:hover:bg-transparent";
  const line = (key: string, l: RxLine) => {
    const on = has.has(drugKey(l));
    return (
      <li key={key}>
        <button
          type="submit"
          disabled={on}
          onClick={() => {
            onSend([l]);
            setTimeout(() => setQ(""), 0);
          }}
          className={row}
        >
          <Plus aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
          <span className="min-w-0">
            <span className="block break-words text-[0.875rem] font-semibold">{rxDrugLabel(l)}</span>
            <span className="block text-[0.78125rem] text-text-2">{on ? t("alreadyOn") : rxHowText({ ...l, durationDays: Number(l.durationDays) || null }, words)}</span>
          </span>
        </button>
      </li>
    );
  };
  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
        <input
          type="search"
          value={q}
          aria-label={t("mineSearch")}
          placeholder={t("mineSearch")}
          onFocus={() => void load()}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            // Enter goes to the first match, it never sends the form by itself.
            if (e.key !== "Enter" && e.key !== "ArrowDown") return;
            e.preventDefault();
            list.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
          }}
          className="h-10 w-full rounded-[8px] border border-border-strong bg-surface-2 pl-9 pr-3 text-[0.9375rem] focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
        />
      </div>
      {own.length || base.length ? (
        <div ref={list} tabIndex={0} role="group" aria-label={t("mineSearch")} className="max-h-96 space-y-1.5 overflow-y-auto">
          {own.length ? <ul className="space-y-1">{own.map((l) => line(l.drug, l))}</ul> : null}
          {base.length ? (
            <>
              <p className="pt-1 text-[0.8125rem] font-semibold text-text-2">{t("fromBase")}</p>
              <ul className="space-y-1">
                {base.map((m) => {
                  const full = completeLine(m, words.perDay);
                  if (full || has.has(drugKey({ drug: medicineLabel(m) }))) return line(m.id, full ?? { drug: medicineLabel(m), inn: m.inn ?? "", dose: "", frequency: "", route: "", durationDays: "", times: "", instructions: "", medicineId: m.id });
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        onClick={() => {
                          window.dispatchEvent(new CustomEvent(RX_WRITE_EVENT, { detail: medicineQuickLine(m) }));
                          setQ("");
                        }}
                        className={row}
                      >
                        <Plus aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
                        <span className="min-w-0">
                          <span className="block break-words text-[0.875rem] font-semibold">{rxDrugLabel({ drug: medicineLabel(m), inn: m.inn })}</span>
                          <span className="block text-[0.78125rem] text-text-2">{t("writeDose")}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>
      ) : typed && items ? (
        <p className="text-[0.8125rem] text-text-2">{t("mineNone")}</p>
      ) : null}
    </div>
  );
}

/** A ticked list of medicine lines with one "add" button. */
function Pick({
  icon,
  title,
  lines,
  preset,
  note,
  words,
  onSend,
  addLabel,
  primary,
  collapsed,
}: {
  icon: React.ReactNode;
  title: string;
  lines: RxLine[];
  preset: (l: RxLine) => boolean;
  note?: (l: RxLine) => string;
  words: RxWords;
  onSend: (lines: RxLine[]) => void;
  addLabel: (n: number) => string;
  primary?: boolean;
  collapsed?: boolean;
}) {
  const t = useTranslations("clinic.rx");
  const [on, setOn] = useState<boolean[]>(() => lines.map(preset));
  const [open, setOpen] = useState(!collapsed);
  // Days are optional and can be changed per line before adding ("" = no number of days).
  const [days, setDays] = useState<string[]>(() => lines.map((l) => l.durationDays));
  // The hours too: another patient takes the same tablet at another time.
  const [times, setTimes] = useState<string[]>(() => lines.map((l) => l.times));
  const [timing, setTiming] = useState<number | null>(null);
  const final = lines.map((l, i) => {
    const at = times[i] ?? l.times;
    const n = parseTimes(at).length;
    return { ...l, durationDays: days[i] ?? l.durationDays, times: at, frequency: n && n !== parseTimes(l.times).length ? t("perDay", { count: n }) : l.frequency };
  });
  const chosen = final.filter((_, i) => on[i]);
  const dayOptions = (cur: string) => [...new Set(["", "3", "5", "7", "10", "14", "21", "30", "60", "90", ...(cur ? [cur] : [])])].sort((a, b) => Number(a || 0) - Number(b || 0));
  return (
    <div className={cx("rounded-[10px] border", primary ? "border-accent/50 bg-accent-soft/40" : "border-border-strong")}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-11 w-full items-center gap-2 px-4 py-2 text-left text-[0.875rem] font-semibold">
        {icon}
        <span className="min-w-0 flex-1">{title}</span>
        <span className="text-[0.78125rem] font-normal text-text-3">{lines.length}</span>
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border px-4 pb-4 pt-3">
          <ul className="space-y-1.5">
            {final.map((l, i) => (
              <li key={`${l.drug}-${i}`} className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <label className="flex min-w-0 basis-full cursor-pointer items-start gap-2.5 rounded-[8px] px-1 py-1 hover:bg-surface-2">
                  <input type="checkbox" checked={on[i] ?? false} onChange={(e) => setOn((o) => o.map((x, j) => (j === i ? e.target.checked : x)))} className="mt-1 size-4 shrink-0 accent-[var(--accent)]" />
                  <span className="min-w-0">
                    <span className="block text-[0.90625rem] font-semibold">{rxDrugLabel(l)}</span>
                    <span className="flex flex-wrap items-center gap-1.5 text-[0.8125rem] text-text-2">
                      <TabletFractionPicture dose={l.dose} />
                      {rxHowText({ ...l, durationDays: Number(l.durationDays) || null }, words)}
                      {note ? <span className="text-text-3">· {note(l)}</span> : null}
                    </span>
                  </span>
                </label>
                <button type="button" aria-expanded={timing === i} onClick={() => setTiming(timing === i ? null : i)} className="ml-6 inline-flex min-h-9 items-center gap-1 rounded-[8px] px-1.5 text-[0.78125rem] font-medium tabular-nums text-accent hover:bg-accent-soft">
                  <Clock aria-hidden className="size-3.5" /> {l.times || t("timeSet")}
                </button>
                <label className="flex shrink-0 items-center gap-1.5 text-[0.78125rem] text-text-2">
                  {t("daysLabel")}
                  <select
                    value={days[i] ?? ""}
                    onChange={(e) => setDays((d) => d.map((x, j) => (j === i ? e.target.value : x)))}
                    className="h-9 rounded-[8px] border border-border-strong bg-surface-2 px-2 text-[0.84375rem] text-text focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
                  >
                    {dayOptions(lines[i]!.durationDays).map((d) => (
                      <option key={d} value={d}>
                        {d ? t("days", { count: Number(d) }) : t("daysNone")}
                      </option>
                    ))}
                  </select>
                </label>
                {timing === i ? (
                  <div className="basis-full pl-7">
                    <TimesField value={l.times} onChange={(v) => setTimes((x) => x.map((y, j) => (j === i ? v : y)))} name={rxDrugLabel(l)} />
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
          <button type="submit" disabled={!chosen.length} onClick={() => onSend(chosen)} className={buttonClass(primary ? "primary" : "secondary", "md", "disabled:opacity-50")}>
            <Plus aria-hidden className="size-4" /> {addLabel(chosen.length)}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function clean(l: RxLine): RxLine {
  return { drug: l.drug, inn: l.inn, dose: l.dose, frequency: l.frequency, route: l.route, durationDays: l.durationDays, times: l.times, instructions: l.instructions, medicineId: l.medicineId };
}
