"use client";

import { ClipboardList, PenLine, Plus, Star, TriangleAlert, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Form, useFormResult } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { rxDrugLabel, rxHowText, type RxWords } from "@/lib/rx";
import { findMedicines, medicineLabel, medicineQuickLine, type MedicineOption } from "@/lib/medicines";
import { parseQuickLines, quickNameTyped, type QuickRx } from "@/lib/rx-quick";
import { SLOTS } from "@/lib/rx-schedule";
import { drugKey, type RxLine } from "@/lib/treatment-assist";
import { mergePicked, pickedFor, rxOwnLine, type PickedLine } from "@/lib/rx-own-line";
import { useMedicineBase } from "@/components/use-medicine-base";
import { SHEET_PLAN_EVENT } from "@/components/visit-sheet";

/** A line sent here (a medicine chosen from the base) goes into the writing field, the cursor after it. */
export const RX_WRITE_EVENT = "itm-rx-write";

const TIME_CHIPS = ["8:00", "8:00-20:00", "8:30-20:30", "8:00-14:00-20:00", "19:00", "22:00"];
const DAY_CHIPS = [3, 5, 7, 10, 14];
const MONTH_CHIPS = [1, 3];

/**
 * The fastest way to write the treatment: the doctor types (or pastes) the
 * lines exactly as on the paper — "Таб. Брелор 90 1 таб 2 махал 8:30-20:30 3 ой",
 * "Тивортин 100,0 венага 5 кун" — and sees each one split into medicine, dose,
 * route, times and days before one button adds them all. Lines that are not
 * medicines (tests to do, diet) go to the sheet's recommendations. Word
 * buttons add times, routes, days and notes to the line being written.
 *
 * Nothing is written twice from the start: a few letters bring the medicines this doctor wrote before,
 * whole (dose, hours, days, note); one click puts the line into the field, where it is corrected before
 * it goes on the sheet. Each line also says whether the sheet or the clinic's base has it already.
 */
type Props = {
  slug: string;
  encounterId: string;
  allergies: string[];
  tabletWord: string;
  /** Every medicine this doctor ever prescribed, the way they last wrote it (most used first). */
  mine?: RxLine[];
  /** Those they prescribe most: offered while the field is empty. */
  favorites?: RxLine[];
  /** Medicines on this visit's sheet. */
  active?: { drug: string }[];
  /** May put a new medicine into the clinic's base. */
  canSave?: boolean;
  /** Takes a medicine off the most prescribed for good. */
  hideAction?: (s: FormState, fd: FormData) => Promise<FormState>;
};

export function RxQuickWrite({ action, ...props }: Props & { action: (s: FormState, fd: FormData) => Promise<FormState> }) {
  return (
    <Form action={action} className="space-y-3 rounded-[10px] border border-border-strong p-3">
      <QuickWrite {...props} />
    </Form>
  );
}

/** A line as the doctor wrote it ("Таб. Брелор 90 1 таб 2 махал") as a prescription line. */
export function useQuickToLine(tabletWord: string): (q: QuickRx) => RxLine {
  const t = useTranslations("clinic.rx");
  return (q) => {
    // No amount written: a medicine by mouth is one tablet; a drip or an injection is one system.
    const byMouth = q.route === null || q.route === "oral" || q.route === "sublingual";
    const dose = q.dose ? (q.tablet && /^\d+(?:\/\d+)?$/.test(q.dose) ? `${q.dose} ${tabletWord}` : q.dose) : q.tablet || byMouth ? `1 ${tabletWord}` : t("quick.dripDose");
    return {
      drug: q.drug,
      inn: q.inn,
      dose,
      // A rhythm of days or weeks stays as written, its hours with it: hours of their own would mean every day.
      frequency: q.every ? [q.every, q.times || (q.perDay ? t("perDay", { count: q.perDay }) : "")].filter(Boolean).join(", ") : t("perDay", { count: q.perDay ?? 1 }),
      route: q.route ? t(`routeWord.${q.route}`) : "",
      durationDays: q.durationDays ? String(q.durationDays) : "",
      times: q.every ? "" : q.times,
      instructions: [q.note, q.longTerm ? t("daysLongTermNote") : ""].filter(Boolean).join(", "),
      medicineId: "",
    };
  };
}

const NONE: never[] = [];

