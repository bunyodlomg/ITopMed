import { getTranslations } from "next-intl/server";
import { CatalogName } from "@/components/catalog-name";
import { moneyFormatter } from "@/components/money";
import { CheckboxGroup, Form, SubmitButton, TextField } from "@/components/ui/form";
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { getFreeFollowUpDays, listBenefitCategories, listPackages, listReturnDays } from "@/server/clinic/pricing";
import { listServices } from "@/server/clinic/resources";
import { archiveBenefitAction, archivePackageAction, benefitAction, followUpAction, packageAction, returnDaysAction } from "../../../../pricing-actions";

/** Services → Discounts: privileged categories, packages, free follow-up period. */
export default async function DiscountsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "services.read");
  const [t, money, benefits, packages, services, days, periods] = await Promise.all([getTranslations(), moneyFormatter(), listBenefitCategories(ctx), listPackages(ctx), listServices(ctx), getFreeFollowUpDays(ctx), listReturnDays(ctx)]);
  const canManage = ctx.permissions.has("services.manage");
  const isOwner = ctx.roleKeys.includes("clinic_owner");
  const priced = services.filter((s) => s.priceMinor > 0n);
  // What the rule reaches today: each with the days that count for it.
  const reached = periods.map((s) => ({ ...s, days: s.followUpDays ?? (s.kind === "CONSULTATION" ? days : 0) })).filter((s) => s.days > 0);
  const hidden = <input type="hidden" name="$slug" value={ctx.tenant.slug} />;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader title={t("clinic.pricing.title")} description={t("clinic.pricing.subtitle")} />

      <Card>
        <CardHeader title={t("clinic.pricing.followUpTitle")} description={t("clinic.pricing.followUpHint")} />
        <CardBody>
          <Form action={followUpAction} className="flex flex-wrap items-end gap-3">
            {hidden}
            <fieldset disabled={!isOwner} className="w-40">
              <TextField name="freeFollowUpDays" label={t("clinic.pricing.days")} inputMode="numeric" defaultValue={String(days)} />
            </fieldset>
            {isOwner ? <SubmitButton variant="secondary">{t("common.save")}</SubmitButton> : <p className="text-[0.8125rem] text-text-2">{t("clinic.policy.ownerOnly")}</p>}
          </Form>
          {/* Said plainly, so a rule that applies to nothing is seen here and not at the desk. */}
          {days === 0 && !reached.length ? (
            <Alert tone="warning" className="mt-4">{t("clinic.pricing.followUpOff")}</Alert>
          ) : reached.length ? (
            <p className="mt-4 text-[0.875rem]">
              <span className="text-text-2">{t("clinic.pricing.followUpApplies")}</span> <span className="font-semibold">{reached.map((s, i) => <span key={s.id}>{i ? ", " : ""}<CatalogName name={s.name} /> ({t("clinic.pricing.daysShort", { count: s.days })})</span>)}</span>
            </p>
          ) : (
            <Alert tone="warning" className="mt-4">{t("clinic.pricing.followUpNone")}</Alert>
          )}
        </CardBody>
      </Card>

      {periods.length ? (
        <Card>
          <CardHeader title={t("clinic.pricing.returnTitle")} description={t("clinic.pricing.returnHint")} />
          <CardBody>
            <Form action={returnDaysAction} className="space-y-4">
              {hidden}
              <fieldset disabled={!isOwner}>
                <legend className="sr-only">{t("clinic.pricing.returnTitle")}</legend>
                <ul className="divide-y divide-border rounded-[8px] border border-border">
                  {periods.map((s) => {
                    const usual = s.kind === "CONSULTATION" ? days : 0;
                    return (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
                        <label htmlFor={`days-${s.id}`} className="min-w-0 flex-1 break-words text-[0.9375rem] font-medium"><CatalogName name={s.name} /></label>
                        <span className="flex items-center gap-2 text-[0.875rem] text-text-2">
                          {(s.followUpDays ?? usual) > 0 ? <Badge tone="success">{t("clinic.pricing.returnFree")}</Badge> : <Badge tone="neutral">{t("clinic.pricing.returnPaid")}</Badge>}
                          <input id={`days-${s.id}`} name={`days_${s.id}`} inputMode="numeric" pattern="[0-9]{0,2}" autoComplete="off" defaultValue={s.followUpDays ?? ""} placeholder={String(usual)} className="h-10 w-16 rounded-[8px] border border-border-strong bg-surface px-3 text-center tabular-nums text-text focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)] disabled:bg-sunken" />
                          {t("clinic.pricing.dayUnit")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              {isOwner ? <SubmitButton variant="secondary">{t("common.save")}</SubmitButton> : <p className="text-[0.8125rem] text-text-2">{t("clinic.policy.ownerOnly")}</p>}
            </Form>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={t("clinic.pricing.benefitsTitle")} description={t("clinic.pricing.benefitsHint")} />
        <CardBody className="space-y-4">
          {benefits.length ? (
            <ul className="divide-y divide-border rounded-[8px] border border-border">
              {benefits.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0 font-medium">{b.name}</span>
                  <span className="flex items-center gap-2">
                    <Badge tone="accent">−{b.discountPercent}%</Badge>
                    {canManage ? (
                      <Form action={archiveBenefitAction}>
                        {hidden}
                        <input type="hidden" name="id" value={b.id} />
                        <SubmitButton variant="secondary" size="sm">
                          {t("clinic.pricing.archive")}
                        </SubmitButton>
                      </Form>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-[0.875rem] text-text-2">{t("clinic.pricing.noBenefits")}</p>
          )}
          {canManage ? (
            <Form action={benefitAction} className="grid gap-3 sm:grid-cols-[1fr_10rem_auto] sm:items-end">
              {hidden}
              <TextField name="name" label={t("clinic.pricing.benefitName")} placeholder={t("clinic.pricing.benefitExample")} />
              <TextField name="discountPercent" label={t("clinic.pricing.percent")} inputMode="numeric" placeholder="20" />
              <SubmitButton variant="secondary">{t("clinic.pricing.add")}</SubmitButton>
            </Form>
          ) : null}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title={t("clinic.pricing.packagesTitle")} description={t("clinic.pricing.packagesHint")} />
        <CardBody className="space-y-4">
          {packages.length ? (
            <ul className="divide-y divide-border rounded-[8px] border border-border">
              {packages.map((p) => {
                const full = p.items.reduce((s, i) => s + i.service.priceMinor, 0n);
                const cur = p.items[0]?.service.currency ?? ctx.tenant.currency;
                const price = full - (full * BigInt(p.discountPercent)) / 100n;
                return (
                  <li key={p.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="font-medium">{p.name}</p>
                      <p className="text-[0.8125rem] text-text-2">{p.items.map((i) => i.service.name).join(", ")}</p>
                      <p className="text-[0.8125rem]">
                        <span className="text-text-3 line-through">{money(full, cur)}</span> → <span className="font-semibold">{money(price, cur)}</span>
                      </p>
                    </div>
                    <span className="flex items-center gap-2">
                      <Badge tone="accent">−{p.discountPercent}%</Badge>
                      {canManage ? (
                        <Form action={archivePackageAction}>
                          {hidden}
                          <input type="hidden" name="id" value={p.id} />
                          <SubmitButton variant="secondary" size="sm">
                            {t("clinic.pricing.archive")}
                          </SubmitButton>
                        </Form>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-[0.875rem] text-text-2">{t("clinic.pricing.noPackages")}</p>
          )}
          {canManage && priced.length >= 2 ? (
            <Form action={packageAction} className="space-y-3">
              {hidden}
              <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
                <TextField name="name" label={t("clinic.pricing.packageName")} placeholder={t("clinic.pricing.packageExample")} />
                <TextField name="discountPercent" label={t("clinic.pricing.percent")} inputMode="numeric" placeholder="10" />
              </div>
              <CheckboxGroup name="serviceIds" label={t("clinic.pricing.packageServices")} options={priced.map((s) => ({ value: s.id, label: `${s.name} — ${money(s.priceMinor, s.currency)}` }))} />
              <SubmitButton variant="secondary">{t("clinic.pricing.addPackage")}</SubmitButton>
            </Form>
          ) : null}
        </CardBody>
      </Card>
    </div>
  );
}
