"use client";

import { ClipboardPaste, FileText, Wand2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { parseLabReport, type ParsedValue } from "@/lib/lab-parse";
import { buttonClass } from "./ui/primitives";

/**
 * "Fill from the report": the lab pastes the text of an outside lab report (copied
 * from a PDF or Word file, or with the phone camera's "copy text") and the values
 * of the ordered analytes are written into the result form below. Nothing is
 * saved or sent: the person checks the highlighted values and presses Save.
 */
export function LabReportFill({ formId }: { formId: string }) {
  const t = useTranslations("clinic.labFill");
  const id = useId();
  const [text, setText] = useState("");
  const [found, setFound] = useState<ParsedValue[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);

  const inputs = () => Array.from(document.getElementById(formId)?.querySelectorAll<HTMLInputElement>("input[data-lab-name]") ?? []);

  function fill(source = text) {
    const fields = inputs();
    const result = parseLabReport(
      source,
      fields.map((f) => ({ key: f.name, name: f.dataset.labName ?? "", unit: f.dataset.labUnit ?? "" })),
    );
    for (const f of fields) f.removeAttribute("data-filled");
    for (const r of result) {
      const f = fields.find((x) => x.name === r.key);
      if (!f) continue;
      f.value = r.value;
      f.setAttribute("data-filled", "");
      f.title = r.line;
    }
    setFound(result);
    setMissing(fields.filter((f) => !result.some((r) => r.key === f.name)).map((f) => f.dataset.labName ?? ""));
    fields.find((f) => f.hasAttribute("data-filled"))?.focus();
  }

  async function paste() {
    try {
      const s = await navigator.clipboard.readText();
      setText(s);
      fill(s);
    } catch {
      document.getElementById(`${id}-text`)?.focus();
    }
  }

  async function readFile(file: File) {
    const s = await file.text();
    setText(s);
    fill(s);
  }

  return (
    <details className="rounded-[12px] border border-border bg-surface-2">
      <summary className="flex min-h-11 cursor-pointer items-center gap-2 px-4 py-2 text-[0.875rem] font-semibold">
        <Wand2 aria-hidden className="size-4 text-accent" />
        {t("title")}
      </summary>
      <div className="space-y-3 px-4 pb-4">
        <p className="text-[0.8125rem] text-text-2">{t("hint")}</p>
        <label htmlFor={`${id}-text`} className="sr-only">
          {t("textLabel")}
        </label>
        <textarea
          id={`${id}-text`}
          value={text}
          onChange={(e) => setText(e.currentTarget.value)}
          rows={6}
          placeholder={t("placeholder")}
          className="w-full rounded-[var(--radius-control)] border border-border-strong bg-surface p-3 font-mono text-[0.8125rem]"
        />
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => fill()} disabled={!text.trim()} className={buttonClass("primary", "sm")}>
            <Wand2 aria-hidden className="size-4" /> {t("fill")}
          </button>
          <button type="button" onClick={paste} className={buttonClass("secondary", "sm")}>
            <ClipboardPaste aria-hidden className="size-4" /> {t("paste")}
          </button>
          <label className={`${buttonClass("secondary", "sm")} cursor-pointer`}>
            <FileText aria-hidden className="size-4" /> {t("file")}
            <input type="file" accept=".txt,.csv,text/plain,text/csv" className="sr-only" onChange={(e) => e.currentTarget.files?.[0] && readFile(e.currentTarget.files[0])} />
          </label>
        </div>
        {found ? (
          <div role="status" className="space-y-1 text-[0.8125rem]">
            <p className={found.length ? "font-medium text-success" : "font-medium text-danger"}>{found.length ? t("found", { count: found.length }) : t("none")}</p>
            {found.length && missing.length ? <p className="text-text-2">{t("missing", { names: missing.join(", ") })}</p> : null}
            {found.length ? <p className="text-text-2">{t("check")}</p> : null}
          </div>
        ) : null}
      </div>
    </details>
  );
}
