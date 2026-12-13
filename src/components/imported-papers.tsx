import { FileText, Trash2 } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { Form, SubmitButton } from "@/components/ui/form";
import type { FormState } from "@/lib/form-state";

type Paper = { id: string; paperDate: Date; title: string; sourceName: string; text: string };

/**
 * The patient's earlier papers imported from Word, newest first, grouped by year, then month, then
 * day. Each opens to its full text as written; the doctor may remove a wrongly matched one.
 */
export async function ImportedPapers({ papers, timeZone, slug, patientId, del }: { papers: Paper[]; timeZone: string; slug: string; patientId: string; del?: (s: FormState, fd: FormData) => Promise<FormState> }) {
  if (!papers.length) return null;
  const [t, format] = await Promise.all([getTranslations("clinic.wordImport"), getFormatter()]);
  const years = new Map<string, Map<string, Paper[]>>();
  for (const p of papers) {
    const y = format.dateTime(p.paperDate, { year: "numeric", timeZone });
    const m = format.dateTime(p.paperDate, { month: "long", year: "numeric", timeZone });
    const months = years.get(y) ?? new Map<string, Paper[]>();
    months.set(m, [...(months.get(m) ?? []), p]);
    years.set(y, months);
  }
  return (
    <div className="space-y-3">
      {[...years].map(([year, months], yi) => (
        <details key={year} open={yi === 0} className="rounded-[12px] border border-border">
          <summary className="cursor-pointer px-4 py-2.5 text-[0.9375rem] font-semibold">
            {year} <span className="font-normal text-text-3">· {t("count", { count: [...months.values()].reduce((n, l) => n + l.length, 0) })}</span>
          </summary>
          <div className="space-y-3 px-4 pb-3">
            {[...months].map(([month, list]) => (
              <section key={month} aria-label={month} className="space-y-1.5">
                <h4 className="text-[0.8125rem] font-semibold capitalize text-text-2">{month}</h4>
                {list.map((p) => (
                  <details key={p.id} className="rounded-[10px] bg-surface-2">
                    <summary className="flex cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-[0.875rem]">
                      <FileText aria-hidden className="size-4 shrink-0 text-accent" />
                      <span className="font-semibold tabular-nums">{format.dateTime(p.paperDate, { day: "numeric", month: "long", timeZone })}</span>
                      <span className="min-w-0 break-words">{p.title}</span>
                      <span className="min-w-0 break-all text-[0.75rem] text-text-3">{p.sourceName}</span>
                    </summary>
                    <div className="space-y-2 px-3 pb-3">
                      <pre className="whitespace-pre-wrap break-words rounded-[8px] bg-surface p-3 font-sans text-[0.875rem] leading-relaxed">{p.text}</pre>
                      {del ? (
                        <Form action={del} className="space-y-0">
                          <input type="hidden" name="$slug" value={slug} />
                          <input type="hidden" name="patientId" value={patientId} />
                          <input type="hidden" name="id" value={p.id} />
                          <SubmitButton variant="secondary" size="sm">
                            <Trash2 aria-hidden className="size-4" />
                            {t("delete")}
                          </SubmitButton>
                        </Form>
                      ) : null}
                    </div>
                  </details>
                ))}
              </section>
            ))}
          </div>
        </details>
      ))}
    </div>
  );
}
