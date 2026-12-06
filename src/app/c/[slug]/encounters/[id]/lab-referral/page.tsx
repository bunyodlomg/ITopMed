import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Letterhead } from "@/components/letterhead";
import { DeskPrintRefused, PaperStyle } from "@/components/paper";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { cx } from "@/components/ui/primitives";
import { LOCALES, isLocale, type Locale } from "@/i18n/config";
import { LAB_CATALOG, labItemKey } from "@/lib/lab-catalog";
import { inScript } from "@/lib/uz-script";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { labReferralForPrint } from "@/server/emr/lab-referral";
import { DomainError } from "@/server/errors";
import { requestMeta } from "@/server/http";
import { birthText, dmy, fullName } from "@/server/papers/visit-values";

const LANG_LABEL: Record<Locale, string> = { "uz-Latn": "Oʻzbekcha", "uz-Cyrl": "Ўзбекча", ru: "Русский", en: "English" };

/**
 * The referral to the laboratory, on the clinic letterhead: who the patient is,
 * the ticked tests by the groups of the clinic's lab blank (or the whole blank
 * with the ticked boxes, as the lab is used to), tests the blank does not list,
 * how to prepare, and the doctor. Any of the four languages, one at a time; the
 * patient's name follows the paper's Uzbek script.
 */
