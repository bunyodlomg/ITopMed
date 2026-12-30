"use client";

import { CheckCircle2, FileArchive, FolderUp, Loader2, Square } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { Alert, Button, buttonClass } from "@/components/ui/primitives";
import { docxLines } from "@/lib/docx-paper";
import { sha256Hex, zipEntries, type ZipEntry } from "@/lib/zip-reader";

type Named = { name: string; birthYear: number | null };
type Outcome = { status: string; patientId?: string; created?: boolean; paper?: Named; file?: Named };
type Paper = { path: string; sha256: string; lines: string[]; lastModified?: number; use?: "paper" | "file" };
type Open = { paper: Paper; outcome: Outcome };
type Source = Pick<ZipEntry, "path" | "lastModified" | "bytes">;

const BATCH = 50;
/** A batch is sent again after a dropped connection: nothing is ever added twice. */
const WAITS = [1000, 3000, 8000, 20_000, 40_000];
const NOTHING = { read: 0, added: 0, created: 0, duplicate: 0, unreadable: 0 };

const isPaper = (path: string) => /\.docx$/i.test(path) && !/(^|\/)~\$/.test(path);

async function pack(value: unknown): Promise<Blob> {
  return new Response(new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"))).blob();
}

/**
 * Brings a doctor's whole archive of Word papers in: one .zip or one folder with thousands of files. The
 * files are read here, on this computer; only their text is sent, in small packed batches, so the import
 * survives a poor line and can be stopped and started again. Papers whose patient is not certain are
 * listed at the end for the doctor's decision.
 */
export function ArchiveImport({ slug, canCreate }: { slug: string; canCreate: boolean }) {
  const t = useTranslations("clinic.archiveImport");
  const [state, setState] = useState<"idle" | "running" | "stopped" | "done" | "offline" | "notZip" | "empty">("idle");
  const [total, setTotal] = useState(0);
  const [sum, setSum] = useState(NOTHING);
  const [open, setOpen] = useState<Open[]>([]);
  const [saving, setSaving] = useState<string | null>(null);
  const stop = useRef(false);
  const running = state === "running";

  useEffect(() => {
    if (!running) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [running]);

  const send = async (papers: Paper[]): Promise<Outcome[] | null> => {
    const body = await pack({ createMissing: canCreate, papers });
    for (let i = 0; ; i++) {
      try {
        const r = await fetch(`/c/${encodeURIComponent(slug)}/patients/import/batch`, { method: "POST", body, headers: { "Content-Type": "application/gzip" } });
        if (r.ok) return ((await r.json()) as { outcomes: Outcome[] }).outcomes;
        if (r.status < 500) return null;
      } catch {
        // No connection: tried again below.
      }
      if (i >= WAITS.length || stop.current) return null;
      await new Promise((done) => setTimeout(done, WAITS[i]));
    }
  };

  const run = async (sources: Source[] | null) => {
    if (!sources) return setState("notZip");
    const papers = sources.filter((s) => isPaper(s.path));
    if (!papers.length) return setState("empty");
    stop.current = false;
    setTotal(papers.length);
    setSum(NOTHING);
    setOpen([]);
    setState("running");
    for (let i = 0; i < papers.length; i += BATCH) {
      if (stop.current) return setState("stopped");
      const slice = papers.slice(i, i + BATCH);
      const batch: Paper[] = [];
      for (const s of slice) {
        try {
          const bytes = await s.bytes();
          const lines = docxLines(bytes);
          if (lines?.some((l) => l.trim())) batch.push({ path: s.path, sha256: await sha256Hex(bytes), lines, lastModified: s.lastModified > 0 ? Math.floor(s.lastModified) : undefined });
        } catch {
          // A damaged file: counted as unreadable below.
        }
      }
      const outcomes = batch.length ? await send(batch) : [];
      if (!outcomes) return setState(stop.current ? "stopped" : "offline");
      const count = (status: string) => outcomes.filter((o) => o.status === status).length;
      setSum((x) => ({
        read: x.read + slice.length,
        added: x.added + count("added"),
        created: x.created + outcomes.filter((o) => o.created).length,
        duplicate: x.duplicate + count("duplicate"),
        unreadable: x.unreadable + slice.length - batch.length + count("unreadable"),
      }));
      const undecided = outcomes.map((outcome, k) => ({ outcome, paper: batch[k]! })).filter(({ outcome }) => !["added", "duplicate", "unreadable"].includes(outcome.status));
      if (undecided.length) setOpen((x) => [...x, ...undecided]);
    }
    setState("done");
  };

  const decide = async (item: Open, use: "paper" | "file") => {
    setSaving(item.paper.sha256);
    const outcome = (await send([{ ...item.paper, use }]))?.[0];
    setSaving(null);
    if (!outcome) return setState("offline");
    if (outcome.status === "added" || outcome.status === "duplicate") {
      setOpen((x) => x.filter((o) => o.paper.sha256 !== item.paper.sha256));
      if (outcome.status === "added") setSum((x) => ({ ...x, added: x.added + 1, created: x.created + (outcome.created ? 1 : 0) }));
    } else setOpen((x) => x.map((o) => (o.paper.sha256 === item.paper.sha256 ? { ...o, outcome: { ...outcome, paper: o.outcome.paper, file: o.outcome.file } } : o)));
  };

  const pickZip = async (list: FileList | null) => {
    const f = list?.[0];
    if (f) await run(await zipEntries(f).catch(() => null));
  };
  const pickFolder = async (list: FileList | null) => {
    if (list?.length) await run([...list].map((f) => ({ path: f.webkitRelativePath || f.name, lastModified: f.lastModified, bytes: async () => new Uint8Array(await f.arrayBuffer()) })));
  };
  const percent = total ? Math.floor((sum.read / total) * 100) : 0;
  const locked = running ? "pointer-events-none opacity-60" : "cursor-pointer";
  const who = (n: Named) => `${n.name}${n.birthYear ? `, ${n.birthYear}` : ""}`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <input id="archive-zip" type="file" accept=".zip,application/zip" className="peer/zip sr-only" disabled={running} onChange={(e) => { void pickZip(e.target.files); e.target.value = ""; }} />
        <label htmlFor="archive-zip" className={buttonClass("primary", "md", `${locked} peer-focus-visible/zip:outline-2 peer-focus-visible/zip:outline-offset-2 peer-focus-visible/zip:outline-accent`)}>
          <FileArchive aria-hidden className="size-4" /> {t("chooseZip")}
        </label>
        <input id="archive-folder" type="file" multiple className="peer/folder sr-only" disabled={running} onChange={(e) => { void pickFolder(e.target.files); e.target.value = ""; }} {...({ webkitdirectory: "" } as Record<string, string>)} />
        <label htmlFor="archive-folder" className={buttonClass("secondary", "md", `${locked} peer-focus-visible/folder:outline-2 peer-focus-visible/folder:outline-offset-2 peer-focus-visible/folder:outline-accent`)}>
          <FolderUp aria-hidden className="size-4" /> {t("chooseFolder")}
        </label>
        {running ? (
          <Button variant="ghost" onClick={() => { stop.current = true; }}>
            <Square aria-hidden className="size-4" /> {t("stop")}
          </Button>
        ) : null}
      </div>
      {canCreate ? null : <Alert tone="warning">{t("noCreate")}</Alert>}
      {state === "notZip" || state === "empty" ? <Alert tone="danger">{t(state)}</Alert> : null}
      {state === "offline" ? <Alert tone="danger">{t("offline")}</Alert> : null}
      {state === "stopped" ? <Alert tone="warning">{t("stopped")}</Alert> : null}
      {total ? (
        <div className="space-y-3 rounded-[8px] border border-border p-4">
          <p role="status" className="flex flex-wrap items-center gap-2 text-[0.9375rem] font-semibold">
            {running ? <Loader2 aria-hidden className="size-4 animate-spin text-accent" /> : state === "done" ? <CheckCircle2 aria-hidden className="size-4 text-success" /> : null}
            {state === "done" ? t("done") : t("progress", { done: sum.read, total })}
          </p>
          <progress aria-label={t("progress", { done: sum.read, total })} value={sum.read} max={total} className="h-2 w-full accent-[var(--accent)]">{percent}%</progress>
          <dl className="flex flex-wrap gap-x-8 gap-y-3">
            {([["added", sum.added], ["created", sum.created], ["duplicate", sum.duplicate], ["toDecide", open.length], ["unreadable", sum.unreadable]] as const).map(([k, n]) => (
              <div key={k}>
                <dt className="text-[0.8125rem] text-text-2">{t(`count.${k}`)}</dt>
                <dd className="text-[1.125rem] font-bold tabular-nums">{n}</dd>
              </div>
            ))}
          </dl>
          {running ? <p className="text-[0.8125rem] text-text-2">{t("keepOpen")}</p> : null}
        </div>
      ) : null}
      {open.length ? (
        <section aria-labelledby="archive-decide" className="space-y-2">
          <h3 id="archive-decide" className="text-[0.9375rem] font-semibold">{t("decideTitle", { count: open.length })}</h3>
          <p className="text-[0.875rem] text-text-2">{t("decideHint")}</p>
          <ul className="divide-y divide-border rounded-[8px] border border-border">
            {open.map((o) => (
              <li key={o.paper.sha256} className="space-y-2 px-3 py-3 text-[0.875rem]">
                <p className="break-words font-medium">{o.paper.path.split("/").slice(-2).join(" / ")}</p>
                <p className="text-text-2">{t(`why.${o.outcome.status}` as "why.mismatch")}</p>
                {o.outcome.status === "mismatch" && o.outcome.paper && o.outcome.file ? (
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" disabled={saving !== null} onClick={() => void decide(o, "paper")}>{t("asPaper", { who: who(o.outcome.paper) })}</Button>
                    <Button variant="secondary" size="sm" disabled={saving !== null} onClick={() => void decide(o, "file")}>{t("asFile", { who: who(o.outcome.file) })}</Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {state === "done" ? <Link href={`/c/${slug}/patients`} className={buttonClass("primary")}>{t("toPatients")}</Link> : null}
    </div>
  );
}
