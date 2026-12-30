import { BedDouble, Settings2 } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { patientName } from "@/components/patients";
import { Form, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/ui/form";
import { Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, Stat, Table, Td, Th } from "@/components/ui/primitives";
import { explainCode } from "@/server/auth/explain";
import { requireClinic } from "@/server/auth/guards";
import { mrnOf } from "@/server/patients/patients";
import { inpatientDoctors, recentDischarges, wardBoard } from "@/server/inpatient/inpatient";
import { admitAction, wardAction } from "../../../inpatient-actions";

/** Inpatient board: every ward with its beds, who lies there and since when; admitting a patient. */
export default async function InpatientPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ patient?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("inpatient.manage") && !ctx.permissions.has("inpatient.care")) explainCode(ctx.tenant.slug, "errors.noPermission", "inpatient.manage");
  const [t, format, sp, board, doctors, left] = await Promise.all([getTranslations(), getFormatter(), searchParams, wardBoard(ctx), inpatientDoctors(ctx), recentDischarges(ctx)]);
  const mrn = await mrnOf(ctx, sp.patient);
  const base = `/c/${ctx.tenant.slug}/inpatient`;
  const manage = ctx.permissions.has("inpatient.manage");
  const many = new Set(board.wards.map((w) => w.branchId)).size > 1;
  const wardName = (w: (typeof board.wards)[number]) => (many ? `${w.branch.name} · ${w.name}` : w.name);
  const freeBeds = board.wards.flatMap((w) => w.beds.filter((b) => !b.stay && b.state === "READY").map((b) => ({ value: b.id, label: `${wardName(w)} — ${t("inpatient.bedN", { name: b.name })}` })));
  const day = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeZone: ctx.tenant.timezone });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("inpatient.title")}
        description={t("inpatient.subtitle")}
        action={
          manage ? (
            <ButtonLink href={`${base}/wards`} variant="secondary">
              <Settings2 aria-hidden className="size-4" />
              {t("inpatient.setup")}
            </ButtonLink>
          ) : undefined
        }
      />
      {board.wards.length === 0 ? (
        <Card>
          <EmptyState icon={<BedDouble className="size-6" />} title={t("inpatient.noWards")} description={t("inpatient.noWardsHint")} action={manage ? <ButtonLink href={`${base}/wards`}>{t("inpatient.setup")}</ButtonLink> : undefined} />
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-3">
            <Stat label={t("inpatient.taken")} value={board.taken} />
            <Stat label={t("inpatient.free")} value={board.free} />
            <Stat label={t("inpatient.occupancy")} value={board.total ? `${Math.round((board.taken / board.total) * 100)}%` : "—"} />
          </div>
          {board.wards.map((w) => (
            <Card key={w.id}>
              <CardHeader title={wardName(w)} description={t("inpatient.takenOf", { taken: w.beds.filter((b) => b.stay).length, total: w.beds.length })} />
              <CardBody>
                {w.beds.length === 0 ? <p className="text-[0.875rem] text-text-2">{t("inpatient.noBeds")}</p> : null}
                <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {w.beds.map((b) => (
                    <li key={b.id} className="min-w-0 rounded-[var(--radius-tile)] border border-border bg-surface-2 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[0.8125rem] font-medium text-text-2">{t("inpatient.bedN", { name: b.name })}</span>
                        <Badge tone={b.stay ? "accent" : b.state === "READY" ? "success" : "warning"}>{b.stay ? t("inpatient.dayN", { day: b.stay.day }) : t(`inpatient.state.${b.state}` as never)}</Badge>
                      </div>
                      {b.stay ? (
                        <Link href={`${base}/${b.stay.admissionId}`} className="mt-2 flex min-h-11 flex-col justify-center break-words text-[0.9375rem] font-semibold hover:text-accent">
                          {patientName(b.stay.patient)}
                          <span className="text-[0.78125rem] font-normal text-text-3">{b.stay.patient.mrn}</span>
                        </Link>
                      ) : manage && b.state !== "READY" ? (
                        <Form action={wardAction} className="mt-2 space-y-2">
                          <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                          <input type="hidden" name="op" value="bed" />
                          <input type="hidden" name="bedId" value={b.id} />
                          <input type="hidden" name="state" value="READY" />
                          <SubmitButton size="sm" variant="secondary">{t("inpatient.makeReady")}</SubmitButton>
                        </Form>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          ))}
          {manage ? (
            <Card id="admit">
              <CardHeader title={t("inpatient.admitTitle")} description={t("inpatient.admitHint")} />
              <CardBody>
                {freeBeds.length === 0 ? (
                  <p className="text-[0.875rem] text-text-2">{t("inpatient.noFreeBeds")}</p>
                ) : (
                  <Form action={admitAction}>
                    <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                    <div className="grid gap-4 sm:grid-cols-3">
                      <TextField name="mrn" label={t("inpatient.mrn")} hint={t("inpatient.mrnHint")} defaultValue={mrn} autoComplete="off" required />
                      <SelectField name="bedId" label={t("inpatient.bed")} options={freeBeds} />
                      <SelectField name="doctorProfileId" label={t("inpatient.doctor")} options={[{ value: "", label: "—" }, ...doctors.map((d) => ({ value: d.id, label: d.name }))]} />
                    </div>
                    {ctx.permissions.has("inpatient.care") ? <TextAreaField name="reason" label={t("inpatient.reason")} rows={2} optionalLabel={t("common.optional")} /> : null}
                    <SubmitButton>{t("inpatient.admit")}</SubmitButton>
                  </Form>
                )}
              </CardBody>
            </Card>
          ) : null}
        </>
      )}
      {left.length ? (
        <Card className="overflow-hidden">
          <CardHeader title={t("inpatient.leftTitle")} />
          <Table caption={t("inpatient.leftTitle")}>
            <thead>
              <tr>
                <Th>{t("inpatient.patient")}</Th>
                <Th>{t("inpatient.admittedAt")}</Th>
                <Th>{t("inpatient.dischargedAt")}</Th>
              </tr>
            </thead>
            <tbody>
              {left.map((a) => (
                <tr key={a.id}>
                  <Td>
                    <Link href={`${base}/${a.id}`} className="font-medium hover:text-accent">{patientName(a.patient)}</Link>
                    <p className="text-[0.78125rem] text-text-3">{a.patient.mrn}</p>
                  </Td>
                  <Td label={t("inpatient.admittedAt")}>{day(a.admittedAt)}</Td>
                  <Td label={t("inpatient.dischargedAt")}>{day(a.dischargedAt!)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
    </div>
  );
}
