import { Activity, BarChart3, Pill, Search, Stethoscope, Users, X } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Alert, Card, CardBody, CardHeader, EmptyState, PageHeader, Table, Td, Th, buttonClass, cx } from "@/components/ui/primitives";
import { DRUG_CLASSES } from "@/lib/drug-classes";
import { unitKey } from "@/lib/diagnostics";
import { daysBetween, isDay, plusDays } from "@/lib/finance-period";
import { requireClinic } from "@/server/auth/guards";
import { analysisParams, clinicalAnalysis, type AnalysisFilter } from "@/server/emr/analysis";
import { requestMeta } from "@/server/http";
import { todayIn } from "@/server/scheduling/time";

const MAX_DAYS = 731;

/**
 * "Tahlil": the doctor analyses the visits and studies that were entered and
 * finished - how many patients, new or returning, which diagnoses (ICD-10),
 * which medicine groups (what share of the patients takes a beta-blocker, an
 * anticoagulant…), and what the studies measured, every field against the
 * clinic's own normal range. Every number opens the list of its patients.
 */
export default async function AnalysisPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "emr.read");
  const [t, tdg, format] = await Promise.all([getTranslations("analysis"), getTranslations("diagnostics"), getFormatter()]);
  const sp = analysisParams.parse(await searchParams);
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const base = `/c/${ctx.tenant.slug}/analysis`;

  // Period: this month, the last 3 months, the last year, or chosen dates (at most two years).
  let from = `${today.slice(0, 8)}01`;
  let to = today;
  if (sp.p === "quarter") from = plusDays(today, -89);
  if (sp.p === "year") from = plusDays(today, -364);
  const custom = sp.p === "custom" && isDay(sp.from) && isDay(sp.to) && sp.from! <= sp.to! && sp.to! <= today;
  if (custom) {
    from = sp.from!;
    to = daysBetween(sp.from!, sp.to!) > MAX_DAYS ? plusDays(sp.from!, MAX_DAYS - 1) : sp.to!;
  }
  const v = sp.v !== undefined && sp.v.trim() !== "" ? Number(sp.v.replace(",", ".")) : undefined;
  const filter: AnalysisFilter = {
    from,
    to,
    scope: sp.scope,
    dx: sp.dx,
    drug: sp.drug,
    study: sp.sg && sp.sf && sp.op ? { group: sp.sg, field: sp.sf, op: sp.op, value: Number.isFinite(v) ? v : undefined } : undefined,
  };
  const a = await clinicalAnalysis(ctx, filter, await requestMeta());

  // Links keep the period and the scope; drill-downs replace each other.
  const keep: Record<string, string> = { p: custom ? "custom" : sp.p, ...(custom ? { from, to } : {}), ...(a.scope === "clinic" ? { scope: "clinic" } : {}) };
  const href = (extra: Record<string, string | undefined> = {}, opts: { drop?: boolean } = {}) => {
    const q = new URLSearchParams();
    for (const [k, val] of Object.entries({ ...keep, ...extra })) if (val !== undefined && val !== "") q.set(k, val);
    return `${base}${q.size ? `?${q.toString()}` : ""}${opts.drop ? "" : "#patients"}`;
  };
  const scopeHref = (s: "mine" | "clinic") => {
    const q = new URLSearchParams({ p: custom ? "custom" : sp.p, ...(custom ? { from, to } : {}), ...(s === "clinic" ? { scope: "clinic" } : {}) });
    return `${base}?${q.toString()}`;
  };
  const pct = (n: number) => (a.totals.patients ? Math.round((n / a.totals.patients) * 100) : 0);
  const n = (x: number) => format.number(x, { maximumFractionDigits: 2 });
  const date = (d: Date | string) => format.dateTime(typeof d === "string" ? new Date(`${d}T12:00:00Z`) : d, { dateStyle: "medium", timeZone: typeof d === "string" ? "UTC" : tz });
  const drugLabel = (key: string, custom: boolean) => (custom || !DRUG_CLASSES.some((c) => c.key === key) ? key : t(`drugClass.${key}` as never));
  const fieldLabel = (f: { key: string; label: string | null }) => f.label ?? tdg(`field.${f.key}` as never);
  const unit = (f: { unit: string | null; label: string | null }) => (f.unit ? (f.label ? f.unit : tdg(`unit.${unitKey(f.unit)}` as never)) : "");
  const drillTitle = sp.dx
    ? `${t("drillDx")}: ${a.diagnoses.find((d) => d.code === sp.dx) ? `${sp.dx.startsWith("t:") ? "" : `${sp.dx} — `}${a.diagnoses.find((d) => d.code === sp.dx)!.text}` : sp.dx.replace(/^t:/, "")}`
    : sp.drug
      ? `${t("drillDrug")}: ${drugLabel(sp.drug, !DRUG_CLASSES.some((c) => c.key === sp.drug))}`
      : filter.study
        ? (() => {
            const g = a.studies.find((x) => x.group === filter.study!.group);
            const f = g?.fields.find((x) => x.key === filter.study!.field);
            const cond = filter.study!.op === "out" ? t("opOut") : `${filter.study!.op === "lt" ? "<" : ">"} ${filter.study!.value ?? "?"}`;
            return `${g?.title ?? ""}: ${f ? fieldLabel(f) : filter.study!.field} ${cond}`;
          })()
        : null;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <PageHeader title={t("title")} description={t("subtitle")} />

      {/* Period and scope */}
      <div className="flex flex-wrap items-end gap-3">
        <nav aria-label={t("period")} className="flex flex-wrap gap-1.5">
          {(["month", "quarter", "year"] as const).map((p) => (
            <Link key={p} href={href({ p, from: undefined, to: undefined }, { drop: true })} aria-current={!custom && sp.p === p ? "page" : undefined} className={cx("inline-flex min-h-10 items-center rounded-[8px] px-4 text-[0.875rem] font-semibold", !custom && sp.p === p ? "bg-accent-solid text-on-accent" : "bg-surface text-text shadow-card hover:bg-chip")}>
              {t(`p.${p}`)}
            </Link>
          ))}
        </nav>
        <form action={base} className="flex flex-wrap items-end gap-2">
          <input type="hidden" name="p" value="custom" />
          {a.scope === "clinic" ? <input type="hidden" name="scope" value="clinic" /> : null}
          <label className="text-[0.8125rem] font-medium text-text-2">
            {t("from")}
            <input type="date" name="from" defaultValue={from} max={today} className="mt-1 block h-10 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem]" />
          </label>
          <label className="text-[0.8125rem] font-medium text-text-2">
            {t("to")}
            <input type="date" name="to" defaultValue={to} max={today} className="mt-1 block h-10 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem]" />
          </label>
          <button className={buttonClass(custom ? "primary" : "secondary", "md")}>{t("show")}</button>
        </form>
        {a.canClinic ? (
          <nav aria-label={t("scope")} className="ml-auto flex rounded-[8px] bg-surface p-1 shadow-card">
            {(["mine", "clinic"] as const).map((s) => (
              <Link key={s} href={scopeHref(s)} aria-current={a.scope === s ? "page" : undefined} className={cx("inline-flex min-h-9 items-center rounded-[8px] px-4 text-[0.84375rem] font-semibold", a.scope === s ? "bg-accent-solid text-on-accent" : "text-text-2 hover:text-text")}>
                {t(`scope_${s}`)}
              </Link>
            ))}
          </nav>
        ) : null}
      </div>
      <p className="-mt-3 text-[0.8125rem] text-text-3">{t("range", { from: date(from), to: date(to) })}</p>

      {/* Totals */}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {(
          [
            ["visits", a.totals.visits],
            ["patients", a.totals.patients],
            ["newPatients", a.totals.newPatients],
            ["returning", a.totals.returning],
            ["studies", a.totals.studies],
          ] as const
        ).map(([k, val]) => (
          <div key={k} className="rounded-[12px] bg-surface px-4 py-3 shadow-card">
            <dt className="text-[0.8125rem] text-text-2">{t(`total.${k}`)}</dt>
            <dd className="text-[1.75rem] font-bold tabular-nums tracking-[-0.03em]">{n(val)}</dd>
          </div>
        ))}
      </dl>

      {/* The patients behind the number that was clicked */}
      {drillTitle ? (
        <Card id="patients" className="scroll-mt-24 border-2 border-accent-solid">
          <CardHeader
            title={drillTitle}
            description={t("drillCount", { count: a.patientsTotal })}
            action={
              <Link href={href({}, { drop: true })} className={buttonClass("ghost", "sm")} aria-label={t("closeList")}>
                <X aria-hidden className="size-4" /> {t("closeList")}
              </Link>
            }
          />
          {a.patients && a.patients.length ? (
            <Table caption={drillTitle}>
              <thead>
                <tr>
                  <Th>{t("col.patient")}</Th>
                  <Th>{t("col.born")}</Th>
                  <Th>{t("col.date")}</Th>
                  <Th>{t("col.detail")}</Th>
                </tr>
              </thead>
              <tbody>
                {a.patients.map((p) => (
                  <tr key={p.id}>
                    <Td>
                      <Link prefetch={false} href={`/c/${ctx.tenant.slug}/patients/${p.id}/record`} className="font-semibold hover:text-accent">
                        {p.name}
                      </Link>
                      <span className="block font-mono text-[0.75rem] text-text-3">{p.mrn}</span>
                    </Td>
                    <Td label={t("col.born")} className="text-text-2">{p.birthYear}</Td>
                    <Td label={t("col.date")} className="text-text-2">{date(p.at)}</Td>
                    <Td label={t("col.detail")}>{p.detail ?? "—"}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <CardBody>
              <p className="text-[0.875rem] text-text-2">{t("drillNone")}</p>
            </CardBody>
          )}
          {a.patientsTotal > (a.patients?.length ?? 0) ? <p className="px-6 pb-4 text-[0.8125rem] text-text-3">{t("drillCapped", { shown: a.patients?.length ?? 0 })}</p> : null}
        </Card>
      ) : null}

      {a.totals.visits === 0 && a.totals.studies === 0 ? (
        <Card>
          <EmptyState icon={<BarChart3 className="size-6" />} title={t("empty")} description={t("emptyHint")} />
        </Card>
      ) : (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            {/* Diagnoses by ICD-10 */}
            <Section icon={<Stethoscope aria-hidden className="size-4" />} title={t("dxTitle")} hint={t("dxHint")}>
              {a.diagnoses.length === 0 ? (
                <p className="px-6 pb-5 text-[0.875rem] text-text-2">{t("none")}</p>
              ) : (
                <ul className="divide-y divide-border">
                  {a.diagnoses.map((d) => (
                    <li key={d.code}>
                      <Bar href={href({ dx: d.code })} share={pct(d.patients)} active={sp.dx === d.code}>
                        <span className="min-w-0">
                          {d.code.startsWith("t:") ? null : <span className="mr-2 font-mono text-[0.78125rem] text-text-3">{d.code}</span>}
                          <span className="font-medium">{d.text}</span>
                        </span>
                        <Count n={d.patients} pct={pct(d.patients)} unit={t("patientsShort")} />
                      </Bar>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {/* Medicine groups */}
            <Section icon={<Pill aria-hidden className="size-4" />} title={t("drugTitle")} hint={t("drugHint")}>
              {a.drugGroups.length === 0 ? (
                <p className="px-6 pb-5 text-[0.875rem] text-text-2">{t("none")}</p>
              ) : (
                <ul className="divide-y divide-border">
                  {a.drugGroups.map((g) => (
                    <li key={g.key}>
                      <Bar href={href({ drug: g.key })} share={pct(g.patients)} active={sp.drug === g.key}>
                        <span className="min-w-0 font-medium">{drugLabel(g.key, g.custom)}</span>
                        <Count n={g.patients} pct={pct(g.patients)} unit={t("patientsShort")} />
                      </Bar>
                    </li>
                  ))}
                </ul>
              )}
              {a.topDrugs.length ? (
                <details className="border-t border-border px-6 py-3">
                  <summary className="cursor-pointer text-[0.875rem] font-semibold text-accent">{t("topDrugs")}</summary>
                  <ol className="mt-2 space-y-1 text-[0.875rem]">
                    {a.topDrugs.map((d, i) => (
                      <li key={d.drug} className="flex justify-between gap-3">
                        <span className="min-w-0">
                          <span className="mr-1.5 tabular-nums text-text-3">{i + 1}.</span>
                          {d.drug}
                        </span>
                        <span className="shrink-0 tabular-nums text-text-2">{t("patientsN", { count: d.patients })}</span>
                      </li>
                    ))}
                  </ol>
                </details>
              ) : null}
            </Section>
          </div>

          {/* Studies: every number of every blank */}
          <Section icon={<Activity aria-hidden className="size-4" />} title={t("studyTitle")} hint={t("studyHint")}>
            {a.studies.length === 0 ? (
              <p className="px-6 pb-5 text-[0.875rem] text-text-2">{t("none")}</p>
            ) : (
              <div className="space-y-4 px-3 pb-4 sm:px-4">
                {a.studies.map((g) => {
                  const numeric = g.fields.filter((f) => f.n > 0);
                  return (
                    <details key={g.group} open={sp.sg === g.group || a.studies.length <= 2 || undefined} className="group rounded-[10px] border border-border">
                      <summary className="flex min-h-12 cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-2 [&::-webkit-details-marker]:hidden">
                        <span className="font-semibold">{g.title}</span>
                        <span className="text-[0.8125rem] text-text-2">{t("studyCount", { count: g.count, patients: g.patients })}</span>
                      </summary>
                      <div className="border-t border-border">
                        {numeric.length ? (
                          <Table caption={g.title} phone="scroll">
                            <thead>
                              <tr>
                                <Th>{t("col.field")}</Th>
                                <Th className="text-right">{t("col.n")}</Th>
                                <Th className="text-right">{t("col.range")}</Th>
                                <Th className="text-right">{t("col.avg")}</Th>
                                <Th className="text-right">{t("col.outOfRange")}</Th>
                              </tr>
                            </thead>
                            <tbody>
                              {numeric.map((f) => (
                                <tr key={f.key}>
                                  <Td>
                                    {fieldLabel(f)}
                                    {unit(f) ? <span className="text-text-3">, {unit(f)}</span> : null}
                                  </Td>
                                  <Td className="text-right">{f.n}</Td>
                                  <Td className="text-right">
                                    {n(f.min)}–{n(f.max)}
                                  </Td>
                                  <Td className="text-right font-semibold">{n(f.avg)}</Td>
                                  <Td className="text-right">
                                    {f.hasRange && f.below + f.above > 0 ? (
                                      <Link href={href({ sg: g.group, sf: f.key, op: "out" })} className="font-semibold text-danger hover:underline">
                                        {f.below ? <span className="text-accent">↓{f.below}</span> : null}
                                        {f.below && f.above ? " · " : null}
                                        {f.above ? <span>↑{f.above}</span> : null}
                                      </Link>
                                    ) : f.hasRange ? (
                                      <span className="text-success">0</span>
                                    ) : (
                                      <span className="text-text-3">—</span>
                                    )}
                                  </Td>
                                </tr>
                              ))}
                            </tbody>
                          </Table>
                        ) : (
                          <p className="px-4 py-3 text-[0.875rem] text-text-2">{t("noNumbers")}</p>
                        )}
                        {numeric.length ? (
                          // "Find the patients whose EF was below 50": a plain GET form.
                          <form action={`${base}#patients`} className="flex flex-wrap items-end gap-2 border-t border-border px-4 py-3">
                            {Object.entries(keep).map(([k, val]) => (
                              <input key={k} type="hidden" name={k} value={val} />
                            ))}
                            <input type="hidden" name="sg" value={g.group} />
                            <label className="min-w-0 text-[0.8125rem] font-medium text-text-2">
                              {t("findField")}
                              <select name="sf" defaultValue={sp.sg === g.group ? sp.sf : numeric[0]!.key} className="mt-1 block h-10 max-w-[18rem] rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem] text-text">
                                {numeric.map((f) => (
                                  <option key={f.key} value={f.key}>
                                    {fieldLabel(f)}
                                  </option>
                                ))}
                              </select>
                            </label>
                            <label className="text-[0.8125rem] font-medium text-text-2">
                              {t("findOp")}
                              <select name="op" defaultValue={sp.sg === g.group && sp.op ? sp.op : "lt"} className="mt-1 block h-10 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem] text-text">
                                <option value="lt">{t("opLt")}</option>
                                <option value="gt">{t("opGt")}</option>
                                <option value="out">{t("opOut")}</option>
                              </select>
                            </label>
                            <label className="text-[0.8125rem] font-medium text-text-2">
                              {t("findValue")}
                              <input name="v" inputMode="decimal" defaultValue={sp.sg === g.group ? sp.v : ""} placeholder="50" className="mt-1 block h-10 w-24 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem]" />
                            </label>
                            <button className={buttonClass("secondary", "md")}>
                              <Search aria-hidden className="size-4" /> {t("find")}
                            </button>
                          </form>
                        ) : null}
                      </div>
                    </details>
                  );
                })}
              </div>
            )}
          </Section>
          <Alert tone="neutral">
            <span className="flex items-start gap-2">
              <Users aria-hidden className="mt-0.5 size-4 shrink-0" /> {a.scope === "clinic" ? t("noteClinic") : t("noteMine")}
            </span>
          </Alert>
        </>
      )}
    </div>
  );
}

function Section({ icon, title, hint, children }: { icon: ReactNode; title: string; hint: string; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <span className="text-accent">{icon}</span>
            {title}
          </span>
        }
        description={hint}
      />
      {children}
    </Card>
  );
}

/** One row: the label and its count over a bar showing the share of the period's patients. */
function Bar({ href, share, active, children }: { href: string; share: number; active?: boolean; children: ReactNode }) {
  return (
    <Link href={href} scroll={false} className={cx("relative block px-6 py-2.5 hover:bg-surface-2", active && "bg-accent-soft")}>
      <span aria-hidden className="absolute inset-y-1 left-0 rounded-r-[6px] bg-accent-soft" style={{ width: `${Math.max(share, 1)}%` }} />
      <span className="relative flex items-center justify-between gap-3 text-[0.875rem]">{children}</span>
    </Link>
  );
}

function Count({ n, pct, unit }: { n: number; pct: number; unit: string }) {
  return (
    <span className="shrink-0 whitespace-nowrap tabular-nums">
      <span className="font-bold">{n}</span> <span className="text-[0.78125rem] text-text-2">{unit}</span> <span className="text-[0.78125rem] font-semibold text-accent">{pct}%</span>
    </span>
  );
}
