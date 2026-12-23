import { Stethoscope } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { CatalogName } from "@/components/catalog-name";
import { moneyFormatter } from "@/components/money";
import { patientName } from "@/components/patients";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardHeader, EmptyState, PageHeader } from "@/components/ui/primitives";
import { referOptions, referralsOf } from "@/server/appointments/refer";
import { explain } from "@/server/auth/explain";
import { requireClinic } from "@/server/auth/guards";
import { referAction } from "../../../../../queue-actions";

/** During a visit: put the patient into another doctor's queue of today. */
export default async function ReferPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug, "emr.write");
  const { patient, doctors } = await referOptions(ctx, id).catch((e) => {
    explain(slug, e);
    throw e;
  });
  const [t, money, sent] = await Promise.all([getTranslations(), moneyFormatter(), referralsOf(ctx, id)]);

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader
        eyebrow={`${patientName(patient)} · ${patient.mrn}`}
        title={t("refer.title")}
        description={t("refer.subtitle")}
        action={<ButtonLink href={`/c/${ctx.tenant.slug}/encounters/${id}`} variant="secondary">{t("refer.back")}</ButtonLink>}
      />
      {sent.map((r) => (
        <Alert key={r.id} tone="success">{t("refer.sentTo", { doctor: r.doctor, number: r.queueNumber ?? "—" })}</Alert>
      ))}
      <Card>
        <CardHeader title={t("refer.doctors")} description={t("refer.hint")} />
        {doctors.length === 0 ? (
          <EmptyState icon={<Stethoscope className="size-6" />} title={t("refer.none")} />
        ) : (
          <ul className="divide-y divide-border">
            {doctors.map((d) => (
              <li key={d.id} className="space-y-3 px-4 py-4 sm:px-6">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="break-words font-semibold">{d.name}</p>
                    <p className="text-[0.8125rem] text-text-2">{[t(`specialties.${d.specialty}` as never), d.cabinet].filter(Boolean).join(" · ")}</p>
                  </div>
                  <Badge tone={d.waiting ? "warning" : "success"}>{d.waiting ? t("refer.waiting", { count: d.waiting }) : t("refer.free")}</Badge>
                </div>
                <Form action={referAction} className="space-y-2">
                  <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                  <input type="hidden" name="encounterId" value={id} />
                  {d.services.length ? (
                    <fieldset className="grid gap-2">
                      <legend className="mb-1 text-[0.8125rem] text-text-2">{t("refer.service")}</legend>
                      {[...d.services.map((x) => ({ value: `${d.id}:${x.id}`, label: <><CatalogName name={x.name} /> · {money(x.priceMinor, x.currency)}</> })), { value: d.id, label: t("refer.noService") }].map((o, i) => (
                        <label key={o.value} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 py-2 text-[0.875rem] has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                          <input type="radio" name="target" value={o.value} defaultChecked={i === 0} className="size-4 shrink-0 accent-[var(--accent)]" />
                          <span className="min-w-0 break-words">{o.label}</span>
                        </label>
                      ))}
                    </fieldset>
                  ) : (
                    <input type="hidden" name="target" value={d.id} />
                  )}
                  <SubmitButton size="sm">{t("refer.send")}</SubmitButton>
                </Form>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
