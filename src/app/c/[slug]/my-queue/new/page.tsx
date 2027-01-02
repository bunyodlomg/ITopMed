import { ArrowLeft, Stethoscope } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { DuplicateConfirm } from "@/components/duplicate-confirm";
import { KnownPatients, PickedByItself } from "@/components/known-patients";
import { PatientPicker, formatBirthDate, patientName } from "@/components/patients";
import { ServicePicker } from "@/components/service-picker";
import { SexChoice } from "@/components/sex-choice";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { Alert, ButtonLink, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { FreeVisitCard } from "@/components/free-visit";
import { freeUntilOf } from "@/lib/free-until";
import { followUpStatus, freeVisitsOf, priceRulesFor, seesFreeVisits } from "@/server/billing/rules";
import { getMyDoctorProfileId } from "@/server/clinic/doctors";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { ageOn, patientVisitSummaries } from "@/server/patients/overview";
import { searchPatients } from "@/server/patients/patients";
import { servicesBilledToday, todayMoney } from "@/server/reception/desk";
import { intakeBranches } from "@/server/reception/doctor-intake";
import { todayIn } from "@/server/scheduling/time";
import { doctorIntakeAction } from "../../../../desk-actions";

/**
 * The doctor receives a patient who came in past the desk: find or register, tick the
 * services, and the visit (or the echo's own form) opens. The cashier takes the money after.
 */
export default async function DoctorIntakePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; patient?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "emr.write");
  const [t, format, sp, profileId, money] = await Promise.all([getTranslations(), getFormatter(), searchParams, getMyDoctorProfileId(ctx), moneyFormatter()]);
  const base = `/c/${ctx.tenant.slug}`;
  const here = `${base}/my-queue/new`;
  const tz = ctx.tenant.timezone;
  const back = (
    <ButtonLink href={`${base}/my-queue`} variant="secondary">
      <ArrowLeft aria-hidden className="size-4" /> {t("clinic.visit.myQueue")}
    </ButtonLink>
  );
  if (!profileId)
    return (
      <div className="mx-auto w-full max-w-3xl space-y-5">
        <PageHeader title={t("clinic.visit.intake.title")} action={back} />
        <Alert tone="neutral">{t("clinic.mySchedule.noProfile")}</Alert>
      </div>
    );

  const chosen =
    sp.patient && /^[0-9a-f-]{36}$/.test(sp.patient)
      ? await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) =>
          tx.patient.findFirst({ where: { id: sp.patient, tenantId: ctx.tenant.id, status: "ACTIVE" }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true, phone: true } }),
        )
      : null;
  const results = !chosen && sp.q ? await searchPatients(ctx, sp.q) : null;
  const canBill = (ctx.permissions.has("billing.charge") || ctx.permissions.has("billing.invoice")) && (ctx.permissions.has("services.read") || ctx.permissions.has("services.manage"));
  const [branches, services, rules, visits, followUp, freeVisits, billed, sums] = await Promise.all([
    intakeBranches(ctx),
    canBill ? listServices(ctx) : Promise.resolve([]),
    canBill ? priceRulesFor(ctx, chosen?.id ?? null) : Promise.resolve(undefined),
    patientVisitSummaries(ctx, [...(results ?? []).map((r) => r.id), ...(chosen ? [chosen.id] : [])]),
    chosen && seesFreeVisits(ctx) ? followUpStatus(ctx, chosen.id) : Promise.resolve(null),
    freeVisitsOf(ctx, (results ?? []).map((r) => r.id)),
    chosen && canBill ? servicesBilledToday(ctx, chosen.id) : Promise.resolve(new Set<string>()),
    chosen ? todayMoney(ctx, [chosen.id]) : Promise.resolve(null),
  ]);
  const free = await freeUntilOf(followUp);
  const priced = services
    .filter((s) => s.priceMinor > 0n)
    .map((s) => ({ id: s.id, name: s.name, priceMinor: s.priceMinor.toString(), currency: s.currency, freeUntil: free.get(s.id), consultation: s.kind === "CONSULTATION" }));
  const already = priced.filter((s) => billed.has(s.id));
  const owes = chosen ? (sums?.debt.get(chosen.id) ?? 0n) : 0n;
  const last = chosen ? visits.get(chosen.id)?.last : null;
  const papers = chosen ? visits.get(chosen.id)?.papers : null;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-5">
      <PageHeader title={t("clinic.visit.intake.title")} description={t("clinic.visit.intake.hint")} action={back} />
      {!chosen ? (
        <Card>
          <CardBody>
            <PatientPicker results={results} q={sp.q ?? ""} keep={{}} baseHref={here} visits={visits} free={freeVisits} timeZone={tz} />
          </CardBody>
        </Card>
      ) : null}
      {/* A new key per patient: nothing typed for one stays for the next. */}
      <Form key={chosen?.id ?? "new"} action={doctorIntakeAction} className="space-y-5">
        <input type="hidden" name="$slug" value={ctx.tenant.slug} />
        <Card>
          <CardHeader title={chosen ? patientName(chosen) : t("clinic.desk.orNew")} action={chosen ? <ButtonLink href={here} variant="ghost" size="sm">{t("clinic.desk.otherPatient")}</ButtonLink> : undefined} />
          <CardBody className="space-y-4">
            {chosen ? (
              <div className="space-y-1 text-[0.875rem] text-text-2">
                <input type="hidden" name="patientId" value={chosen.id} />
                <PickedByItself patientId={chosen.id} backHref={here} />
                <p>
                  {chosen.mrn} · {t("clinic.desk.age", { age: ageOn(chosen.birthDate, todayIn(tz)) })} ({await formatBirthDate(chosen.birthDate, chosen.birthYearOnly)}) · {t(`sex.${chosen.sex}`)}
                  {chosen.phone ? ` · ${chosen.phone}` : ""}
                </p>
                <p>{last ? t("clinic.patients.lastVisitShort", { date: format.dateTime(last.at, { dateStyle: "medium", timeZone: tz }), doctor: last.doctor }) : papers ? t("clinic.patients.seenOnPaper", { count: papers.count, date: format.dateTime(papers.last, { dateStyle: "medium", timeZone: tz }) }) : t("clinic.patients.firstVisit")}</p>
                {owes > 0n ? <p className="font-semibold text-danger">{t("clinic.desk.hasDebt", { amount: money(owes, ctx.tenant.currency) })}</p> : null}
                <div className="pt-2 text-text"><FreeVisitCard status={followUp} /></div>
              </div>
            ) : (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <TextField name="lastName" label={t("clinic.patients.lastName")} autoComplete="off" required />
                  <TextField name="firstName" label={t("clinic.patients.firstName")} autoComplete="off" required />
                  <TextField name="birthDate" label={t("clinic.desk.birth")} hint={t("clinic.desk.birthHint")} quietHint placeholder="1958" inputMode="numeric" autoComplete="off" required />
                  <SexChoice legend={t("clinic.patients.sex")} labels={{ FEMALE: t("sex.FEMALE"), MALE: t("sex.MALE") }} />
                  <TextField name="phone" type="tel" label={t("clinic.patients.phone")} inputMode="tel" placeholder="+998" autoComplete="off" optionalLabel={t("common.optional")} />
                  <TextField name="address" label={t("clinic.patients.address")} autoComplete="off" optionalLabel={t("common.optional")} />
                </div>
                <KnownPatients url={`/c/${ctx.tenant.slug}/patients/known`} chooseHref={here} />
                <DuplicateConfirm label={t("clinic.desk.confirmNew")} />
              </>
            )}
            {branches.length > 1 ? <SelectField name="branchId" label={t("clinic.booking.branch")} options={branches.map((b) => ({ value: b.id, label: b.name }))} defaultValue={branches[0]!.id} /> : null}
          </CardBody>
        </Card>
        {canBill && priced.length ? (
          <Card>
            <CardHeader title={t("clinic.visit.intake.services")} description={t("clinic.visit.intake.servicesHint")} />
            <CardBody className="space-y-3">
              {already.length ? <Alert tone="neutral">{t("clinic.visit.intake.billed", { list: already.map((s) => s.name).join(", ") })}</Alert> : null}
              <ServicePicker services={priced} rules={rules} withPayment={false} patientSex={chosen?.sex} dense />
            </CardBody>
          </Card>
        ) : null}
        <SubmitButton full>
          <Stethoscope aria-hidden className="size-4" /> {t("clinic.visit.start")}
        </SubmitButton>
      </Form>
    </div>
  );
}
