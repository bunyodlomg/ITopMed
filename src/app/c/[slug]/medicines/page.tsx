import { Pill, Plus } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { MedicineFields } from "@/components/medicine-fields";
import { MedicineFormIcon } from "@/components/medicine-form-icon";
import { Drawer } from "@/components/ui/drawer";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, EmptyState, PageHeader, Table, Td, Th, buttonClass } from "@/components/ui/primitives";
import { SearchBox } from "@/components/ui/search-box";
import { FilterChips, Toolbar, hrefWith } from "@/components/ui/toolbar";
import { MEDICINE_FORMS, duplicateMedicines, medicineLabel } from "@/lib/medicines";
import { requireClinic } from "@/server/auth/guards";
import { canUseMedicines, countMedicines, listMedicines } from "@/server/emr/medicines";
import { mergeMedicinesAction, saveMedicineAction } from "../../../medicine-actions";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

/**
 * Dori bazasi - the clinic's own medicine catalog. Doctors search it while
 * prescribing; doctors and the pharmacist add medicines (trade name, INN,
 * form, usual dose and times, a photo of the box). ITop Med ships no
 * medicines or doses of its own.
 */
export default async function MedicinesPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; panel?: string; show?: string; form?: string; added?: string; archived?: string; merged?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!canUseMedicines(ctx)) notFound();
  const sp = await searchParams;
  const t = await getTranslations();
  const canManage = ctx.permissions.has("medicines.manage");
  const showArchived = sp.show === "archived" && !sp.q;
  const [found, total] = await Promise.all([listMedicines(ctx, { q: sp.q, archived: showArchived }), countMedicines(ctx)]);
  const path = `/c/${ctx.tenant.slug}/medicines`;
  // The forms the list holds (tablets, syrups…), the most common first; the chosen one stays even when a search leaves it empty.
  const form = MEDICINE_FORMS.find((f) => f === sp.form);
  const items = form ? found.filter((m) => m.form === form) : found;
  const forms = MEDICINE_FORMS.map((f) => ({ f, count: found.filter((m) => m.form === f).length }))
    .filter((x) => x.count > 0 || x.f === form)
    .sort((a, b) => b.count - a.count);
  const doubles = canManage && !sp.q && !showArchived ? duplicateMedicines(found) : [];
  const here = { q: sp.q, show: sp.show, form };
  const addHref = hrefWith(path, here, { panel: "new" });

  return (
    <div className="space-y-6">
      <Fresh />
      <PageHeader
        title={t("medicines.title")}
        description={t("medicines.subtitle")}
        count={total}
        action={
          canManage ? (
            <ButtonLink href={addHref} scroll={false}>
              <Plus aria-hidden className="size-4" /> {t("medicines.add")}
            </ButtonLink>
          ) : undefined
        }
      />
      {sp.archived ? <Alert tone="success">{t("medicines.archived")}</Alert> : null}
      {sp.merged && /^\d{1,4}$/.test(sp.merged) ? <Alert tone="success">{t("medicines.merged", { count: Number(sp.merged) })}</Alert> : null}
      {doubles.length ? (
        <Card>
          <Form action={mergeMedicinesAction} className="space-y-3 p-4">
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <p className="text-[0.9375rem] font-semibold">{t("medicines.doublesTitle", { count: doubles.length })}</p>
            <p className="text-[0.84375rem] text-text-2">{t("medicines.doublesHint")}</p>
            <ul tabIndex={0} aria-label={t("medicines.doublesTitle", { count: doubles.length })} className="max-h-56 space-y-1 overflow-y-auto text-[0.84375rem]">
              {doubles.map((g) => (
                <li key={g[0]!.id} className="break-words">{g.map(medicineLabel).join(" = ")}</li>
              ))}
            </ul>
            <SubmitButton>{t("medicines.merge")}</SubmitButton>
          </Form>
        </Card>
      ) : null}
      <Toolbar
        search={<SearchBox placeholder={t("medicines.searchPlaceholder")} label={t("common.search")} clearLabel={t("common.clearSearch")} autoFocus />}
        filters={
          <>
            {canManage ? (
              <FilterChips
                label={t("medicines.title")}
                chips={[
                  { label: t("medicines.active"), href: hrefWith(path, { q: sp.q }, { show: undefined }), active: !showArchived },
                  { label: t("medicines.archivedList"), href: hrefWith(path, {}, { show: "archived" }), active: showArchived },
                ]}
              />
            ) : null}
            {forms.length > 1 || form ? (
              <FilterChips
                label={t("medicines.formLabel")}
                chips={[
                  { label: t("medicines.allForms"), href: hrefWith(path, here, { form: undefined }), active: !form, count: found.length },
                  ...forms.map((x) => ({ label: t(`medicines.form.${x.f}`), href: hrefWith(path, here, { form: x.f }), active: x.f === form, count: x.count })),
                ]}
              />
            ) : null}
          </>
        }
      />
      <Card className="overflow-hidden">
        {items.length === 0 ? (
          <EmptyState
            icon={<Pill className="size-6" />}
            title={form || showArchived || sp.q ? t("medicines.noMatch") : t("medicines.empty")}
            description={canManage && total === 0 && !showArchived && !sp.q ? t("medicines.emptyHint") : undefined}
            action={
              canManage && !showArchived ? (
                <ButtonLink href={addHref} variant="secondary" scroll={false}>
                  <Plus aria-hidden className="size-4" /> {t("medicines.add")}
                </ButtonLink>
              ) : undefined
            }
          />
        ) : (
          <Table caption={t("medicines.title")}>
            <thead>
              <tr>
                <Th>{t("medicines.name")}</Th>
                <Th>{t("medicines.formLabel")}</Th>
                <Th>{t("medicines.group")}</Th>
                <Th>{t("medicines.usual")}</Th>
                <Th className="text-right">{t("medicines.used")}</Th>
              </tr>
            </thead>
            <tbody>
              {items.map((m) => (
                <tr key={m.id}>
                  <Td>
                    <Link href={`${path}/${m.id}`} className="flex min-w-0 items-center gap-3 hover:text-accent">
                      {m.hasPhoto ? (
                        // eslint-disable-next-line @next/next/no-img-element -- private thumbnail from our own route
                        <img src={`${path}/${m.id}/photo`} alt="" className="size-11 shrink-0 rounded-[8px] border border-border object-cover" loading="lazy" />
                      ) : (
                        <span className="grid size-11 shrink-0 place-items-center rounded-[8px] bg-accent-soft text-accent"><MedicineFormIcon form={m.form} className="size-5" /></span>
                      )}
                      <span className="min-w-0">
                        <span className="block break-words font-semibold">{medicineLabel(m)}</span>
                        {m.inn ? <span className="block break-words text-[0.78125rem] text-text-2">{m.inn}</span> : null}
                      </span>
                    </Link>
                  </Td>
                  <Td label={t("medicines.formLabel")}>{t(`medicines.form.${m.form}` as never)}</Td>
                  <Td label={t("medicines.group")}>{m.drugGroup ?? "—"}</Td>
                  <Td label={t("medicines.usual")}>
                    <span className="break-words text-text-2">{[m.defaultDose, m.defaultFrequency, m.defaultTimes].filter(Boolean).join(" · ") || "—"}</span>
                  </Td>
                  <Td label={t("medicines.used")} className="text-right">
                    {m.usageCount > 0 ? <Badge tone="accent">{m.usageCount}</Badge> : <span className="text-text-3">0</span>}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      {canManage && sp.panel === "new" ? (
        <Drawer title={t("medicines.add")} description={t("medicines.addHint")} closeHref={hrefWith(path, here, {})} wide>
          {/* A new key after "save and add another": the next medicine starts with an empty form. */}
          <Form key={sp.added ?? "new"} action={saveMedicineAction} className="space-y-5">
            {sp.added ? <Alert tone="success">{t("medicines.addedNext")}</Alert> : null}
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <MedicineFields slug={ctx.tenant.slug} />
            <div className="grid gap-2 sm:grid-cols-2">
              <SubmitButton full>{t("medicines.create")}</SubmitButton>
              <button name="op" value="another" className={buttonClass("secondary", "md", "w-full")}>
                <Plus aria-hidden className="size-4" /> {t("medicines.createAnother")}
              </button>
            </div>
          </Form>
        </Drawer>
      ) : null}
    </div>
  );
}
