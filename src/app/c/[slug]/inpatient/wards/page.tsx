import { getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { Badge, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { inpatientSetup } from "@/server/inpatient/inpatient";
import { wardAction } from "../../../../inpatient-actions";

/** Wards and beds of the clinic; the price of a day comes from the price list. */
export default async function WardsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "inpatient.manage");
  const [t, money, { wards, branches, services }] = await Promise.all([getTranslations(), moneyFormatter(), inpatientSetup(ctx)]);
  const priceOptions = [{ value: "", label: t("inpatient.notBilled") }, ...services.map((s) => ({ value: s.id, label: `${s.name} — ${money(s.priceMinor, s.currency)}` }))];
  const hidden = <input type="hidden" name="$slug" value={ctx.tenant.slug} />;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader eyebrow={t("inpatient.title")} title={t("inpatient.setup")} description={t("inpatient.setupHint")} />
      {wards.map((w) => (
        <Card key={w.id}>
          <CardHeader title={w.name} description={w.branch.name} />
          <CardBody className="space-y-5">
            <Form action={wardAction}>
              {hidden}
              <input type="hidden" name="wardId" value={w.id} />
              <input type="hidden" name="branchId" value={w.branchId} />
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField name="name" label={t("inpatient.wardName")} defaultValue={w.name} required />
                <SelectField name="serviceId" label={t("inpatient.dayPrice")} options={priceOptions} defaultValue={w.service?.id ?? ""} />
              </div>
              <SubmitButton variant="secondary">{t("common.save")}</SubmitButton>
            </Form>
            <ul className="grid gap-3 sm:grid-cols-2">
              {w.beds.map((b) => (
                <li key={b.id} className="min-w-0 rounded-[var(--radius-tile)] border border-border p-3">
                  <p className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[0.875rem] font-medium">
                    {t("inpatient.bedN", { name: b.name })}
                    {b.stay ? <Badge tone="accent">{t("inpatient.taken")}</Badge> : null}
                  </p>
                  {b.stay ? null : (
                    <Form action={wardAction} className="space-y-2">
                      {hidden}
                      <input type="hidden" name="op" value="bed" />
                      <input type="hidden" name="bedId" value={b.id} />
                      <SelectField name="state" label={t("inpatient.bedState")} defaultValue={b.state} options={(["READY", "CLEANING", "REPAIR", "ARCHIVE"] as const).map((s) => ({ value: s, label: t(`inpatient.state.${s}` as never) }))} />
                      <SubmitButton size="sm" variant="secondary">{t("common.save")}</SubmitButton>
                    </Form>
                  )}
                </li>
              ))}
            </ul>
            <Form action={wardAction}>
              {hidden}
              <input type="hidden" name="op" value="beds" />
              <input type="hidden" name="wardId" value={w.id} />
              <TextField name="count" label={t("inpatient.addBedsCount")} inputMode="numeric" defaultValue="1" className="max-w-56" />
              <SubmitButton variant="secondary">{t("inpatient.addBeds")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      ))}
      <Card>
        <CardHeader title={t("inpatient.addWard")} />
        <CardBody>
          <Form action={wardAction}>
            {hidden}
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField name="name" label={t("inpatient.wardName")} required />
              <SelectField name="branchId" label={t("inpatient.branch")} options={branches.map((b) => ({ value: b.id, label: b.name }))} />
              <SelectField name="serviceId" label={t("inpatient.dayPrice")} hint={t("inpatient.dayPriceHint")} options={priceOptions} />
            </div>
            <SubmitButton>{t("inpatient.addWard")}</SubmitButton>
          </Form>
        </CardBody>
      </Card>
    </div>
  );
}
