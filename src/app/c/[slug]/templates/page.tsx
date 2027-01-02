import { CatalogName } from "@/components/catalog-name";
import { Copy, Download, PenLine, Upload } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";
import { Drawer } from "@/components/ui/drawer";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHeader, PageHeader, buttonClass } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { listTemplates, mayWriteTemplate } from "@/server/clinic/templates";
import { parseSchemeContent } from "@/lib/rx-scheme";
import { SearchBox } from "@/components/ui/search-box";
import { importTemplatesAction, standardTemplatesAction } from "../../../practice-actions";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

/** Letters alone, so that "Gipertoniya" is found however its apostrophes and capitals were typed. */
const plain = (s: string) => s.toLowerCase().replace(/[ʻʼ'’`‘]/g, "");

/** The clinic's own templates: treatments first (the doctor writes those), then notes, documents and study forms. */
export default async function TemplatesPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ panel?: string; q?: string; saved?: string }> }) {
  const { slug } = await params;
  const { panel, saved, q = "" } = await searchParams;
  const ctx = await requireClinic(slug, "clinic.settings.read", "emr.write");
  const [t, all] = await Promise.all([getTranslations(), listTemplates(ctx)]);
  const canManage = ctx.permissions.has("clinic.settings.manage");
  const base = `/c/${ctx.tenant.slug}/templates`;
  const words = plain(q.slice(0, 100)).split(/\s+/).filter(Boolean);
  const list = words.length ? all.filter((x) => { const text = plain(`${x.name} ${x.content}`); return words.every((w) => text.includes(w)); }) : all;
  const savedOne = saved ? all.find((x) => x.id === saved) : undefined;
  const mayNew = (kind: (typeof all)[number]["kind"]) => mayWriteTemplate(ctx, kind);
  const docs = list.filter((x) => x.kind === "DOCUMENT");
  const notes = list.filter((x) => x.kind === "NOTE");
  const studies = list.filter((x) => x.kind === "DIAGNOSTIC");
  const schemes = list.filter((x) => x.kind === "PRESCRIPTION");
  const section = (title: string, hint: string, items: typeof list, kind: "DOCUMENT" | "NOTE" | "DIAGNOSTIC" | "PRESCRIPTION") =>
    words.length && !items.length ? null : (
    <Card>
      <CardHeader
        title={title}
        description={hint}
        action={mayNew(kind) && kind !== "PRESCRIPTION" ? <ButtonLink href={`${base}/new?kind=${kind}`} size="sm" variant="secondary">{t("templates.new")}</ButtonLink> : null}
      />
      {items.length === 0 ? (
        <CardBody>
          <p className="text-[0.875rem] text-text-2">{t(kind === "PRESCRIPTION" ? "templates.schemesEmpty" : "templates.none")}</p>
        </CardBody>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((x) => (
            <li key={x.id} className="flex items-stretch">
              <Link href={`${base}/${x.id}`} className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 px-5 py-3.5 hover:bg-sunken sm:px-6">
                <span className="min-w-0">
                  <span className="block font-medium"><CatalogName name={x.name} /></span>
                  {kind === "PRESCRIPTION" ? <SchemeSummary content={x.content} count={(n) => t("clinic.rx.schemeCount", { count: n })} /> : null}
                </span>
                <span className="flex flex-wrap gap-1.5">
                  {x.createdById === ctx.principal.user.id ? <Badge tone="success">{t("templates.mine")}</Badge> : null}
                  {x.specialty ? <Badge tone="accent">{t(`specialties.${x.specialty}` as never)}</Badge> : <Badge tone="neutral">{t("templates.allSpecialties")}</Badge>}
                </span>
              </Link>
              {mayNew(kind) ? (
                <Link href={`${base}/new?kind=${kind}&from=${x.id}`} aria-label={`${t("templates.copy")}: ${x.name}`} title={t("templates.copy")} className="grid w-12 shrink-0 place-items-center text-text-2 hover:bg-sunken hover:text-text">
                  <Copy aria-hidden className="size-4" />
                </Link>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <Fresh />
      <PageHeader
        title={t("templates.title")}
        description={t(canManage ? "templates.subtitle" : "templates.doctorSubtitle")}
        action={
          canManage ? (
            <>
              <ButtonLink href={`${base}?panel=import`} scroll={false} variant="secondary">
                <Upload aria-hidden className="size-4" />
                {t("templates.import")}
              </ButtonLink>
              {/* A file download, not a page: a plain link (no client-side navigation). */}
              <a href={`${base}/export`} download className={buttonClass("secondary")}>
                <Download aria-hidden className="size-4" />
                {t("templates.export")}
              </a>
            </>
          ) : null
        }
      />
      {savedOne ? <Alert tone="success">{t(savedOne.kind === "PRESCRIPTION" || savedOne.kind === "NOTE" ? "templates.savedNew" : "templates.saved", { name: savedOne.name })}</Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        {all.length ? <SearchBox placeholder={t("templates.search")} label={t("templates.search")} clearLabel={t("common.clearSearch")} /> : null}
        {mayNew("PRESCRIPTION") ? (
          <ButtonLink href={`${base}/new?kind=PRESCRIPTION`} className="max-sm:w-full">
            <PenLine aria-hidden className="size-4" /> {t("templates.writeNew")}
          </ButtonLink>
        ) : null}
      </div>
      {words.length && !list.length ? <p role="status" className="text-[0.9375rem] text-text-2">{t("templates.nothingFound")}</p> : null}
      {all.length === 0 && canManage ? (
        <Alert tone="neutral">
          <div className="space-y-3">
            <p>{t("templates.emptyHint")}</p>
            <Form action={standardTemplatesAction} className="space-y-0">
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <SubmitButton variant="secondary">{t("templates.addStandard")}</SubmitButton>
            </Form>
          </div>
        </Alert>
      ) : null}
      {section(t("templates.schemes"), t("templates.schemesHint"), schemes, "PRESCRIPTION")}
      {section(t("templates.notes"), t("templates.notesHint"), notes, "NOTE")}
      {section(t("templates.documents"), t("templates.documentsHint"), docs, "DOCUMENT")}
      {section(t("templates.studies"), t("templates.studiesHint"), studies, "DIAGNOSTIC")}
      {list.length > 0 && canManage ? (
        <Form action={standardTemplatesAction} className="space-y-0">
          <input type="hidden" name="$slug" value={ctx.tenant.slug} />
          <SubmitButton variant="secondary">{t("templates.addStandard")}</SubmitButton>
        </Form>
      ) : null}
      {canManage && panel === "import" ? (
        <Drawer title={t("templates.importTitle")} description={t("templates.importHint")} closeHref={base}>
          <Form action={importTemplatesAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <label className="block space-y-1.5">
              <span className="block text-[0.8125rem] font-medium">{t("templates.importFile")}</span>
              <input
                type="file"
                name="file"
                required
                accept=".json,application/json"
                className="block w-full text-[0.875rem] file:mr-3 file:rounded-[var(--radius-control)] file:border file:border-border-strong file:bg-surface file:px-3 file:py-2 file:text-[0.875rem]"
              />
            </label>
            <label className="flex items-start gap-2 text-[0.8125rem]">
              <input type="checkbox" name="replace" className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
              <span>
                <span className="block font-medium">{t("templates.importReplace")}</span>
                <span className="block text-text-2">{t("templates.importReplaceHint")}</span>
              </span>
            </label>
            <div className="flex justify-end">
              <SubmitButton>{t("templates.importSubmit")}</SubmitButton>
            </div>
          </Form>
        </Drawer>
      ) : null}
    </div>
  );
}

/** Under a treatment template's name: its diagnosis and the first medicines it writes. */
function SchemeSummary({ content, count }: { content: string; count: (n: number) => string }) {
  const c = parseSchemeContent(content);
  return (
    <span className="block break-words text-[0.8125rem] text-text-2">
      <span className="block">{[c.dxPrimary?.split("\n")[0], c.items.length ? count(c.items.length) : ""].filter(Boolean).join(" · ")}</span>
      {c.items.length ? <span className="block">{c.items.slice(0, 4).map((i) => i.drug).join(", ")}{c.items.length > 4 ? "…" : ""}</span> : null}
    </span>
  );
}
