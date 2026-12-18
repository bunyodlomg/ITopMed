"use client";

import { Plus, Search, X, Zap } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { SHEET_PLAN_EVENT } from "@/components/visit-sheet";
import type { FormState } from "@/lib/form-state";
import { matchesSearch, searchText } from "@/lib/search-text";

/**
 * Physiotherapy beside the medicines: the doctor's own list of procedures.
 * One click puts a line among the recommendations (it prints with them);
 * a new one is typed once, put on the sheet and kept for next time.
 */
export function PhysioPanel({ action, slug, initial }: { action: (s: FormState, fd: FormData) => Promise<FormState>; slug: string; initial: { id: string; text: string }[] }) {
  const t = useTranslations("physio");
  const [items, setItems] = useState(initial);
  const [q, setQ] = useState("");
  const [err, setErr] = useState(false);
  const [all, setAll] = useState(false);
  const text = q.trim().replace(/\s+/g, " ");
  const shown = text ? items.filter((x) => matchesSearch(x.text, text)) : items;
  const known = items.some((x) => searchText(x.text) === searchText(text));
  const put = (line: string) => window.dispatchEvent(new CustomEvent(SHEET_PLAN_EVENT, { detail: [line] }));
  const send = async (op: "add" | "remove", value: string) => {
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("op", op);
    fd.set(op === "add" ? "text" : "id", value);
    try {
      const r = await action({ nonce: 0 }, fd);
      setErr(!r.ok);
      return r.ok ? String((r.data as { id?: string } | undefined)?.id ?? "") : null;
    } catch {
      setErr(true);
      return null;
    }
  };
  const add = async () => {
    if (text.length < 2) return;
    put(text);
    setQ("");
    if (known) return;
    const id = await send("add", text);
    if (id) setItems((l) => [...l, { id, text }].sort((a, b) => a.text.localeCompare(b.text)));
  };
  const remove = async (id: string) => {
    const before = items;
    setItems((l) => l.filter((x) => x.id !== id));
    if ((await send("remove", id)) === null) setItems(before);
  };
  return (
    <section aria-labelledby="physio-title" className="space-y-2.5 rounded-[10px] border border-border-strong p-3">
      <h3 id="physio-title" className="flex items-center gap-2 text-[0.9375rem] font-semibold">
        <Zap aria-hidden className="size-4 text-accent" /> {t("title")}
        {items.length ? <span className="text-[0.8125rem] font-normal tabular-nums text-text-3">{items.length}</span> : null}
      </h3>
      <div className="space-y-1.5">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
          <input
            aria-label={t("field")}
            value={q}
            maxLength={300}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              void add();
            }}
            placeholder={t("placeholder")}
            className="h-10 w-full rounded-[8px] border border-border-strong bg-surface-2 pl-9 pr-3 text-[0.9375rem] focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
          />
        </div>
        {text.length >= 2 ? (
          <button type="button" onClick={() => void add()} className="inline-flex min-h-10 w-full items-center justify-center gap-1 rounded-[8px] bg-accent-solid px-3 text-[0.875rem] font-semibold text-on-accent">
            <Plus aria-hidden className="size-4" /> {known ? t("put") : t("add")}
          </button>
        ) : null}
      </div>
      {err ? <p role="alert" className="text-[0.8125rem] text-danger">{t("failed")}</p> : null}
      {shown.length ? (
        <ul className="space-y-1">
          {(all || text ? shown : shown.slice(0, 6)).map((x) => (
            <li key={x.id} className="flex items-center gap-1 rounded-[8px] border border-border hover:border-accent">
              <button type="button" onClick={() => put(x.text)} className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-left text-[0.875rem] hover:bg-accent-soft">
                <Plus aria-hidden className="size-3.5 shrink-0 text-accent" />
                <span className="min-w-0 break-words">{x.text}</span>
              </button>
              <button type="button" onClick={() => void remove(x.id)} aria-label={t("remove", { name: x.text })} title={t("removeHint")} className="grid size-9 shrink-0 place-items-center rounded-[8px] text-text-3 hover:bg-danger-soft hover:text-danger">
                <X aria-hidden className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[0.8125rem] text-text-2">{text ? t("notFound") : t("empty")}</p>
      )}
      {!text && !all && shown.length > 6 ? (
        <button type="button" onClick={() => setAll(true)} className="min-h-9 w-full rounded-[8px] text-[0.8125rem] font-medium text-accent hover:bg-accent-soft">
          {t("showAll", { count: shown.length })}
        </button>
      ) : null}
    </section>
  );
}
