"use client";

import { FileText, ImageIcon, Paperclip, Send, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { buttonClass, cx } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";

export interface PatientFileItem {
  id: string;
  kind: "LAB" | "IMAGE" | "OTHER";
  title: string;
  pdf: boolean;
  telegram: boolean;
  when: string;
  canRemove: boolean;
}

/**
 * The patient's photos and PDFs (lab results, pictures): pick or photograph,
 * it goes into the card; a click opens it in its own tab beside the sheet.
 */
export function PatientFiles({
  slug,
  patientId,
  items,
  canAdd,
  removeAction,
  first = 4,
}: {
  slug: string;
  patientId: string;
  items: PatientFileItem[];
  canAdd: boolean;
  removeAction: (s: FormState, fd: FormData) => Promise<FormState>;
  /** How many show before "all". */
  first?: number;
}) {
  const t = useTranslations("patientFiles");
  const te = useTranslations();
  const router = useRouter();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<PatientFileItem["kind"]>("LAB");
  const [title, setTitle] = useState("");
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: boolean }>({});
  const [all, setAll] = useState(false);
  const [gone, setGone] = useState<string[]>([]);
  const list = items.filter((x) => !gone.includes(x.id));
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setState({ busy: true });
    const fd = new FormData();
    fd.set("kind", kind);
    fd.set("title", title);
    for (const f of [...files].slice(0, 10)) fd.append("file", f);
    try {
      const r = await fetch(`/c/${encodeURIComponent(slug)}/patients/${patientId}/files`, { method: "POST", body: fd });
      const j = (await r.json()) as { ok: boolean; error?: string };
      setState(j.ok ? { done: true } : { error: j.error ?? "patientFiles.failed" });
      if (j.ok) {
        setTitle("");
        router.refresh();
      }
    } catch {
      setState({ error: "patientFiles.failed" });
    }
    if (input.current) input.current.value = "";
  };
  const remove = async (x: PatientFileItem) => {
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("fileId", x.id);
    const r = await removeAction({ nonce: 0 }, fd).catch(() => null);
    if (r?.ok) setGone((g) => [...g, x.id]);
    else setState({ error: r?.message ?? "patientFiles.failed" });
  };
  return (
    <section aria-labelledby={`${id}-h`} className="space-y-2.5">
      <h3 id={`${id}-h`} className="flex items-baseline gap-2 text-[0.9375rem] font-semibold">
        {t("title")}
        {list.length ? <span className="text-[0.8125rem] font-normal tabular-nums text-text-3">{list.length}</span> : null}
      </h3>
      {list.length ? (
        <ul className="divide-y divide-border overflow-hidden rounded-[10px] border border-border">
          {(all ? list : list.slice(0, first)).map((x) => (
            <li key={x.id} className="flex items-center gap-1 pr-1">
              <a href={`/c/${slug}/patient-files/${x.id}`} target="_blank" rel="noreferrer" className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 px-3 py-2 hover:bg-surface-2">
                {x.pdf ? <FileText aria-hidden className="size-5 shrink-0 text-accent" /> : <ImageIcon aria-hidden className="size-5 shrink-0 text-accent" />}
                <span className="min-w-0">
                  <span className="block break-words text-[0.875rem] font-medium">{x.title || t(`kind.${x.kind}`)}</span>
                  <span className="flex flex-wrap items-center gap-x-1.5 text-[0.78125rem] text-text-3">
                    {x.when}
                    {x.telegram ? (
                      <span className="inline-flex items-center gap-1 font-medium text-accent">
                        <Send aria-hidden className="size-3" /> {t("fromTelegram")}
                      </span>
                    ) : null}
                  </span>
                </span>
              </a>
              {x.canRemove ? (
                <button type="button" onClick={() => void remove(x)} aria-label={t("remove", { name: x.title || t(`kind.${x.kind}`) })} title={t("removeHint")} className="grid size-9 shrink-0 place-items-center rounded-[8px] text-text-3 hover:bg-danger-soft hover:text-danger">
                  <X aria-hidden className="size-4" />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[0.8125rem] text-text-2">{t("empty")}</p>
      )}
      {!all && list.length > first ? (
        <button type="button" onClick={() => setAll(true)} className="min-h-9 w-full rounded-[8px] text-[0.8125rem] font-medium text-accent hover:bg-accent-soft">
          {t("showAll", { count: list.length })}
        </button>
      ) : null}
      {canAdd ? (
        <div className="space-y-2 rounded-[10px] border border-dashed border-border-strong p-3">
          <div role="group" aria-label={t("kindLabel")} className="flex flex-wrap gap-1.5">
            {(["LAB", "IMAGE", "OTHER"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={cx("min-h-9 rounded-[8px] border px-3 text-[0.8125rem] font-medium", kind === k ? "border-accent bg-accent-soft text-accent" : "border-border-strong text-text-2 hover:border-accent")}>
                {t(`kind.${k}`)}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="sr-only">{t("name")}</span>
            <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={t("name")} className="h-10 w-full rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.875rem] focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]" />
          </label>
          <input ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => void upload(e.target.files)} className="hidden" aria-label={t("add")} />
          <button type="button" disabled={state.busy} onClick={() => input.current?.click()} className={buttonClass("secondary", "md", "w-full")}>
            <Paperclip aria-hidden className="size-4" /> {state.busy ? t("sending") : t("add")}
          </button>
          <p role="status" className={cx("text-[0.78125rem]", state.error ? "font-medium text-danger" : "text-text-3")}>
            {state.error ? te(state.error as never) : state.done ? t("added") : t("limits")}
          </p>
        </div>
      ) : null}
    </section>
  );
}
