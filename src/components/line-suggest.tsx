"use client";

import { useTranslations } from "next-intl";
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { cx } from "@/components/ui/primitives";
import { lineAt, sentenceTail, suggestLines, type LearnedLine } from "@/lib/line-suggest";

/** Types into a text box the way the keyboard does (so Ctrl+Z undoes it); falls back to setting the text. */
export function typeInto(el: HTMLTextAreaElement, start: number, end: number, text: string, fallback: (v: string) => void) {
  el.focus();
  el.setSelectionRange(start, end);
  const done = text ? exec("insertText", text) : exec("delete");
  if (!done) fallback(el.value.slice(0, start) + text + el.value.slice(end));
}

export function exec(cmd: "insertText" | "delete" | "undo" | "redo", text?: string): boolean {
  try {
    // Still the only way to edit a text box and keep the browser's undo history.
    return (document as unknown as { execCommand: (c: string, ui: boolean, v?: string) => boolean }).execCommand(cmd, false, text);
  } catch {
    return false;
  }
}

/** Where the line with the cursor ends, from the top of the text box (measured on a hidden copy of it). */
function lineBottom(el: HTMLTextAreaElement, end: number): number {
  const s = getComputedStyle(el);
  const copy = document.createElement("div");
  for (const p of ["fontFamily", "fontSize", "fontWeight", "letterSpacing", "lineHeight", "paddingTop", "paddingLeft", "paddingRight", "borderTopWidth"] as const) copy.style[p] = s[p];
  Object.assign(copy.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", boxSizing: "border-box", width: `${el.offsetWidth}px`, height: "auto" });
  copy.textContent = el.value.slice(0, end) || " ";
  el.parentElement!.appendChild(copy);
  const h = copy.offsetHeight;
  copy.remove();
  return Math.min(h, el.offsetHeight);
}

/**
 * The doctor's earlier wording under the line being written: two letters, then
 * a click - or the down arrow and Enter - puts the whole line in. Nothing is
 * chosen until the doctor moves into the list, so Enter keeps starting a new
 * line. Alt+↓ opens the most used lines on an empty line. Put `list` in the
 * same (relative) box as the text area and spread `aria` on it.
 */
export function useLineSuggest({ el, pool, label, min = 1, onText }: { el: RefObject<HTMLTextAreaElement | null>; pool: readonly LearnedLine[] | undefined; label: string; min?: number; onText: (v: string) => void }): {
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onTyped: () => void;
  onBlur: () => void;
  aria: Record<string, string | boolean | undefined>;
  list: ReactNode;
} {
  const t = useTranslations("visitSheet.suggest");
  const id = useId();
  const [at, setAt] = useState<{ typed: string; others: string[]; top: number; all: boolean } | null>(null);
  const [active, setActive] = useState(-1);
  // `from`: where the chosen line goes in the line being written (0 = the whole line; else after the sentence before it).
  const { items, from } = useMemo((): { items: string[]; from: number } => {
    if (!at || !pool?.length) return { items: [], from: 0 };
    if (at.all) {
      const have = new Set(at.others);
      return { items: pool.filter((p) => !have.has(p.text)).slice(0, 8).map((p) => p.text), from: 0 };
    }
    // The whole line first; when nothing starts like it, the sentence being written ("Бош оғриғи. Ю…").
    const whole = suggestLines(pool, at.typed, { min, skip: at.others });
    if (whole.length) return { items: whole, from: 0 };
    const tail = sentenceTail(at.typed);
    return tail ? { items: suggestLines(pool, tail.text, { min, skip: at.others }), from: tail.at } : { items: [], from: 0 };
  }, [at, pool, min]);
  const open = items.length > 0;

  const look = (all = false) => {
    const box = el.current;
    if (!box || !pool?.length || box.selectionStart !== box.selectionEnd) return setAt(null);
    const line = lineAt(box.value, box.selectionStart);
    // Only while writing at the end of a line: correcting a word in the middle is left alone.
    if (box.selectionStart < line.end || (!all && !line.text.trim())) return setAt(null);
    const others = box.value.split("\n").map((l) => l.replace(/^\s*(?:\d{1,2}\s*[.)]|[•\-–])\s*/, "").trim()).filter((l) => l && l !== line.text.trim());
    setActive(-1);
    setAt({ typed: line.text, others, top: lineBottom(box, line.end), all });
  };
  const take = (text: string) => {
    const box = el.current;
    if (!box) return;
    const line = lineAt(box.value, box.selectionStart);
    typeInto(box, line.start + line.marker.length + from, line.end, text, onText);
    setAt(null);
  };

  return {
    onTyped: () => look(),
    onBlur: () => setAt(null),
    onKeyDown: (e) => {
      if (e.key === "ArrowDown" && e.altKey && !open) {
        e.preventDefault();
        look(true);
        return true;
      }
      if (!open || e.nativeEvent.isComposing) return false;
      if (e.key === "ArrowDown" || (e.key === "ArrowUp" && active >= 0)) {
        e.preventDefault();
        setActive((a) => (e.key === "ArrowDown" ? (a + 1) % items.length : a - 1));
        return true;
      }
      if (e.key === "Enter" && active >= 0 && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        take(items[active]!);
        return true;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAt(null);
        return true;
      }
      if (["Enter", "ArrowLeft", "ArrowRight", "ArrowUp", "Home", "End"].includes(e.key)) setAt(null);
      return false;
    },
    aria: pool?.length ? { "aria-autocomplete": "list", "aria-controls": open ? `${id}-list` : undefined, "aria-activedescendant": open && active >= 0 ? `${id}-${active}` : undefined } : {},
    list:
      open && at ? (
        <div style={{ top: at.top + 2 }} className="absolute left-0 z-30 w-full min-w-[min(18rem,100%)] max-w-[36rem] overflow-hidden rounded-[12px] border border-border-strong bg-surface text-[0.9375rem] font-normal shadow-pop print:hidden">
          <ul id={`${id}-list`} role="listbox" aria-label={t("label", { field: label })} className="max-h-64 overflow-y-auto p-1">
            {items.map((x, i) => (
              <li
                key={x}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                // The text box keeps the cursor: the press must not take the focus away.
                onMouseDown={(e) => {
                  e.preventDefault();
                  take(x);
                }}
                className={cx("cursor-pointer break-words rounded-[8px] px-3 py-2 leading-snug hover:bg-accent-soft", i === active && "bg-accent-soft text-accent")}
              >
                {x}
              </li>
            ))}
          </ul>
          <p aria-hidden className="border-t border-border px-3 py-1 text-[0.75rem] text-text-3 max-sm:hidden">
            {t("keys")}
          </p>
        </div>
      ) : null,
  };
}
