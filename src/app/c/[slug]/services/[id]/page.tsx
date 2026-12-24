import { CatalogName } from "@/components/catalog-name";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ServiceFields } from "@/components/service-form";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { ButtonLink, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { serviceConsumables } from "@/server/inventory/consumables";
import { consumableAction } from "../../../../structure-actions";
import { getService, listDepartments } from "@/server/clinic/resources";
import { serviceArchiveAction, updateServiceAction } from "../../../../workspace-actions";

export default async function EditServicePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug, "services.manage");
  const [t, service, departments, used] = await Promise.all([getTranslations(), getService(ctx, id), listDepartments(ctx), serviceConsumables(ctx, id)]);
  if (!service) notFound();

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        eyebrow={t("clinic.services.title")}
        title=<CatalogName name={service.name} />
        description={<span className="font-mono">{service.code}</span>}
        action={<ButtonLink href={`/c/${ctx.tenant.slug}/services`} variant="secondary">{t("clinic.services.back")}</ButtonLink>}
      />
      <Card>
        <CardBody>
          <Form action={updateServiceAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <input type="hidden" name="id" value={service.id} />
            <ServiceFields departments={departments} initial={service} />
            <div className="flex justify-end">
              <SubmitButton>{t("common.save")}</SubmitButton>
            </div>
          </Form>
        </CardBody>
      </Card>
      {used ? (
        <Card className="mt-6">
          <CardHeader title={t("consumables.title")} description={t("consumables.hint")} />
          <CardBody className="space-y-5">
            {used.rows.length ? (
              <ul className="divide-y divide-border rounded-[var(--radius-control)] border border-border">
                {used.rows.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-[0.875rem]">
                    <span className="min-w-0 break-words font-medium">{[r.item.name, r.item.strength].filter(Boolean).join(" ")}</span>
                    <span className="flex items-center gap-3">
                      <span className="tabular-nums">{r.quantity} {t(`inventoryUnit.${r.item.unit}` as never)}</span>
                      <Form action={consumableAction} className="space-y-0">
                        <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                        <input type="hidden" name="serviceId" value={service.id} />
                        <input type="hidden" name="op" value="remove" />
                        <input type="hidden" name="id" value={r.id} />
                        <SubmitButton variant="secondary" size="sm">{t("consumables.remove")}</SubmitButton>
                      </Form>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {used.items.length ? (
              <Form action={consumableAction}>
                <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                <input type="hidden" name="serviceId" value={service.id} />
                <div className="grid gap-4 sm:grid-cols-2">
                  <SelectField name="itemId" label={t("consumables.item")} options={[{ value: "", label: "—" }, ...used.items.map((i) => ({ value: i.id, label: `${[i.name, i.strength].filter(Boolean).join(" ")} (${t(`inventoryUnit.${i.unit}` as never)})` }))]} />
                  <TextField name="quantity" label={t("consumables.quantity")} inputMode="numeric" defaultValue="1" autoComplete="off" required />
                </div>
                <SubmitButton variant="secondary">{t("consumables.add")}</SubmitButton>
              </Form>
            ) : (
              <p className="text-[0.875rem] text-text-2">{t("consumables.noItems")}</p>
            )}
          </CardBody>
        </Card>
      ) : null}
      <Form action={serviceArchiveAction} className="mt-6">
        <input type="hidden" name="$slug" value={ctx.tenant.slug} />
        <input type="hidden" name="id" value={service.id} />
        <input type="hidden" name="archived" value={service.archivedAt ? "false" : "true"} />
        <SubmitButton variant="secondary">{service.archivedAt ? t("clinic.services.restore") : t("clinic.services.archive")}</SubmitButton>
      </Form>
    </div>
  );
}