export default async function LabReferralPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ lang?: string; view?: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print") && !["lab.read", "lab.collect", "lab.process", "lab.verify"].some((p) => ctx.permissions.has(p as never))) notFound();
  const sp = await searchParams;
  const ui = await getLocale();
  const lang: Locale = isLocale(sp.lang) ? sp.lang : isLocale(ui) ? ui : "uz-Latn";
  const view = sp.view === "blank" ? "blank" : "list";
  const [t, tp] = await Promise.all([getTranslations(), getTranslations({ locale: lang })]);
  let d: Awaited<ReturnType<typeof labReferralForPrint>>;
  try {
    d = await labReferralForPrint(ctx, id, await requestMeta());
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("errors.deskPrint.")) return <DeskPrintRefused title={t("clinic.deskPrint.title")} message={t(e.code as never)} />;
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const head = await getLetterhead(ctx);
  const chosen = new Set(d.referral.items);
  const tr = tp as unknown as (k: string) => string;
  const name = (code: string) => tr(`labCatalog.tests.${code}`);
  const variant = (v: string) => tr(`labCatalog.variants.${v}`);
  const p = d.patient;
  const href = (o: { lang?: string; view?: string }) => `?${new URLSearchParams({ lang: o.lang ?? lang, view: o.view ?? view }).toString()}`;

  // Chosen tests by group, in the order of the blank ("Toxoplasma gondii — IgM, IgG").
  const picked = LAB_CATALOG.map((g) => ({
    group: g.group,
    lines: g.tests.flatMap((x) => {
      const vs = (x.variants ?? []).filter((v) => chosen.has(labItemKey(x.code, v)));
      if (x.variants?.length) return vs.length ? [`${name(x.code)} — ${vs.map(variant).join(", ")}`] : [];
      return chosen.has(x.code) ? [name(x.code)] : [];
    }),
  })).filter((g) => g.lines.length);

  return (
    <div className="mx-auto max-w-3xl space-y-4 print:max-w-none">
      <PaperStyle width="a4" />
      <AutoPrint />
      {/* The paper's language and look, then print (none of this is printed) */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[0.8125rem] font-semibold text-text-2">{t("labRef.language")}:</span>
          {LOCALES.map((l) => (
            <Link key={l} href={href({ lang: l })} replace aria-current={l === lang ? "true" : undefined} className={cx("inline-flex min-h-9 items-center rounded-full border px-3 text-[0.8125rem] font-medium", l === lang ? "border-accent bg-accent-soft text-accent" : "border-border-strong bg-surface text-text hover:border-accent")}>
              {LANG_LABEL[l]}
            </Link>
          ))}
          <span className="mx-1 h-6 w-px bg-border-strong" aria-hidden />
          {(["list", "blank"] as const).map((v) => (
            <Link key={v} href={href({ view: v })} replace aria-current={v === view ? "true" : undefined} className={cx("inline-flex min-h-9 items-center rounded-full border px-3 text-[0.8125rem] font-medium", v === view ? "border-accent bg-accent-soft text-accent" : "border-border-strong bg-surface text-text hover:border-accent")}>
              {t(v === "list" ? "labRef.viewList" : "labRef.viewBlank")}
            </Link>
          ))}
        </div>
        <div className="flex gap-2">
          <Link href={ctx.permissions.has("emr.read") ? `/c/${slug}/encounters/${id}` : `/c/${slug}/lab?stage=referrals`} className="inline-flex min-h-10 items-center rounded-full px-3 text-[0.875rem] font-medium text-text-2 hover:bg-surface-2">
            {t("visitSheet.backToSheet")}
          </Link>
          <PrintButton label={t("clinic.rx.printNow")} editable />
        </div>
      </div>

      <article lang={lang} className="paper space-y-4 rounded-[16px] border border-border bg-surface p-6 text-[0.9375rem] leading-snug print:border-0 print:p-0 print:text-[0.8125rem]">
        <Letterhead data={head} locationLabel={tp("clinic.settings.locationQrLabel")} />
        <h1 className="text-center text-[1.1875rem] font-bold uppercase tracking-[0.04em]">{tp("labRef.title")}</h1>

        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-[10px] border border-border-strong px-4 py-3 sm:grid-cols-[auto_1fr_auto_1fr] print:grid-cols-[auto_1fr_auto_1fr]">
          <dt className="font-semibold">{tp("labRef.patient")}:</dt>
          <dd className="font-semibold">{inScript(lang, fullName(p))}</dd>
          <dt className="font-semibold">{tp("labRef.birthYear")}:</dt>
          <dd>{p.birthYearOnly ? p.birthDate.getUTCFullYear() : birthText(p.birthDate)}</dd>
          <dt className="font-semibold">{tp("labRef.phone")}:</dt>
          <dd className="tabular-nums">{p.phone ?? "—"}</dd>
          <dt className="font-semibold">{tp("labRef.date")}:</dt>
          <dd className="tabular-nums">{dmy(d.visitDate, ctx.tenant.timezone)}</dd>
        </dl>

        {view === "list" ? (
          <div className="columns-1 gap-6 sm:columns-2 print:columns-2 [&>*]:mb-3 [&>*]:break-inside-avoid">
            {picked.map((g) => (
              <section key={g.group}>
                <h2 className="border-b border-text pb-0.5 text-[0.8125rem] font-bold uppercase tracking-[0.03em]">{tr(`labCatalog.groups.${g.group}`)}</h2>
                <ul className="mt-1 space-y-0.5">
                  {g.lines.map((l) => (
                    <li key={l} className="flex gap-2">
                      <span aria-hidden className="font-bold">☑</span>
                      <span>{l}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : (
          // The whole blank, the ticked boxes marked: three columns as on the lab's own paper.
          <div className="grid grid-cols-1 gap-x-4 text-[0.75rem] leading-tight sm:grid-cols-3 print:grid-cols-3 print:gap-x-3 print:text-[0.5625rem] print:leading-[1.15]">
            {([1, 2, 3] as const).map((col) => (
              <div key={col} className="space-y-2 print:space-y-1">
                {LAB_CATALOG.filter((g) => g.column === col).map((g) => (
                  <section key={g.group}>
                    <h2 className="bg-text px-1.5 py-0.5 text-center text-[0.6875rem] font-bold uppercase text-surface print:py-0 print:text-[0.5rem]">{tr(`labCatalog.groups.${g.group}`)}</h2>
                    <ul>
                      {g.tests.map((x) => {
                        const vs = x.variants ?? [];
                        const on = vs.length ? vs.some((v) => chosen.has(labItemKey(x.code, v))) : chosen.has(x.code);
                        return (
                          <li key={x.code} className={cx("flex items-start gap-1 border-b border-border py-px print:py-0", on && "font-bold")}>
                            <span aria-hidden>{on ? "☑" : "☐"}</span>
                            <span className="min-w-0 flex-1">
                              {name(x.code)}
                              {vs.length ? <span className="whitespace-nowrap"> {vs.map((v) => `${chosen.has(labItemKey(x.code, v)) ? "☑" : "☐"}${variant(v)}`).join(" ")}</span> : null}
                            </span>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            ))}
          </div>
        )}

        {d.referral.note ? (
          <div>
            <p className="font-semibold">{tp("labRef.extra")}:</p>
            <p className="whitespace-pre-wrap">{d.referral.note}</p>
          </div>
        ) : null}

        <div className="rounded-[10px] border-2 border-text px-4 py-2.5">
          <p className="font-bold uppercase">{tp("labRef.prepTitle")}</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-5">
            <li>{tp("labRef.prep1")}</li>
            <li>{tp("labRef.prep2")}</li>
          </ol>
        </div>

        <p className="pt-2">
          {tp("labRef.doctor")}: {inScript(lang, d.doctorName)} ______________
        </p>
      </article>
    </div>
  );
}
