"use client";

import { Check, PencilLine, Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { buttonClass } from "./ui/primitives";

/**
 * Print button. `editable`: a medical paper the doctor may adjust before printing
 * (a word, a line, a whole paragraph) right on the page; the change is for this
 * printout only and is not saved in the record. Never for money papers (receipts).
 */
export function PrintButton({ label, editable }: { label: string; editable?: boolean }) {
  const t = useTranslations("papers");
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const paper = document.querySelector<HTMLElement>("article.paper");
    if (!paper || !editable) return;
    paper.contentEditable = editing ? "true" : "false";
    paper.spellcheck = false;
    paper.classList.toggle("paper-editing", editing);
    if (editing) paper.focus();
  }, [editing, editable]);
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {editable ? (
        <>
          {editing ? <span className="order-last w-full text-right text-[0.8125rem] text-text-2">{t("editHint")}</span> : null}
          <button type="button" onClick={() => setEditing((e) => !e)} aria-pressed={editing} className={buttonClass(editing ? "primary" : "secondary")}>
            {editing ? <Check aria-hidden className="size-4" /> : <PencilLine aria-hidden className="size-4" />}
            {editing ? t("editDone") : t("edit")}
          </button>
        </>
      ) : null}
      <button type="button" onClick={() => window.print()} className={buttonClass(editing ? "secondary" : "primary")}>
        <Printer aria-hidden className="size-4" />
        {label}
      </button>
    </span>
  );
}

/** Opens the print dialog once the page is shown, when the link asked for it (?print=1). */
export function AutoPrint() {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("print") !== "1") return;
    const id = window.setTimeout(() => window.print(), 350);
    return () => window.clearTimeout(id);
  }, []);
  return null;
}
