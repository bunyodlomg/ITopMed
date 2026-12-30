import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Form, SelectField, SubmitButton } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, STATUS_TONE, Table, Td, Th, buttonClass } from "@/components/ui/primitives";
import { requirePlatform } from "@/server/auth/guards";
import { getNetwork } from "@/server/platform/networks";
import { tenantNetworkAction } from "../../../actions";

export default async function NetworkPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const p = await requirePlatform("networks.manage");
  const { id } = await params;
  const sp = await searchParams;
  const [data, t, format] = await Promise.all([getNetwork(p, id), getTranslations(), getFormatter()]);
  if (!data) notFound();
  const { network, unassigned } = data;

  return (
    <>
      <PageHeader
        eyebrow={t("admin.networks.title")}
        title={network.name}
        description={t("admin.networks.detailHint")}
        action={<ButtonLink href={`/admin/clinics/new?network=${network.id}`}>{t("admin.networks.newClinic")}</ButtonLink>}
      />
      {sp.created ? (
        <div className="mb-6">
          <Alert tone="success">{t("admin.networks.created")}</Alert>
        </div>
      ) : null}

      <div>
        <div className="space-y-6">
          <Card>
            <CardHeader title={t("admin.networks.clinics")} />
            {network.tenants.length === 0 ? (
              <EmptyState title={t("admin.networks.noClinics")} />
            ) : (
              <Table caption={t("admin.networks.clinics")}>
                <thead>
                  <tr>
                    <Th>{t("admin.networks.clinic")}</Th>
                    <Th>{t("admin.clinicNew.sectionType")}</Th>
                    <Th>{t("admin.clinics.colStatus")}</Th>
                    <Th className="text-right">{t("admin.clinicDetail.people")}</Th>
                    <Th>
                      <span className="sr-only">{t("admin.networks.removeClinic")}</span>
                    </Th>
                  </tr>
                </thead>
                <tbody>
                  {network.tenants.map((c) => (
                    <tr key={c.id}>
                      <Td>
                        <Link href={`/admin/clinics/${c.id}`} className="font-medium text-accent hover:underline">
                          {c.name}
                        </Link>
                        <span className="block font-mono text-[0.75rem] text-text-3">{c.slug}</span>
                      </Td>
                      <Td label={t("admin.clinicNew.sectionType")}>{t(`practiceType.${c.practiceType}.name`)}</Td>
                      <Td label={t("admin.clinics.colStatus")}>
                        <Badge tone={STATUS_TONE[c.status]}>{t(`status.${c.status}`)}</Badge>
                      </Td>
                      <Td className="text-right tabular-nums" label={t("admin.clinicDetail.people")}>
                        {format.number(c._count.memberships)}
                      </Td>
                      <Td>
                        <Form action={tenantNetworkAction}>
                          <input type="hidden" name="networkId" value={network.id} />
                          <input type="hidden" name="tenantId" value={c.id} />
                          <button name="op" value="remove" className={buttonClass("ghost", "sm")}>
                            {t("admin.networks.removeClinic")}
                          </button>
                        </Form>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            {unassigned.length > 0 ? (
              <CardBody className="border-t border-border">
                <Form action={tenantNetworkAction}>
                  <input type="hidden" name="networkId" value={network.id} />
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="min-w-0 flex-1 sm:max-w-sm">
                      <SelectField name="tenantId" label={t("admin.networks.addClinic")} options={unassigned.map((u) => ({ value: u.id, label: u.name }))} />
                    </div>
                    <SubmitButton variant="secondary">{t("admin.networks.add")}</SubmitButton>
                  </div>
                </Form>
              </CardBody>
            ) : null}
          </Card>
        </div>
      </div>
    </>
  );
}