function QuickWrite({ slug, encounterId, allergies, tabletWord, mine = NONE, favorites = NONE, active = NONE, canSave, hideAction }: Props) {
  const t = useTranslations("clinic.rx");
  const id = useId();
  const [text, setText] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);

  const words: RxWords = {
    slot: Object.fromEntries(SLOTS.map((s) => [s, t(`slot.${s}`)])) as RxWords["slot"],
    perDay: (count) => t("perDay", { count }),
    days: (count) => t("days", { count }),
    months: (count) => t("months", { count }),
    total: (amount, unit) => t("totalShort", { amount, unit: unit || tabletWord }),
  };

  const toLine = useQuickToLine(tabletWord);

  const parsed = useMemo(() => parseQuickLines(text), [text]);
  // Lines brought back from the doctor's own earlier ones: what they did not touch stays as it was.
  const [picked, setPicked] = useState<PickedLine[]>([]);
  /** New medicines the doctor also wants in the clinic's base. */
  const [keep, setKeep] = useState<string[]>([]);
  const meds: RxLine[] = [];
  const advice: string[] = [];
  for (const p of parsed) {
    const now = p.kind === "rx" ? toLine(p.rx) : null;
    const from = pickedFor(p.source, now, picked);
    if (from) meds.push(mergePicked(p.source, now, from, (count) => t("perDay", { count })));
    else if (now) meds.push(now);
    else if (p.kind === "advice") advice.push(p.text);
  }

  // Added: start over for the next patient's lines.
  const result = useFormResult();
  const [seen, setSeen] = useState(result.nonce);
  if (result.nonce !== seen) {
    setSeen(result.nonce);
    if (result.ok) {
      setText("");
      setPicked([]);
      setKeep([]);
    }
  }

  // The clinic's base under the line being written: a name typed in part offers every strength of it.
  const { items: base, load } = useMedicineBase(slug);
  const [caret, setCaret] = useState(0);
  const [chosen, setChosen] = useState("");
  const [gone, setGone] = useState<string[]>([]);
  const from = text.lastIndexOf("\n", Math.max(0, caret - 1)) + 1;
  const to = text.indexOf("\n", from) < 0 ? text.length : text.indexOf("\n", from);
  const current = text.slice(from, to);
  const name = current.trim() === chosen ? null : quickNameTyped(current);
  const ownAll = useMemo(() => mine.map((l, i) => ({ name: l.drug, strength: null, inn: l.inn || null, drugGroup: null, manufacturer: null, usageCount: Math.max(0, 50 - i), line: l })), [mine]);
  const own = name ? findMedicines(ownAll, name, 8, !name.includes(" ")).map((x) => x.line) : [];
  const ownKeys = new Set(own.map(drugKey));
  const offered = name && base ? findMedicines(base, name, 30, !name.includes(" ") && !own.length).filter((m) => !ownKeys.has(drugKey({ drug: medicineLabel(m) }))) : [];
  const onSheet = useMemo(() => new Set(active.map(drugKey)), [active]);
  const inBase = useMemo(() => (base ? new Set(base.map((m) => drugKey({ drug: medicineLabel(m) }))) : null), [base]);
  const top = text.trim() ? [] : favorites.filter((l) => !gone.includes(l.drug) && !onSheet.has(drugKey(l))).slice(0, 10);

  const place = (next: string, at: number) => {
    setText(next);
    setCaret(at);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });
  };
  const take = (m: MedicineOption) => {
    const line = medicineQuickLine(m);
    setChosen(line);
    place(`${text.slice(0, from)}${line} ${text.slice(to)}`, from + line.length + 1);
  };
  /** One of the doctor's own earlier medicines, whole, into the line being written. */
  const takeOwn = (l: RxLine) => {
    const line = rxOwnLine(l);
    const q = parseQuickLines(line)[0];
    setPicked((old) => [...old.filter((p) => p.text !== line), { text: line, read: q?.kind === "rx" ? toLine(q.rx) : null, line: l }]);
    setChosen(line);
    place(`${text.slice(0, from)}${line}${text.slice(to)}`, from + line.length);
  };
  const hideFav = (drug: string) => {
    setGone((g) => [...g, drug]);
    if (!hideAction) return;
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("kind", "medicine");
    fd.set("key", drug);
    void hideAction({ nonce: 0 }, fd);
  };
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (e: Event) => {
      const line = String((e as CustomEvent<string>).detail ?? "");
      if (!line) return;
      const before = text.trimEnd();
      const next = `${before}${before ? "\n" : ""}${line} `;
      setChosen(line);
      place(next, next.length);
    };
    window.addEventListener(RX_WRITE_EVENT, on);
    return () => window.removeEventListener(RX_WRITE_EVENT, on);
  }, [text]);

  /** Word buttons add to the end of the line the cursor is on. */
  const add = (piece: string) => {
    const el = area.current;
    const pos = el ? el.selectionStart : text.length;
    const lineEnd = text.indexOf("\n", pos);
    const end = lineEnd < 0 ? text.length : lineEnd;
    const before = text.slice(0, end).replace(/\s+$/, "");
    const next = `${before}${before && !before.endsWith("\n") ? " " : ""}${piece}${text.slice(end)}`;
    setText(next);
    requestAnimationFrame(() => {
      if (!el) return;
      const at = before.length + (before && !before.endsWith("\n") ? 1 : 0) + piece.length;
      el.focus();
      el.setSelectionRange(at, at);
    });
  };

  const sendAdvice = () => {
    if (!advice.length) return;
    window.dispatchEvent(new CustomEvent(SHEET_PLAN_EVENT, { detail: { lines: advice, meds: meds.length } }));
  };

  useEffect(() => {
    const el = area.current;
    // In a hidden rail tab there is nothing to measure: the box keeps its rows until it is seen.
    if (!el || !el.offsetParent) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 480)}px`;
  }, [text]);

  const chip =
    "inline-flex min-h-9 items-center rounded-[8px] border border-border-strong bg-surface px-3 text-[0.8125rem] font-medium text-text hover:border-accent hover:text-accent";
  const group = (label: string, items: string[]) => (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="w-full text-[0.8125rem] font-medium text-text-3">{label}</span>
      {items.map((x) => (
        <button key={x} type="button" onClick={() => add(x)} className={chip}>
          {x}
        </button>
      ))}
    </div>
  );

  return (
    <>
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />
      <input type="hidden" name="lines" value={JSON.stringify(meds.map((m) => (keep.includes(drugKey(m)) ? { ...m, saveToCatalog: true } : m)))} />
      <label htmlFor={`${id}-text`} className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <PenLine aria-hidden className="size-4 text-accent" /> {t("quick.title")}
      </label>
      <p id={`${id}-hint`} className="text-[0.8125rem] text-text-2">
        {t("quick.hint")}
      </p>
      <textarea
        ref={area}
        id={`${id}-text`}
        aria-describedby={`${id}-hint`}
        value={text}
        onFocus={() => void load()}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onChange={(e) => {
          setText(e.currentTarget.value);
          setCaret(e.currentTarget.selectionStart);
        }}
        onKeyDown={(e) => {
          const first = e.key === "ArrowDown" ? list.current?.querySelector("button") : null;
          if (first) {
            e.preventDefault();
            first.focus();
          }
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && meds.length) {
            e.preventDefault();
            sendAdvice();
            e.currentTarget.form?.requestSubmit();
          }
        }}
        rows={2}
        spellCheck={false}
        placeholder={t("quick.placeholder")}
        className="block min-h-[5.75rem] w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 py-2.5 text-[0.9375rem] leading-relaxed text-text placeholder:text-text-3 focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
      />
      {top.length ? (
        <div className="space-y-1.5">
          <p className="flex items-center gap-2 text-[0.84375rem] font-semibold text-text-2">
            <Star aria-hidden className="size-4" /> {t("favorites")}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {top.map((l) => (
              <span key={l.drug} className="group/fav relative inline-flex max-w-full">
                <button type="button" onClick={() => takeOwn(l)} title={rxOwnLine(l)} className={cx("inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.84375rem] font-medium text-text hover:border-accent hover:text-accent", hideAction && "pr-8")}>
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
        </div>
      ) : null}
      {own.length || offered.length ? (
        <div ref={list} className="space-y-2 rounded-[8px] border border-accent/50 bg-accent-soft/40 p-2">
          {own.length ? (
            <div>
              <p className="px-1 text-[0.8125rem] font-semibold text-text-2">{t("quick.own")}</p>
              <ul className="mt-1 space-y-0.5">
                {own.map((l) => (
                  <li key={l.drug}>
                    <button type="button" onClick={() => takeOwn(l)} className="block min-h-9 w-full rounded-[8px] px-2 py-1 text-left hover:bg-surface">
                      <span className="break-words text-[0.875rem] font-semibold">{rxDrugLabel(l)}</span>
                      {onSheet.has(drugKey(l)) ? <span className="ml-1.5 text-[0.8125rem] font-semibold text-warning">{t("alreadyOn")}</span> : null}
                      <span className="block break-words text-[0.8125rem] text-text-2">{rxHowText({ ...l, durationDays: Number(l.durationDays) || null }, words)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {offered.length ? (
          <div>
          <p className="px-1 text-[0.8125rem] font-semibold text-text-2">{t("fromBase")}</p>
          <ul tabIndex={0} aria-label={t("fromBase")} className="mt-1 max-h-56 space-y-0.5 overflow-y-auto">
            {offered.map((m) => (
              <li key={m.id}>
                <button type="button" onClick={() => take(m)} className="block min-h-9 w-full rounded-[8px] px-2 py-1 text-left hover:bg-surface">
                  <span className="break-words text-[0.875rem] font-semibold">{medicineLabel(m)}</span>
                  {m.inn ? <span className="text-[0.8125rem] text-text-2"> ({m.inn})</span> : null}
                </button>
              </li>
            ))}
          </ul>
          </div>
          ) : null}
        </div>
      ) : null}
      {meds.length || advice.length ? (
        <div className="space-y-2" aria-live="polite">
          {meds.length ? (
            <ol className="divide-y divide-border rounded-[8px] border border-border bg-surface">
              {meds.map((l, i) => (
                <li key={i} className="px-3 py-2">
                  <p className="text-[0.90625rem] font-semibold">
                    <span className="mr-1.5 tabular-nums text-text-2">{i + 1}.</span>
                    {rxDrugLabel(l)}
                  </p>
                  <p className="text-[0.8125rem] text-text-2">{rxHowText({ ...l, durationDays: Number(l.durationDays) || null }, words)}</p>
                  {onSheet.has(drugKey(l)) || meds.findIndex((m) => drugKey(m) === drugKey(l)) < i ? (
                    <p className="mt-0.5 flex items-start gap-1.5 text-[0.8125rem] font-semibold text-danger">
                      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {onSheet.has(drugKey(l)) ? t("quick.twiceSheet") : t("quick.twiceHere")}
                    </p>
                  ) : null}
                  {/* While the name is still being typed nothing is said about the base yet. */}
                  {inBase && !(name && l.drug === quickNameTyped(current)) ? (
                    inBase.has(drugKey(l)) ? (
                      <p className="mt-0.5 text-[0.8125rem] text-success">{t("quick.inBase")}</p>
                    ) : canSave ? (
                      <label className="mt-0.5 flex min-h-8 cursor-pointer items-center gap-2 text-[0.8125rem] text-text-2">
                        <input type="checkbox" checked={keep.includes(drugKey(l))} onChange={(e) => setKeep((k) => (e.target.checked ? [...k, drugKey(l)] : k.filter((x) => x !== drugKey(l))))} className="size-4 accent-[var(--accent)]" />
                        {t("quick.notInBase")}
                      </label>
                    ) : null
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {advice.length ? (
            <div className="rounded-[8px] border border-border bg-surface px-3 py-2">
              <p className="flex items-center gap-1.5 text-[0.8125rem] font-semibold text-text-2">
                <ClipboardList aria-hidden className="size-4" /> {t("quick.adviceTitle")}
              </p>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[0.84375rem]">
                {advice.map((a, i) => (
                  <li key={i}>{a}</li>
                ))}
              </ul>
              <p className="mt-1 text-[0.8125rem] text-text-2">{t("quick.adviceHint")}</p>
              {!meds.length ? (
                <button type="button" onClick={() => { sendAdvice(); setText(""); }} className={buttonClass("secondary", "sm", "mt-2")}>
                  <Plus aria-hidden className="size-4" /> {t("quick.toPlan")}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {allergies.length && meds.length ? (
        <div className="space-y-2 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3 text-[0.875rem]">
          <p className="font-medium text-danger">{t("allergyCheck", { list: allergies.join(", ") })}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="allergyOverride" className="mt-0.5 size-4 accent-[var(--accent)]" />
            <span>{t("allergyConfirm")}</span>
          </label>
        </div>
      ) : null}

      {meds.length ? (
        <div className="flex flex-wrap items-center gap-3">
          <button type="submit" onClick={sendAdvice} className={buttonClass("primary", "lg")}>
            <Plus aria-hidden className="size-4" /> {t("quick.add", { count: meds.length })}
          </button>
          <span className="text-[0.78125rem] text-text-3">{t("quick.ctrlEnter")}</span>
        </div>
      ) : null}
      {/* The word buttons come once there is a line to add them to: an empty box stays a plain box.
          Under the result: the line and its button stay in sight right below the writing. */}
      {text.trim() ? (
        <div className="space-y-1.5">
          {group(t("quick.chipsTime"), TIME_CHIPS)}
          {group(t("quick.chipsRoute"), t.raw("quick.routeChips") as string[])}
          {group(t("quick.chipsDays"), [...DAY_CHIPS.map((n) => t("days", { count: n })), ...MONTH_CHIPS.map((n) => t("months", { count: n })), t("quick.longTerm")])}
          {group(t("quick.chipsNote"), t.raw("quick.noteChips") as string[])}
        </div>
      ) : null}
    </>
  );
}
