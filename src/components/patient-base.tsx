import { CalendarCheck2, Repeat2, UserPlus, Users } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { BaseFigures, BaseFilter } from "@/server/patients/base";
import { AGE_BANDS, BASE_SORTS, SEEN_FILTERS } from "@/server/patients/base";
import { BarChart } from "./bar-chart";
import { IntentLink as Link } from "./ui/intent-link";
import { Card, CardBody, CardHeader, Stat, buttonClass, cx } from "./ui/primitives";

/** One line of a horizontal chart: a label, the bar (parts side by side) and the number. */
function Line({ label, parts, value, share, href, active }: { label: string; parts: { n: number; tone: string }[]; value: string; share: number; href?: string; active?: boolean }) {
  const sum = parts.reduce((s, p) => s + p.n, 0) || 1;
  const body = (
    <>
      <span className="w-24 shrink-0 text-[0.8125rem] font-medium">{label}</span>
      <span className="h-5 min-w-0 flex-1 overflow-hidden rounded-[6px] bg-tile">
        <span className="flex h-full overflow-hidden rounded-[6px]" style={{ width: `${sum && share ? Math.max(1, share) : 0}%` }}>
          {parts.map((p, i) => <span key={i} className={p.tone} style={{ width: `${(p.n / sum) * 100}%` }} />)}
        </span>
      </span>
      <span className="w-14 shrink-0 text-right text-[0.8125rem] font-semibold tabular-nums">{value}</span>
    </>
  );
  const box = "flex min-h-9 items-center gap-3 rounded-[8px] px-2";
  return href ? <Link href={href} scroll={false} aria-current={active ? "true" : undefined} className={cx(box, active ? "bg-accent-soft" : "hover:bg-surface-2")}>{body}</Link> : <div className={box}>{body}</div>;
}

/** The patient base in figures: how many, who came this month, ages and sexes, how often people return. */
export async function PatientBaseFigures({ figures: f, ageHref, activeAge }: { figures: BaseFigures; ageHref: (key: string) => string; activeAge?: string }) {
  const [t, tAll, format] = await Promise.all([getTranslations("clinic.base"), getTranslations(), getFormatter()]);
  const n = (x: number) => format.number(x);
  const month = (m: string, style: "short" | "long") => format.dateTime(new Date(`${m}-15T12:00:00Z`), { month: style, timeZone: "UTC", ...(style === "long" ? { year: "numeric" } : {}) });
  const topAge = Math.max(1, ...f.ages.map((a) => a.male + a.female + a.unknown));
  const topOften = Math.max(1, ...f.often.map((o) => o.patients));
  return (
    <div className="mb-5 space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("total")} value={n(f.total)} icon={<Users aria-hidden />} />
        <Stat label={t("cameMonth")} value={n(f.month.came)} icon={<CalendarCheck2 aria-hidden />} />
        <Stat label={t("firstMonth")} value={n(f.month.first)} icon={<UserPlus aria-hidden />} />
        <Stat label={t("returning")} value={`${f.returning}%`} hint={t("returningHint")} icon={<Repeat2 aria-hidden />} />
      </div>
      <Card>
        <CardHeader title={t("monthsTitle")} description={t("monthsHint")} />
        <CardBody>
          <BarChart label={t("monthsTitle")} bars={f.months.map((m, i) => ({ key: m.month, short: month(m.month, "short"), value: m.visits, display: t("monthLine", { month: month(m.month, "long"), visits: m.visits, first: m.first }), highlight: i === f.months.length - 1 }))} />
        </CardBody>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title={t("agesTitle")} description={t("agesHint")} />
          <CardBody>
            <p className="mb-2 flex flex-wrap gap-4 px-2 text-[0.8125rem] text-text-2" aria-hidden>
              <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] bg-[var(--chart-a)]" /> {t("female")}</span>
              <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] bg-[var(--chart-b)]" /> {t("male")}</span>
              {f.ages.some((a) => a.unknown) ? <span className="flex items-center gap-1.5"><span className="size-3 rounded-[3px] bg-border-strong" /> {tAll("sex.UNKNOWN")}</span> : null}
            </p>
            <div className="space-y-1">
              {f.ages.map((a) => {
                const all = a.male + a.female + a.unknown;
                return <Line key={a.key} label={t(`age.${a.key}` as "age.0")} href={ageHref(a.key)} active={activeAge === a.key} share={(all / topAge) * 100} value={n(all)} parts={[{ n: a.female, tone: "bg-[var(--chart-a)]" }, { n: a.male, tone: "bg-[var(--chart-b)]" }, { n: a.unknown, tone: "bg-border-strong" }]} />;
              })}
            </div>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={t("oftenTitle")} description={t("oftenHint")} />
          <CardBody>
            <div className="space-y-1">
              {f.often.map((o) => <Line key={o.key} label={t(`often.${o.key}` as "often.1")} share={(o.patients / topOften) * 100} value={n(o.patients)} parts={[{ n: o.patients, tone: "bg-[var(--chart-b)]" }]} />)}
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}

const selectClass = "h-10 w-full min-w-0 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.875rem]";

/** Order and filters of the whole list: a plain GET form, so every choice has its own address. */
export async function PatientBaseFilter({ action, filter }: { action: string; filter: BaseFilter }) {
  const t = await getTranslations("clinic.base");
  const pick = (name: string, label: string, value: string | undefined, options: [string, string][]) => (
    <label className="min-w-0 text-[0.8125rem] font-medium text-text-2">
      {label}
      <select name={name} defaultValue={value ?? ""} className={cx(selectClass, "mt-1 text-text")}>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
  return (
    <form key={JSON.stringify({ ...filter, page: 0 })} action={action} className="mb-4 grid grid-cols-2 items-end gap-3 sm:grid-cols-3 lg:grid-cols-5">
      <input type="hidden" name="f" value="all" />
      {pick("sort", t("sort"), filter.sort, BASE_SORTS.map((s) => [s, t(`sortBy.${s}`)]))}
      {pick("sex", t("sex"), filter.sex, [["", t("any")], ["FEMALE", t("female")], ["MALE", t("male")]])}
      {pick("age", t("ageLabel"), filter.age, [["", t("any")], ...AGE_BANDS.map((b): [string, string] => [b.key, t(`age.${b.key}` as "age.0")])])}
      {pick("seen", t("seen"), filter.seen, [["", t("any")], ...SEEN_FILTERS.map((s): [string, string] => [s, t(`seenIn.${s}`)])])}
      <button className={buttonClass("primary", "md", "max-sm:col-span-2")}>{t("show")}</button>
    </form>
  );
}

export async function Pager({ page, pages, total, href }: { page: number; pages: number; total: number; href: (page: number) => string }) {
  const [t, format] = await Promise.all([getTranslations("clinic.base"), getFormatter()]);
  if (pages < 2) return null;
  const near = [...new Set([1, page - 1, page, page + 1, pages])].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
  return (
    <nav aria-label={t("pages")} className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-5 py-3">
      <p className="text-[0.8125rem] text-text-2">{t("pageOf", { page: format.number(page), pages: format.number(pages), total: format.number(total) })}</p>
      <ul className="flex flex-wrap items-center gap-1.5">
        {near.map((p, i) => (
          <li key={p} className="flex items-center gap-1.5">
            {i > 0 && p - near[i - 1]! > 1 ? <span aria-hidden className="text-text-3">…</span> : null}
            <Link href={href(p)} aria-current={p === page ? "page" : undefined} aria-label={t("toPage", { page: p })} className={buttonClass(p === page ? "primary" : "secondary", "sm", "min-w-10 tabular-nums")}>{format.number(p)}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
