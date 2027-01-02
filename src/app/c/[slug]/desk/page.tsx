import { QUEUE_TONE, QueueGroupHeading, QueueNumber, QueueSummary } from "@/components/queue-status";
import { ChevronRight, ConciergeBell, FileText, Plus, Printer, Receipt, UserPlus } from "lucide-react";
import { AutoRefresh } from "@/components/auto-refresh";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { minorToDecimalString } from "@/lib/money";
import { PatientPicker, formatBirthDate, patientName } from "@/components/patients";
import { ageOn, patientVisitSummaries } from "@/server/patients/overview";
import { ServicePicker } from "@/components/service-picker";
import { labItemName } from "@/lib/lab-catalog";
import { deskSuggestions } from "@/server/reception/suggest";
import { DoctorCodeInput } from "@/components/doctor-code";
import { DuplicateConfirm } from "@/components/duplicate-confirm";
import { KnownPatients, PickedByItself } from "@/components/known-patients";
import { SexChoice } from "@/components/sex-choice";
import { DeskWizard, type DeskWizardStep } from "@/components/desk-wizard";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, STATUS_TONE, buttonClass } from "@/components/ui/primitives";
import { listDay } from "@/server/appointments/appointments";
import { requireClinic } from "@/server/auth/guards";
import { listOperationalBranches } from "@/server/clinic/context";
import { doctorsWorkingOn, listDoctors } from "@/server/clinic/doctors";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { searchPatients } from "@/server/patients/patients";
import { CancelService } from "@/components/cancel-service";
import { mayCancelServices } from "@/server/billing/cancel-service";
import { todayMoney } from "@/server/reception/desk";
import { followUpStatus, freeVisitsOf, priceRulesFor } from "@/server/billing/rules";
import { FreeVisitBadge, FreeVisitCard, freeDay } from "@/components/free-visit";
import { freeUntilOf } from "@/lib/free-until";
import { getFreeFollowUpDays, listBenefitCategories } from "@/server/clinic/pricing";
import { listTemplates } from "@/server/clinic/templates";
import { todayIn } from "@/server/scheduling/time";
import { cancelServiceAction, deskCheckInAction, payDebtAction } from "../../../desk-actions";
import { PAYMENT_METHODS } from "@/server/billing/billing";
import { queueEta, roundUp5 } from "@/lib/queue-eta";
import { VITALS } from "@/server/emr/record";

/**
 * Qabulxona - the reception desk on one screen: find or register the patient,
 * tick the services (live total), take the payment or leave a debt, measure
 * height/weight/blood pressure, choose the doctor -> queue number and print.
 * Today's queue with who paid what is on the right.
 */
