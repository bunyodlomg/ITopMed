"use client";

import { CheckCircle2, CircleAlert, FileUp, FolderUp, Loader2 } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button, buttonClass } from "@/components/ui/primitives";

type Outcome = { status: string; patientId?: string; date?: string; created?: boolean; error?: string };
type Row = { name: string; outcome: Outcome | null };

/**
 * Chooses Word papers (.docx files or a whole folder) and sends them one by one, showing each file's
 * outcome: added to whose history (link), already there, or why not (no name found, two patients with
 * that name, not a Word file...). Other files in a folder are skipped.
 */
export function WordImport({ slug, patientId, canCreate }: { slug: string; patientId?: string; canCreate: boolean }) {
  const t = useTranslations("clinic.wordImport");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [createMissing, setCreateMissing] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);

  const run = async (list: FileList | null) => {
    const docs = [...(list ?? [])].filter((f) => /\.docx$/i.test(f.name) && !f.name.startsWith("~$"));
    if (!docs.length) return;
    setBusy(true);
    setRows(docs.map((f) => ({ name: f.webkitRelativePath || f.name, outcome: null })));
    for (let i = 0; i < docs.length; i++) {
      const f = docs[i]!;
      const fd = new FormData();
      fd.append("file", f);
      fd.append("lastModified", String(f.lastModified));
      if (patientId) fd.append("patientId", patientId);
      if (createMissing) fd.append("createMissing", "1");
      let outcome: Outcome;
      try {
        const r = await fetch(`/c/${encodeURIComponent(slug)}/patients/import/file`, { method: "POST", body: fd });
        outcome = r.headers.get("content-type")?.includes("json") ? ((await r.json()) as Outcome) : { status: "error" };
      } catch {
        outcome = { status: "error" };
      }
      setRows((old) => old.map((row, k) => (k === i ? { ...row, outcome } : row)));
    }
    setBusy(false);
    if (files.current) files.current.value = "";
    if (folder.current) folder.current.value = "";
  };

  const done = rows.filter((r) => r.outcome).length;
  const added = rows.filter((r) => r.outcome?.status === "added").length;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input ref={files} id="word-files" type="file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" multiple className="sr-only" onChange={(e) => run(e.target.files)} disabled={busy} />
        <label htmlFor="word-files" className={buttonClass("primary", "md", busy ? "pointer-events-none opacity-60" : "cursor-pointer")}>
          <FileUp aria-hidden className="size-4" />
          {t("chooseFiles")}
        </label>
        {patientId ? null : (
          <>
            <input ref={folder} id="word-folder" type="file" multiple className="sr-only" onChange={(e) => run(e.target.files)} disabled={busy} {...({ webkitdirectory: "" } as Record<string, string>)} />
            <label htmlFor="word-folder" className={buttonClass("secondary", "md", busy ? "pointer-events-none opacity-60" : "cursor-pointer")}>
              <FolderUp aria-hidden className="size-4" />
              {t("chooseFolder")}
            </label>
          </>
        )}
        {busy ? (
          <span role="status" className="inline-flex items-center gap-2 text-[0.875rem] text-text-2">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {t("progress", { done, total: rows.length })}
          </span>
        ) : rows.length ? (
          <span role="status" className="text-[0.875rem] font-medium">
            {t("summary", { added, total: rows.length })}
          </span>
        ) : null}
      </div>
      {!patientId && canCreate ? (
        <label className="flex items-start gap-2 text-[0.875rem]">
          <input type="checkbox" className="mt-1 size-4" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} disabled={busy} />
          <span>
            {t("createMissing")}
            <span className="block text-[0.8125rem] text-text-2">{t("createMissingHint")}</span>
          </span>
        </label>
      ) : null}
      {rows.length ? (
        <ul className="divide-y divide-border rounded-[8px] border border-border">
          {rows.map((r, i) => {
            const ok = r.outcome?.status === "added" || r.outcome?.status === "duplicate";
            return (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[0.875rem]">
                {!r.outcome ? <Loader2 aria-hidden className="size-4 shrink-0 animate-spin text-text-3" /> : ok ? <CheckCircle2 aria-hidden className="size-4 shrink-0 text-success" /> : <CircleAlert aria-hidden className="size-4 shrink-0 text-warning" />}
                <span className="min-w-0 flex-1 break-all">{r.name}</span>
                {r.outcome ? (
                  <span className={ok ? "text-text-2" : "font-medium text-warning"}>
                    {t(`status.${r.outcome.status}` as "status.added", { date: r.outcome.date ?? "" })}
                    {r.outcome.created ? ` · ${t("created")}` : ""}
                  </span>
                ) : null}
                {r.outcome?.patientId ? (
                  <Link href={`/c/${slug}/patients/${r.outcome.patientId}/record?tab=visits`} className="font-medium text-accent hover:underline">
                    {t("open")}
                  </Link>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {rows.length && !busy ? (
        <Button variant="ghost" onClick={() => setRows([])}>
          {t("clear")}
        </Button>
      ) : null}
    </div>
  );
}
