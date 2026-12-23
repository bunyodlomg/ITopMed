import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { patientName } from "@/components/patients";
import { Form, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHeader, DescriptionList, PageHeader } from "@/components/ui/primitives";
import { explainCode } from "@/server/auth/explain";
import { requireClinic } from "@/server/auth/guards";
import { requestMeta } from "@/server/http";
import { DISCHARGE_OUTCOMES, getAdmission, orderableStock, wardBoard } from "@/server/inpatient/inpatient";
import { ageOn } from "@/server/patients/overview";
import { stayAction } from "../../../../inpatient-actions";

/** One stay: today's medicines, rounds, orders, the bed and its days, moving and discharge. */
export default async function AdmissionPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("inpatient.manage") && !ctx.permissions.has("inpatient.care")) explainCode(ctx.tenant.slug, "errors.noPermission", "inpatient.manage");
  const a = await getAdmission(ctx, id, await requestMeta());
  if (!a) notFound();
  const [t, format, money, board] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), a.dischargedAt ? null : wardBoard(ctx)]);
  const care = ctx.permissions.has("inpatient.care");
  const manage = ctx.permissions.has("inpatient.manage");
  const orders = care && (ctx.permissions.has("prescriptions.write") || ctx.permissions.has("emr.write"));
  const open = !a.dischargedAt;
  const shelf = open && orders ? await orderableStock(ctx, a.branchId) : [];
  const units = (n: number, unit: string) => `${n} ${t(`inventoryUnit.${unit}` as never)}`;
  const at = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.tenant.timezone });
  const freeBeds = (board?.wards ?? []).filter((w) => w.branchId === a.branchId).flatMap((w) => w.beds.filter((b) => !b.stay && b.state === "READY").map((b) => ({ value: b.id, label: `${w.name} — ${t("inpatient.bedN", { name: b.name })}` })));
  const unbilled = a.stays.reduce((s, x) => s + x.unbilled, 0);
  const now = a.stays.at(-1);
  const hidden = (op: string, extra: Record<string, string> = {}) => (
    <>
      <input type="hidden" name="$slug" value={ctx.tenant.slug} />
      <input type="hidden" name="admissionId" value={a.id} />
      <input type="hidden" name="op" value={op} />
      {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
    </>
  );
  const dose = (o: (typeof a.orders)[number], time: string, status: "GIVEN" | "REFUSED") => {
    // The count says there is not enough: the dose can still be recorded, without touching the stock.
    const short = status === "GIVEN" && o.stock !== null && o.stock.left < o.stock.quantity;
    return (
      <Form action={stayAction} className="space-y-2">
        {hidden("dose", { orderId: o.id, dueOn: a.today, dueTime: time, status, stock: short ? "skip" : "" })}
        <SubmitButton size="sm" variant={status === "GIVEN" ? "primary" : "secondary"}>{short ? t("inpatient.givenNoStock") : t(`status.${status}` as never)}</SubmitButton>
      </Form>
    );
  };

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader
        eyebrow={`${t("inpatient.title")} · ${a.patient.mrn}`}
        title={patientName(a.patient)}
        description={`${t("clinic.desk.age", { age: ageOn(a.patient.birthDate, a.today) })} · ${now ? `${now.ward}, ${t("inpatient.bedN", { name: now.bed })}` : ""} · ${t("inpatient.dayN", { day: a.day })}`}
        action={ctx.permissions.has("patients.read") ? <ButtonLink href={`/c/${ctx.tenant.slug}/patients/${a.patient.id}`} variant="secondary">{t("inpatient.patientCard")}</ButtonLink> : undefined}
      />
      {a.dischargedAt ? (
        <Alert tone="success" title={t("inpatient.dischargedOn", { date: at(a.dischargedAt) })}>
          {t(`inpatient.outcome.${a.outcome}` as never)}
          {a.summary ? <span className="mt-1 block whitespace-pre-wrap">{a.summary}</span> : null}
        </Alert>
      ) : null}
      {!open && manage && unbilled > 0 && ctx.modules.has("billing") ? <Alert tone="warning">{t("inpatient.dischargedNotBilled")}</Alert> : null}

      {care ? (
        <Card>
          <CardHeader title={t("inpatient.orders")} description={open ? t("inpatient.ordersHint") : undefined} />
          <CardBody className="space-y-4">
            {a.orders.length === 0 ? <p className="text-[0.875rem] text-text-2">{t("inpatient.noOrders")}</p> : null}
            <ul className="divide-y divide-border">
              {a.orders.map((o) => (
                <li key={o.id} className="space-y-3 py-4 first:pt-0">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="break-words font-semibold">{o.medicine} — {o.dose}</p>
                      <p className="text-[0.8125rem] text-text-2">
                        {o.times.length ? o.times.join(", ") : t("inpatient.asNeeded")}
                        {o.endsOn ? ` · ${t("inpatient.until", { date: format.dateTime(o.endsOn, { dateStyle: "medium", timeZone: "UTC" }) })}` : ""}
                        {o.note ? ` · ${o.note}` : ""}
                      </p>
                      {o.running && o.stock ? (
                        <p className={o.stock.left < o.stock.quantity ? "text-[0.8125rem] font-semibold text-danger" : "text-[0.8125rem] text-text-2"}>
                          {t("inpatient.stockLine", { take: units(o.stock.quantity, o.stock.unit), left: units(o.stock.left, o.stock.unit) })}
                        </p>
                      ) : null}
                    </div>
                    {o.running && orders ? (
                      <Form action={stayAction} className="space-y-2">
                        {hidden("stop", { orderId: o.id })}
                        <SubmitButton size="sm" variant="secondary">{t("inpatient.stop")}</SubmitButton>
                      </Form>
                    ) : !o.running ? <Badge>{t("inpatient.stopped")}</Badge> : null}
                  </div>
                  {o.running ? (
                    <ul className="flex flex-wrap gap-3">
                      {o.today.map((x) => (
                        <li key={x.time} className="flex flex-wrap items-center gap-2 rounded-[var(--radius-tile)] border border-border bg-surface-2 px-3 py-2">
                          <span className="font-semibold tabular-nums">{x.time}</span>
                          {x.done ? <Badge tone={x.done.status === "GIVEN" ? "success" : "warning"}>{t(`status.${x.done.status}` as never)}</Badge> : <>{dose(o, x.time, "GIVEN")}{dose(o, x.time, "REFUSED")}</>}
                        </li>
                      ))}
                      {o.times.length === 0 ? <li>{dose(o, "", "GIVEN")}</li> : null}
                    </ul>
                  ) : null}
                  {o.doses.length ? (
                    <details className="text-[0.8125rem] text-text-2">
                      <summary className="min-h-6 cursor-pointer">{t("inpatient.doseLog", { count: o.doses.length })}</summary>
                      <ul className="mt-2 space-y-1">
                        {o.doses.map((d) => (
                          <li key={d.id}>{at(d.recordedAt)}{d.dueTime ? ` (${d.dueTime})` : ""} — {t(`status.${d.status}` as never)}{d.stockTaken && o.item ? ` (${t("inpatient.stockTaken", { count: units(d.stockTaken, o.item.unit) })})` : ""}{d.by ? `, ${d.by}` : ""}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
            {open && orders ? (
              <Form action={stayAction} className="space-y-4 border-t border-border pt-5">
                {hidden("order")}
                {shelf.length ? (
                  <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
                    <SelectField name="itemId" label={t("inpatient.stockItem")} hint={t("inpatient.stockItemHint")} options={[{ value: "", label: t("inpatient.stockNone") }, ...shelf.map((i) => ({ value: i.id, label: `${[i.name, i.strength].filter(Boolean).join(" ")} (${units(i.left, i.unit)})` }))]} />
                    <TextField name="itemQuantity" label={t("inpatient.stockPerDose")} inputMode="numeric" placeholder="1" />
                  </div>
                ) : null}
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <TextField name="medicine" label={t("inpatient.medicine")} hint={shelf.length ? t("inpatient.medicineFromStock") : undefined} autoComplete="off" required={!shelf.length} />
                  <TextField name="dose" label={t("inpatient.doseLabel")} autoComplete="off" required />
                  <TextField name="times" label={t("inpatient.times")} hint={t("inpatient.timesHint")} placeholder="08:00 14:00 20:00" autoComplete="off" />
                  <TextField name="days" label={t("inpatient.daysCount")} inputMode="numeric" optionalLabel={t("common.optional")} />
                </div>
                <TextField name="note" label={t("inpatient.note")} autoComplete="off" optionalLabel={t("common.optional")} />
                <SubmitButton>{t("inpatient.addOrder")}</SubmitButton>
              </Form>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      {care ? (
        <Card>
          <CardHeader title={t("inpatient.rounds")} description={a.reason ? `${t("inpatient.reason")}: ${a.reason}` : undefined} />
          <CardBody className="space-y-5">
            {open ? (
              <Form action={stayAction}>
                {hidden("round")}
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                  <TextField name="temperature" label={t("inpatient.temperature")} inputMode="decimal" />
                  <TextField name="systolic" label={t("inpatient.systolic")} inputMode="numeric" />
                  <TextField name="diastolic" label={t("inpatient.diastolic")} inputMode="numeric" />
                  <TextField name="pulse" label={t("inpatient.pulse")} inputMode="numeric" />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextAreaField name="text" label={t("inpatient.roundText")} rows={3} />
                  <TextAreaField name="plan" label={t("inpatient.plan")} rows={3} />
                </div>
                <SubmitButton>{t("inpatient.addRound")}</SubmitButton>
              </Form>
            ) : null}
            {a.rounds.length === 0 ? <p className="text-[0.875rem] text-text-2">{t("inpatient.noRounds")}</p> : null}
            <ol className="divide-y divide-border">
              {a.rounds.map((r) => (
                <li key={r.id} className="space-y-1 py-3 text-[0.875rem]">
                  <p className="text-[0.78125rem] text-text-3">{at(r.createdAt)}{r.author ? ` · ${r.author}` : ""}</p>
                  <p className="tabular-nums">
                    {[r.temperature ? `${r.temperature} °C` : null, r.systolic || r.diastolic ? `${r.systolic ?? "—"}/${r.diastolic ?? "—"}` : null, r.pulse ? `${t("inpatient.pulse")} ${r.pulse}` : null].filter(Boolean).join(" · ")}
                  </p>
                  {r.text ? <p className="whitespace-pre-wrap break-words">{r.text}</p> : null}
                  {r.plan ? <p className="whitespace-pre-wrap break-words text-text-2">{t("inpatient.plan")}: {r.plan}</p> : null}
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title={t("inpatient.bedDays")} description={t("inpatient.bedDaysHint")} />
        <CardBody className="space-y-5">
          <DescriptionList items={[{ label: t("inpatient.admittedAt"), value: at(a.admittedAt) }, { label: t("inpatient.doctor"), value: a.doctor ?? "—" }]} />
          <ul className="divide-y divide-border text-[0.875rem]">
            {a.stays.map((s) => (
              <li key={s.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                <span className="min-w-0 break-words">{s.ward}, {t("inpatient.bedN", { name: s.bed })} · {at(s.startedAt)}{s.endedAt ? ` – ${at(s.endedAt)}` : ""}</span>
                <span className="text-text-2">{s.price ? `${money(s.price.priceMinor, s.price.currency)} · ${t("inpatient.billedDays", { billed: s.billedDays, left: s.unbilled })}` : t("inpatient.notBilled")}</span>
              </li>
            ))}
          </ul>
          {manage && unbilled > 0 && ctx.modules.has("billing") ? (
            <Form action={stayAction}>
              {hidden("bill")}
              <SubmitButton variant="secondary">{t("inpatient.billNow", { days: unbilled })}</SubmitButton>
            </Form>
          ) : null}
        </CardBody>
      </Card>

      {manage && open ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card>
            <CardHeader title={t("inpatient.moveTitle")} />
            <CardBody>
              {freeBeds.length === 0 ? (
                <p className="text-[0.875rem] text-text-2">{t("inpatient.noFreeBeds")}</p>
              ) : (
                <Form action={stayAction}>
                  {hidden("move")}
                  <SelectField name="bedId" label={t("inpatient.newBed")} options={freeBeds} />
                  <SubmitButton variant="secondary">{t("inpatient.move")}</SubmitButton>
                </Form>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("inpatient.dischargeTitle")} description={t("inpatient.dischargeHint")} />
            <CardBody>
              <Form action={stayAction}>
                {hidden("discharge")}
                <SelectField name="outcome" label={t("inpatient.outcomeLabel")} options={[{ value: "", label: "—" }, ...DISCHARGE_OUTCOMES.map((o) => ({ value: o, label: t(`inpatient.outcome.${o}` as never) }))]} />
                {care ? <TextAreaField name="summary" label={t("inpatient.summary")} rows={4} optionalLabel={t("common.optional")} /> : null}
                <SubmitButton>{t("inpatient.discharge")}</SubmitButton>
              </Form>
            </CardBody>
          </Card>
        </div>
      ) : null}
    </div>
  );
}