export default async function DeskPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; patient?: string; done?: string; doctor?: string; paid?: string; vitals?: string; all?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "queue.manage");
  const sp = await searchParams;
  const [t, format, money] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter()]);
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const base = `/c/${ctx.tenant.slug}`;
  // billing.invoice: the desk also takes the money (or decides on debt); billing.charge alone
  // (a receptionist next to a separate cashier): the chosen services go on the bill unpaid.
  const canInvoice = ctx.permissions.has("billing.invoice");
  const canBill = canInvoice || ctx.permissions.has("billing.charge");
  const canPay = ctx.permissions.has("billing.payment");
  const canMeasure = ctx.permissions.has("vitals.write");
  const db = { tenantId: ctx.tenant.id, userId: ctx.principal.user.id };

  const canFreeVisit = canInvoice && ctx.permissions.has("billing.free_visit");
  // The desk opens a visit's print list (documents, prescription, diagnostic reports; only once paid);
  // a doctor working the desk without documents.print keeps the quick link to the first document.
  const deskPrints = ctx.permissions.has("documents.print");
  const canPrint = !deskPrints && ctx.permissions.has("emr.read");
  const [branches, doctors, working, services, day, benefits, docTemplates] = await Promise.all([
    listOperationalBranches(ctx),
    listDoctors(ctx),
    doctorsWorkingOn(ctx, today),
    canBill ? listServices(ctx) : Promise.resolve([]),
    listDay(ctx, today),
    listBenefitCategories(ctx),
    canPrint ? listTemplates(ctx, { kind: "DOCUMENT" }) : Promise.resolve([]),
  ]);
  const withProfile = doctors.filter((d) => d.profile && !d.profile.archivedAt);
  const workingIds = new Set(working.map((w) => w.profileId));
  const doctorOptions = [...withProfile].sort((a, b) => Number(workingIds.has(b.profile!.id)) - Number(workingIds.has(a.profile!.id))).map((d) => ({
    value: d.profile!.id,
    label: `${d.profile!.code ? `${d.profile!.code} · ` : ""}${d.fullName} · ${t(`specialties.${d.profile!.specialty}` as never)}${workingIds.has(d.profile!.id) ? "" : ` (${t("clinic.desk.notToday")})`}`,
  }));
  const doctorCodes = withProfile
    .filter((d) => d.profile!.code)
    .map((d) => ({ code: d.profile!.code!, profileId: d.profile!.id, label: `${d.fullName} · ${t(`specialties.${d.profile!.specialty}` as never)}${workingIds.has(d.profile!.id) ? "" : ` (${t("clinic.desk.notToday")})`}` }));
  const pricedServices = services.filter((s) => s.priceMinor > 0n);
  const unpriced = services.filter((s) => s.priceMinor === 0n).length;

  const chosen = sp.patient
    ? await withAppContext(db, (tx) => tx.patient.findFirst({ where: { id: sp.patient, status: "ACTIVE" }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true, phone: true, address: true } })).catch(() => null)
    : null;
  const results = !chosen && sp.q ? await searchPatients(ctx, sp.q) : null;

  const queue = day.filter((a) => a.queueNumber !== null || a.status !== "CANCELLED").sort((a, b) => (a.queueNumber ?? 999) - (b.queueNumber ?? 999) || +a.startsAt - +b.startsAt);
  const done = sp.done ? queue.find((a) => a.id === sp.done) : undefined;
  const finished = queue.filter((a) => a.status === "COMPLETED").map((a) => a.id);
  // Independent reads, each in its own transaction: run side by side instead of one after another.
  const [visitInfo, { today: paidToday, debt, credit }, encounters, suggestions, lastVitals, followUp, freeVisits, followUpDays, rules, doneInvoice] = await Promise.all([
    patientVisitSummaries(ctx, [...(results ?? []).map((r) => r.id), ...(chosen ? [chosen.id] : [])]),
    todayMoney(ctx, [...new Set([...queue.map((a) => a.patientId), ...(chosen ? [chosen.id] : [])])]),
    canPrint && finished.length
      ? withAppContext(db, (tx) => tx.encounter.findMany({ where: { appointmentId: { in: finished } }, select: { id: true, appointmentId: true } })).then((rows) => new Map(rows.map((e) => [e.appointmentId!, e.id])))
      : Promise.resolve(new Map<string, string>()),
    // Offered before typing: last time's services and doctor, the usual services, who provides what.
    deskSuggestions(ctx, chosen?.id ?? null),
    // A returning patient's last measurements: height is kept (adults), the rest shown as a hint.
    chosen && canMeasure
      ? withAppContext(db, (tx) => tx.vitalSign.findMany({ where: { patientId: chosen.id, kind: { in: ["HEIGHT", "WEIGHT", "SYSTOLIC_BP", "DIASTOLIC_BP", "HEART_RATE"] } }, orderBy: { measuredAt: "desc" }, take: 30, select: { kind: true, value: true } })).then(
          (rows) => new Map(rows.reverse().map((v) => [v.kind as string, v.value.toString().replace(/.0+$/, "")])),
        )
      : Promise.resolve(new Map<string, string>()),
    // Free return visits are dates, not sums: shown at every desk, also where a cashier bills.
    chosen ? followUpStatus(ctx, chosen.id) : Promise.resolve(null),
    freeVisitsOf(ctx, [...queue.map((a) => a.patientId), ...(results ?? []).map((r) => r.id)]),
    chosen || !canBill ? Promise.resolve(0) : getFreeFollowUpDays(ctx),
    canBill ? priceRulesFor(ctx, chosen?.id ?? null) : Promise.resolve(undefined),
    done ? withAppContext(db, (tx) => tx.invoice.findUnique({ where: { appointmentId: done.id }, select: { id: true, totalMinor: true, paidMinor: true, currency: true } })).catch(() => null) : Promise.resolve(null),
  ]);
  // What is free for this patient today shows as free, and the total leaves it out.
  const freeUntil = await freeUntilOf(followUp);
  const doneFree = done ? freeVisits.get(done.patientId)?.[0] : undefined;
  const priced = pricedServices.map((s) => ({ id: s.id, name: s.name, priceMinor: s.priceMinor.toString(), currency: s.currency, freeUntil: freeUntil.get(s.id), consultation: s.kind === "CONSULTATION" }));
  const chosenVisits = chosen ? visitInfo.get(chosen.id) : undefined;
  // Header figures: today's queue, who is still waiting (checked in, not yet called), money.
  const waiting = queue.filter((a) => a.status === "CHECKED_IN" && !a.calledAt);
  const eta = queueEta(queue, new Date());
  // A booked patient's expected turn with their doctor today (by booked time, cancellations left out).
  const turn = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const a of [...day].filter((x) => x.status !== "CANCELLED" && x.status !== "NO_SHOW").sort((x, y) => +x.startsAt - +y.startsAt)) {
    const n = (seen.get(a.doctorProfileId) ?? 0) + 1;
    seen.set(a.doctorProfileId, n);
    turn.set(a.id, n);
  }
  const next = waiting[0];
  let paidSum = 0n;
  for (const m of paidToday.values()) if (m.currency === ctx.tenant.currency) paidSum += m.paidMinor;
  let debtSum = 0n;
  for (const a of new Set(queue.map((q) => q.patientId))) debtSum += debt.get(a) ?? 0n;
  const was = (k: string, fallback: string) => (lastVitals.get(k) ? t("clinic.desk.suggest.was", { value: lastVitals.get(k)! }) : fallback);
  const lastDoctor = suggestions.lastDoctorId && doctorOptions.some((o) => o.value === suggestions.lastDoctorId) ? suggestions.lastDoctorId : null;

  // What the doctor planned for this return: their services come ticked, the doctor chosen, the tests named.
  const plan = suggestions.plan;
  const planServices = (plan?.serviceIds ?? []).filter((id) => priced.some((x) => x.id === id));
  const planDoctor = plan && doctorOptions.some((o) => o.value === plan.doctorProfileId) ? plan.doctorProfileId : null;
  const planNote = plan ? (
    <Alert tone="success" title={t("clinic.desk.plan.title", { date: format.dateTime(plan.madeAt, { dateStyle: "medium", timeZone: tz }) })}>
      {plan.dueDate ? <p>{t("clinic.desk.plan.due", { date: format.dateTime(plan.dueDate, { dateStyle: "medium", timeZone: "UTC" }) })}</p> : null}
      {planServices.length ? <p>{t("clinic.desk.plan.ticked", { count: planServices.length })}</p> : null}
      {plan.labItems.length ? <p>{t("clinic.desk.plan.bring", { list: plan.labItems.map((k) => labItemName(k, t as unknown as (key: string) => string)).join(", ") })}</p> : null}
    </Alert>
  ) : null;

  const wizardSteps: DeskWizardStep[] = [
    { key: "patient", label: t("clinic.desk.wizard.patient") },
    ...(canBill ? [{ key: "services" as const, label: t("clinic.desk.wizard.services") }] : []),
    ...(canMeasure ? [{ key: "vitals" as const, label: t("clinic.desk.wizard.vitals") }] : []),
    { key: "doctor", label: t("clinic.desk.wizard.doctor") },
  ];

  // Today's queue in the order the desk works it: waiting (by number), in the doctor's room,
  // booked but not here yet, finished; no-shows and cancellations folded away.
  type Row = (typeof queue)[number];
  const groupOf = (a: Row) =>
    a.status === "IN_PROGRESS" || (a.status === "CHECKED_IN" && a.calledAt) ? "inRoom" : a.status === "CHECKED_IN" ? "waiting" : a.status === "BOOKED" ? "booked" : a.status === "COMPLETED" ? "done" : "other";
  const groups = (["waiting", "inRoom", "booked", "done", "other"] as const).map((key) => ({ key, rows: queue.filter((a) => groupOf(a) === key) }));
  // The finished list grows all day and is re-sent on every live refresh: the latest ones only,
  // the rest one tap away (?all=1).
  const DONE_SHOWN = 30;
  const showAll = sp.all === "1";
  const shownRows = (key: string, rows: Row[]) => (key === "done" && !showAll && rows.length > DONE_SHOWN ? rows.slice(-DONE_SHOWN) : rows);
  const canCancel = mayCancelServices(ctx);
  // Billed today: the row says what was paid; "free" is for those who came back.
  const freshlyPaid = (patientId: string) => freeVisits.get(patientId)?.[0]?.paidOn === today;
  const queueRow = (a: Row, group: string) => {
    const m = paidToday.get(a.patientId);
    const owes = debt.get(a.patientId) ?? 0n;
    return (
      <li key={a.id} className={`flex items-start gap-3 border-l-[3px] px-3.5 py-3 ${QUEUE_TONE[group as keyof typeof QUEUE_TONE].edge}`}>
        <QueueNumber size="sm" n={a.queueNumber} group={group as keyof typeof QUEUE_TONE} label={a.queueNumber ? t("clinic.queue.numberLabel", { number: a.queueNumber }) : undefined} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[0.875rem] font-semibold">{patientName(a.patient)}</p>
          <p className="truncate text-[0.78125rem] text-text-2">
            {a.doctor.membership.user.fullName}
            {a.room ? ` · ${a.room.name}` : ""}
            {group === "booked" ? ` · ${format.dateTime(a.startsAt, { timeStyle: "short", timeZone: tz })}` : ""}
          </p>
          {m?.lines.length ? (
            canCancel ? (
              <ul className="mt-1 flex flex-wrap gap-1" aria-label={t("clinic.desk.visitServices")}>
                {m.lines.map((l) => (
                  <li key={l.id} className="flex max-w-full items-center rounded-[6px] border border-border bg-surface-2 pl-2 text-[0.78125rem] font-medium text-text-2">
                    <span className="min-w-0 break-words">{l.description}</span>
                    <CancelService
                      action={cancelServiceAction}
                      slug={ctx.tenant.slug}
                      name={l.description}
                      amount={canPay ? money(l.totalMinor, m.currency) : undefined}
                      refund={l.refundMinor > 0n && ctx.permissions.has("billing.refund") ? money(l.refundMinor, m.currency) : undefined}
                      fields={{ lineId: l.id }}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="truncate text-[0.78125rem] text-text-3">{m.services.join(", ")}</p>
            )
          ) : null}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            {group === "booked" ? <Badge tone="neutral">{t("clinic.desk.expectedTurn", { turn: turn.get(a.id) ?? "—" })}</Badge> : null}
            {group === "booked" && a.patientConfirmedAt ? <Badge tone="success">{t("clinic.desk.willCome")}</Badge> : null}
            {a.source === "FOLLOW_UP" && group !== "done" ? <Badge tone="accent">{t("clinic.desk.returnVisit")}</Badge> : null}
            {group === "inRoom" ? <Badge tone="accent">{a.status === "IN_PROGRESS" ? t("status.IN_PROGRESS") : t("clinic.call.calledBadge")}</Badge> : null}
            {group === "other" ? <Badge tone={STATUS_TONE[a.status]}>{t(`status.${a.status}`)}</Badge> : null}
            {group === "waiting" && eta.get(a.id) ? (
              <span className="text-[0.78125rem] font-medium text-text-2">
                {t("clinic.queue.etaShort", { time: format.dateTime(roundUp5(eta.get(a.id)!.at), { timeStyle: "short", timeZone: tz }), ahead: eta.get(a.id)!.ahead })}
              </span>
            ) : null}
            {/* A free return is said as such: "paid" would be untrue, and "nothing" a question at the desk. */}
            {m?.freeVisit ? <Badge tone="success">{t("clinic.freeVisit.freeToday")}</Badge> : group === "waiting" || group === "inRoom" || group === "booked" ? freshlyPaid(a.patientId) ? null : <FreeVisitBadge visits={freeVisits.get(a.patientId)} /> : null}
            {m?.relief ? <Badge tone="success">{t(m.totalMinor === 0n ? "clinic.relief.badgeFree" : "clinic.relief.badge")}</Badge> : null}
            {m && !((m.freeVisit || m.relief) && m.totalMinor === 0n) ? (
              m.paidMinor >= m.totalMinor ? (
                <Badge tone="success">{t("clinic.desk.payPaid")}</Badge>
              ) : canPay ? (
                <Badge tone={m.paidMinor === 0n ? "danger" : "warning"}>{t("clinic.desk.payDue", { amount: money(m.totalMinor - m.paidMinor, m.currency) })}</Badge>
              ) : (
                <Badge tone="danger">{t("clinic.desk.notPaid")}</Badge>
              )
            ) : null}
            {credit.has(a.patientId) ? <Badge tone="accent">{t("credit.badge", { amount: money(credit.get(a.patientId)!, ctx.tenant.currency) })}</Badge> : null}
            {canPay && owes > (m ? m.totalMinor - m.paidMinor : 0n) ? <Badge tone="danger">{t("clinic.desk.debtShort", { amount: money(owes, ctx.tenant.currency) })}</Badge> : null}
            {(owes > 0n || credit.has(a.patientId)) && canPay && ctx.permissions.has("billing.read") ? (
              <Link href={`${base}/checkout?patient=${a.patientId}`} className="text-[0.8125rem] font-semibold text-accent hover:underline">
                {t("clinic.checkout.openCheckout")}
              </Link>
            ) : null}
          </div>
          {owes > 0n && canPay ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-[0.8125rem] font-medium text-accent">{t("clinic.desk.takeDebt")}</summary>
              <Form action={payDebtAction} className="mt-2 space-y-2">
                <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                <input type="hidden" name="patientId" value={a.patientId} />
                <TextField name="amount" label={t("clinic.desk.debtAmount")} hint={t("clinic.desk.debtAmountHint")} inputMode="decimal" placeholder={minorToDecimalString(owes, ctx.tenant.currency).replace(/\.00$/, "")} />
                <SelectField name="method" label={t("clinic.desk.method")} defaultValue="CASH" options={PAYMENT_METHODS.map((pm) => ({ value: pm, label: t(`paymentMethod.${pm}` as never) }))} />
                <SubmitButton variant="secondary">{t("clinic.desk.takeDebtSubmit")}</SubmitButton>
              </Form>
            </details>
          ) : null}
        </div>
        <div className="flex shrink-0">
          {deskPrints && a.status !== "CANCELLED" ? (
            <Link prefetch={false} href={`${base}/desk/print/${a.id}`} className={ICON_LINK} aria-label={t("clinic.deskPrint.listFor", { number: a.queueNumber ?? "—" })} title={t("clinic.deskPrint.listTitle")}>
              <FileText aria-hidden className="size-4" />
            </Link>
          ) : encounters.get(a.id) && docTemplates[0] ? (
            <Link prefetch={false} href={`${base}/encounters/${encounters.get(a.id)}/document/${docTemplates[0].id}?print=1`} target="_blank" className={ICON_LINK} aria-label={t("clinic.desk.printDocument", { name: docTemplates[0].name })} title={docTemplates[0].name}>
              <FileText aria-hidden className="size-4" />
            </Link>
          ) : null}
          {group !== "other" ? (
            <Link prefetch={false} href={`${base}/desk/ticket/${a.id}?print=1`} target="_blank" className={ICON_LINK} aria-label={t("clinic.desk.printTicket")} title={t("clinic.desk.printTicket")}>
              <Printer aria-hidden className="size-4" />
            </Link>
          ) : null}
        </div>
      </li>
    );
  };

  // Money figures only for whoever takes the money; the front desk sees people, not sums.
  const sums: (readonly [string, string, string])[] = canPay
    ? [
        [t("clinic.desk.statPaid"), money(paidSum, ctx.tenant.currency), "text-success"],
        [t("clinic.desk.statDebt"), money(debtSum, ctx.tenant.currency), debtSum > 0n ? "text-danger" : ""],
      ]
    : [];

  return (
    <div className="space-y-4">
      <AutoRefresh seconds={5} />
      {/* On a desktop the tab above already names the page; the day's figures live in the queue card. */}
      <h1 className="text-[1.5rem] font-semibold leading-[1.2] tracking-[-0.02em] lg:sr-only">{t("clinic.desk.title")}</h1>

      {done && sp.vitals === "lost" ? <Alert tone="warning">{t("clinic.desk.vitalsLost")}</Alert> : null}
      {sp.paid && /^[\d ]{1,20}$/.test(sp.paid) ? <Alert tone="success">{t("clinic.desk.debtPaid", { paid: sp.paid })}</Alert> : null}

      {done ? (
        <Card className="border-l-[3px] border-l-accent-solid">
          <CardBody className="flex flex-wrap items-center justify-between gap-5">
            <div className="flex min-w-0 items-center gap-5">
              <div className="grid size-16 shrink-0 content-center justify-items-center gap-1 rounded-[10px] bg-accent-solid text-on-accent">
                <span className="text-[0.6875rem] font-medium leading-none opacity-90">{t("clinic.desk.number")}</span>
                <span className="text-[1.75rem] font-bold leading-none tabular-nums">{done.queueNumber ?? "—"}</span>
              </div>
              <div className="min-w-0">
                <p className="text-[1.125rem] font-semibold">{patientName(done.patient)}</p>
                <p className="text-[0.875rem] text-text-2">
                  {t("clinic.desk.toDoctor", { name: done.doctor.membership.user.fullName })}
                  {done.room ? ` · ${done.room.name}` : ""}
                </p>
                {doneInvoice && doneInvoice.totalMinor > doneInvoice.paidMinor && !canPay ? (
                  <p className="mt-1 text-[0.9375rem] font-semibold text-warning">{t("clinic.desk.payAtCashier", { amount: money(doneInvoice.totalMinor - doneInvoice.paidMinor, doneInvoice.currency) })}</p>
                ) : null}
                {paidToday.get(done.patientId)?.freeVisit ? <p className="mt-1 text-[0.9375rem] font-semibold text-success">{t("clinic.freeVisit.freeToday")}</p> : null}
                {doneFree ? <p className="mt-1 text-[0.875rem] text-text-2">{t("clinic.freeVisit.after", { date: await freeDay(doneFree.lastDay) })}</p> : null}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link prefetch={false} href={`${base}/desk/ticket/${done.id}?print=1`} target="_blank" className={buttonClass("secondary", "md")}>
                <Printer aria-hidden className="size-4" /> {t("clinic.desk.printTicket")}
              </Link>
              {doneInvoice && ctx.permissions.has("billing.read") ? (
                <Link prefetch={false} href={`${base}/billing/${doneInvoice.id}/receipt?w=58&print=1`} target="_blank" className={buttonClass("secondary", "md")}>
                  <Receipt aria-hidden className="size-4" /> {t("clinic.desk.printReceipt")}
                </Link>
              ) : null}
              <ButtonLink href={`${base}/desk`}>
                <UserPlus aria-hidden className="size-4" /> {t("clinic.desk.next")}
              </ButtonLink>
            </div>
          </CardBody>
        </Card>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] xl:grid-cols-[minmax(0,1fr)_22.5rem]">
        <div className="min-w-0 space-y-4">
        {/* Above the steps: a chosen patient opens on step 2, and the way back must be seen there too. */}
        {chosen ? <PickedByItself patientId={chosen.id} backHref={`${base}/desk`} /> : null}
        <FreeVisitCard status={followUp} />
        <DeskWizard key={done?.id ?? chosen?.id ?? "new"} steps={wizardSteps} initial={chosen ? 1 : 0} formId="desk-form" patientLabel={chosen ? patientName(chosen) : undefined} services={priced} rules={rules} currency={ctx.tenant.currency}>
        {!chosen ? (
          <Card data-step={0} className="bg-transparent shadow-none!">
            {/* The step bar above already says "1. Patient"; the field's placeholder says what it finds. */}
            <h2 className="sr-only">{t("clinic.desk.step1")}</h2>
            <CardBody className="pb-0!">
              <p className="sr-only">{t("clinic.desk.searchHint")}</p>
              <PatientPicker results={results} q={sp.q ?? ""} keep={{}} baseHref={`${base}/desk`} visits={visitInfo} free={freeVisits} timeZone={tz} />
            </CardBody>
          </Card>
        ) : null}
        <Form id="desk-form" action={deskCheckInAction} className="space-y-0">
          <input type="hidden" name="$slug" value={ctx.tenant.slug} />

          <Card data-step={0} className="bg-transparent shadow-none!">
            <CardBody className="space-y-4">
              {chosen ? (
                <h2 className="text-[1.0625rem] font-semibold tracking-[-0.01em]">{t("clinic.desk.step1")}</h2>
              ) : (
                <h2 className="flex items-center gap-3 text-[0.75rem] font-medium uppercase tracking-[0.06em] text-text-2 after:h-px after:flex-1 after:bg-border">{t("clinic.desk.orNew")}</h2>
              )}
              {chosen ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-control)] border border-accent/30 bg-accent-soft px-4 py-3">
                  <input type="hidden" name="patientId" value={chosen.id} />
                  <div className="min-w-0">
                    <p className="font-semibold">{patientName(chosen)}</p>
                    <p className="text-[0.8125rem] text-text-2">
                      {chosen.mrn} · {t("clinic.desk.age", { age: ageOn(chosen.birthDate, today) })} ({await formatBirthDate(chosen.birthDate, chosen.birthYearOnly)})
                      {chosen.phone ? ` · ${chosen.phone}` : ""}
                      {chosen.address ? ` · ${chosen.address}` : ""}
                    </p>
                    <p className="mt-1 text-[0.8125rem] text-text-2">
                      {chosenVisits?.lastEarlier
                        ? t("clinic.patients.returning", { count: chosenVisits.earlier, date: format.dateTime(chosenVisits.lastEarlier.at, { dateStyle: "medium", timeZone: tz }), doctor: chosenVisits.lastEarlier.doctor })
                        : chosenVisits?.papers
                          ? t("clinic.patients.seenOnPaper", { count: chosenVisits.papers.count, date: format.dateTime(chosenVisits.papers.last, { dateStyle: "medium", timeZone: tz }) })
                          : t("clinic.patients.firstVisit")}
                    </p>
                    {chosenVisits?.today ? <p className="mt-1 text-[0.8125rem] font-semibold text-warning">{t("clinic.patients.alreadyToday")}</p> : null}
                    {(debt.get(chosen.id) ?? 0n) > 0n ? <p className="mt-1 text-[0.8125rem] font-semibold text-danger">{t("clinic.desk.hasDebt", { amount: money(debt.get(chosen.id)!, ctx.tenant.currency) })}</p> : null}
                  </div>
                  <Link href={`${base}/desk`} className={buttonClass("ghost", "sm")}>
                    {t("clinic.desk.otherPatient")}
                  </Link>
                </div>
              ) : (
                <>
                  {/* Only what the doctor's paper needs: name, year of birth, sex (it picks the women's or men's blank). */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <TextField name="lastName" label={t("clinic.patients.lastName")} autoComplete="off" required />
                    <TextField name="firstName" label={t("clinic.patients.firstName")} autoComplete="off" required />
                    <TextField name="birthDate" label={t("clinic.desk.birth")} hint={t("clinic.desk.birthHint")} quietHint placeholder="1958" inputMode="numeric" autoComplete="off" required />
                    <SexChoice legend={t("clinic.patients.sex")} labels={{ FEMALE: t("sex.FEMALE"), MALE: t("sex.MALE") }} />
                    <TextField name="phone" type="tel" label={t("clinic.patients.phone")} inputMode="tel" placeholder="+998" autoComplete="off" optionalLabel={t("common.optional")} />
                    <TextField name="address" label={t("clinic.patients.address")} autoComplete="off" optionalLabel={t("common.optional")} />
                  </div>
                  <KnownPatients url={`${base}/patients/known`} chooseHref={`${base}/desk`} />
                  <details className="group rounded-[var(--radius-control)] border border-dashed border-border-strong bg-surface-2 px-3.5">
                    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-[0.8125rem] font-medium [&::-webkit-details-marker]:hidden">
                      <Plus aria-hidden className="size-4 shrink-0 text-text-2" />
                      <span className="min-w-0 flex-1">{t("clinic.desk.wizard.more")}</span>
                      <ChevronRight aria-hidden className="size-4 shrink-0 text-text-3 transition-transform group-open:rotate-90" />
                    </summary>
                  <div className="grid gap-4 pb-4 pt-1 sm:grid-cols-3">
                    <TextField name="middleName" label={t("clinic.patients.middleName")} autoComplete="off" optionalLabel={t("common.optional")} />
                    <SelectField
                      name="referralSource"
                      label={t("clinic.desk.referral")}
                      defaultValue="SELF"
                      options={(["SELF", "DOCTOR", "ADVERTISING", "OTHER"] as const).map((r) => ({ value: r, label: t(`referralSource.${r}`) }))}
                    />
                    <TextField name="referralDetail" label={t("clinic.desk.referralDetail")} hint={t("clinic.desk.referralDetailHint")} autoComplete="off" optionalLabel={t("common.optional")} />
                    {benefits.length ? (
                      <SelectField name="benefitCategoryId" label={t("clinic.desk.benefit")} defaultValue="" options={[{ value: "", label: t("clinic.desk.noBenefit") }, ...benefits.map((b) => ({ value: b.id, label: `${b.name} (−${b.discountPercent}%)` }))]} />
                    ) : null}
                  </div>
                  </details>
                  <DuplicateConfirm label={t("clinic.desk.confirmNew")} />
                </>
              )}
            </CardBody>
          </Card>

          {canBill ? (
            <Card data-step={wizardSteps.findIndex((w) => w.key === "services")} className="bg-transparent shadow-none!">
              <CardHeader
                title={t("clinic.desk.step2")}
                action={ctx.permissions.has("services.manage") ? <ButtonLink href={`${base}/services`} variant="ghost" size="sm">{t("clinic.desk.editPrices")}</ButtonLink> : undefined}
              />
              <CardBody className="space-y-3">
                {planNote}
                {priced.length ? <ServicePicker
                    initial={planServices}
                    rules={rules}
                    services={priced}
                    withPayment={canPay && canInvoice}
                    dense
                    patientSex={chosen?.sex}
                    suggest={{
                      last: suggestions.last ? { serviceIds: suggestions.last.serviceIds, when: format.dateTime(suggestions.last.at, { dateStyle: "medium", timeZone: tz }) } : null,
                      popular: suggestions.popular,
                      providers: suggestions.providers,
                    }}
                  /> : <Alert tone="warning">{t("clinic.desk.noPrices")}</Alert>}
                {unpriced > 0 ? <p className="text-[0.78125rem] text-text-3">{t("clinic.desk.unpriced", { count: unpriced })}</p> : null}
                {followUpDays > 0 ? <p className="text-[0.8125rem] text-text-2">{t("clinic.freeVisit.rule", { count: followUpDays })}</p> : null}
                {canFreeVisit ? (
                  <details className="rounded-[8px] border border-border px-3 py-2">
                    <summary className="cursor-pointer text-[0.8125rem] font-medium">{t("clinic.desk.freeVisit")}</summary>
                    <div className="mt-2 space-y-2">
                      <label className="flex items-start gap-2 text-[0.8125rem]">
                        <input type="checkbox" name="freeVisit" className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                        <span>{t("clinic.desk.freeVisitConfirm")}</span>
                      </label>
                      <TextField name="freeVisitReason" label={t("clinic.desk.freeVisitReason")} hint={t("clinic.desk.freeVisitReasonHint")} />
                    </div>
                  </details>
                ) : null}
              </CardBody>
            </Card>
          ) : null}

          {canMeasure ? (
            <Card data-step={wizardSteps.findIndex((w) => w.key === "vitals")} className="bg-transparent shadow-none!">
              <CardHeader title={t("clinic.desk.step3")} description={t("clinic.desk.step3Hint")} />
              <CardBody className="grid grid-cols-2 gap-4 sm:grid-cols-5">
                <TextField name="HEIGHT" min={VITALS.HEIGHT.min} max={VITALS.HEIGHT.max} label={t("clinic.desk.height")} inputMode="decimal" placeholder="170" defaultValue={chosen && ageOn(chosen.birthDate, todayIn(tz)) >= 18 ? lastVitals.get("HEIGHT") : undefined} />
                <TextField name="WEIGHT" min={VITALS.WEIGHT.min} max={VITALS.WEIGHT.max} label={t("clinic.desk.weight")} inputMode="decimal" placeholder={was("WEIGHT", "75")} />
                <TextField name="SYSTOLIC_BP" min={VITALS.SYSTOLIC_BP.min} max={VITALS.SYSTOLIC_BP.max} label={t("clinic.desk.systolic")} inputMode="numeric" placeholder={was("SYSTOLIC_BP", "120")} />
                <TextField name="DIASTOLIC_BP" min={VITALS.DIASTOLIC_BP.min} max={VITALS.DIASTOLIC_BP.max} label={t("clinic.desk.diastolic")} inputMode="numeric" placeholder={was("DIASTOLIC_BP", "80")} />
                <TextField name="HEART_RATE" min={VITALS.HEART_RATE.min} max={VITALS.HEART_RATE.max} label={t("clinic.desk.pulse")} inputMode="numeric" placeholder={was("HEART_RATE", "72")} />
              </CardBody>
            </Card>
          ) : null}

          <div data-step={wizardSteps.length - 1}>
          <Card className="bg-transparent shadow-none!">
            <CardHeader title={t("clinic.desk.step4")} />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              {!canBill && planNote ? <div className="sm:col-span-2">{planNote}</div> : null}
              {doctorOptions.length ? <DoctorCodeInput doctors={doctorCodes} /> : null}
              {doctorOptions.length ? (
                <SelectField name="doctorProfileId" label={t("clinic.desk.doctor")} options={doctorOptions} defaultValue={sp.doctor ?? planDoctor ?? lastDoctor ?? doctorOptions[0]!.value} hint={!sp.doctor && planDoctor ? t("clinic.desk.plan.doctor") : !sp.doctor && lastDoctor ? t("clinic.desk.suggest.lastDoctor") : undefined} />
              ) : (
                <Alert tone="warning">{t("clinic.desk.noDoctors")}</Alert>
              )}
              {branches.length > 1 ? (
                <SelectField name="branchId" label={t("clinic.booking.branch")} options={branches.map((b) => ({ value: b.id, label: b.name }))} defaultValue={branches.find((b) => b.isMain)?.id ?? branches[0]!.id} />
              ) : branches[0] ? (
                <input type="hidden" name="branchId" value={branches[0].id} />
              ) : null}
              <TextField name="adminNote" label={t("clinic.desk.note")} optionalLabel={t("common.optional")} className="sm:col-span-2" />
            </CardBody>
          </Card>

          <div className="px-5 pb-5 sm:px-6">
            <SubmitButton full>{t("clinic.desk.submit")}</SubmitButton>
          </div>
          </div>
        </Form>
        </DeskWizard>
        </div>

        {/* Beside the form on a desktop: always in view, never taller than the screen. Only a long
            queue scrolls, inside the card. */}
        <Card className="h-fit min-w-0 overflow-hidden lg:sticky lg:top-[calc(var(--bar-h)+1.25rem)] lg:flex lg:max-h-[calc(100dvh-var(--bar-h)-2.5rem)] lg:flex-col">
          <div className="shrink-0 space-y-3.5 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-[1rem] font-semibold">{t("clinic.desk.today")}</h2>
                <p className="text-[0.78125rem] text-text-3">{todayIso(format, today)}</p>
              </div>
              <span className="shrink-0 rounded-[6px] border border-border bg-surface-2 px-2 py-0.5 text-[0.75rem] font-medium tabular-nums text-text-2">{t("clinic.desk.todayCount", { count: queue.length })}</span>
            </div>
            <QueueSummary items={(["inRoom", "waiting", "done"] as const).map((g) => ({ group: g, label: t(`clinic.desk.group.${g}`), count: groups.find((x) => x.key === g)!.rows.length }))} />
            {sums.length ? (
              <dl className="space-y-1">
                {sums.map(([label, value, tone]) => (
                  <div key={label} className="flex flex-wrap items-baseline justify-between gap-x-3 text-[0.8125rem]">
                    <dt className="text-text-2">{label}</dt>
                    <dd className={`font-semibold tabular-nums ${tone}`}>{value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            <section aria-label={t("clinic.desk.nextUp")} className="border-t border-border pt-3">
              <p className="text-[0.8125rem] font-medium">{t("clinic.desk.nextUp")}</p>
              {next ? (
                <div className="mt-2 flex items-center gap-3 rounded-[8px] border border-warning/25 bg-warning-soft p-2">
                  <span className="grid size-9 shrink-0 place-items-center rounded-[8px] bg-surface text-[1.0625rem] font-bold leading-none tabular-nums text-warning">{next.queueNumber ?? "—"}</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[0.875rem] font-semibold">{patientName(next.patient)}</p>
                    <p className="truncate text-[0.75rem] text-text-2">
                      {next.doctor.membership.user.fullName}
                      {next.room ? ` · ${next.room.name}` : ""}
                    </p>
                    {waiting.length > 1 ? <p className="text-[0.75rem] text-text-2">{t("clinic.queue.waitingMore", { count: waiting.length - 1 })}</p> : null}
                  </div>
                  <Link prefetch={false} href={`${base}/desk/ticket/${next.id}?print=1`} target="_blank" className={ICON_LINK} aria-label={t("clinic.desk.printTicket")} title={t("clinic.desk.printTicket")}>
                    <Printer aria-hidden className="size-4" />
                  </Link>
                </div>
              ) : (
                <p className="mt-1 text-pretty text-[0.8125rem] text-text-2">{t("clinic.desk.nextNone")}</p>
              )}
            </section>
          </div>
          {queue.length === 0 ? (
            <EmptyState icon={<ConciergeBell className="size-6" />} title={t("clinic.desk.emptyToday")} />
          ) : (
            <div className="border-t border-border lg:min-h-0 lg:flex-1 lg:overflow-y-auto" tabIndex={0} aria-label={t("clinic.desk.today")}>
              {groups.map((g) =>
                g.rows.length === 0 ? null : g.key === "other" ? (
                  <details key={g.key} className="border-t border-border">
                    <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                      <QueueGroupHeading group={g.key} count={g.rows.length}>{t(`clinic.desk.group.${g.key}`)}</QueueGroupHeading>
                    </summary>
                    <ul className="divide-y divide-border">{g.rows.map((a) => queueRow(a, g.key))}</ul>
                  </details>
                ) : (
                  <section key={g.key} className="border-t border-border first-of-type:border-t-0">
                    <QueueGroupHeading group={g.key} count={g.rows.length}>{t(`clinic.desk.group.${g.key}`)}</QueueGroupHeading>
                    <ul className="divide-y divide-border border-t border-border">{shownRows(g.key, g.rows).map((a) => queueRow(a, g.key))}</ul>
                    {shownRows(g.key, g.rows).length < g.rows.length ? (
                      <Link href={`${base}/desk?all=1`} prefetch={false} scroll={false} className="block border-t border-border px-4 py-3 text-center text-[0.8125rem] font-semibold text-accent hover:underline">
                        {t("common.showAllCount", { count: g.rows.length })}
                      </Link>
                    ) : null}
                  </section>
                ),
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

/** The small print / document buttons of a queue row. */
const ICON_LINK = "grid size-8 shrink-0 place-items-center rounded-[6px] text-text-2 transition-colors hover:bg-chip hover:text-text";

function todayIso(format: Awaited<ReturnType<typeof getFormatter>>, day: string) {
  return format.dateTime(new Date(`${day}T12:00:00Z`), { dateStyle: "full", timeZone: "UTC" });
}
