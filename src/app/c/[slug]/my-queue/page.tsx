import { CatalogName } from "@/components/catalog-name";
import { ArrowRight, ChevronDown, Check, DoorOpen, FileText, FlaskConical, Megaphone, Pencil, Plus, RefreshCw, Stethoscope, UserPlus } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { lastMainDiagnoses } from "@/server/emr/timeline";
import { moneyFormatter } from "@/components/money";
import { patientName } from "@/components/patients";
import { FreeVisitBadge } from "@/components/free-visit";
import { mayWriteTemplate } from "@/server/clinic/templates";
import { mayGiveRelief } from "@/server/billing/relief";
import { freeVisitsOf } from "@/server/billing/rules";
import { todayMoney, todayVitals } from "@/server/reception/desk";
import { historyBefore, patientVisitSummaries } from "@/server/patients/overview";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { cabinetAction, callNextAction } from "../../../queue-actions";
import { Alert, Badge, ButtonLink, Card, EmptyState, PageHeader, buttonClass, cx } from "@/components/ui/primitives";
import { listDay } from "@/server/appointments/appointments";
import { sentBy } from "@/server/appointments/refer";
import { readyLabResults } from "@/server/lab/lab";
import { requireClinic } from "@/server/auth/guards";
import { getMyDoctorProfileId } from "@/server/clinic/doctors";
import { withAppContext } from "@/server/db";
import { todayIn } from "@/server/scheduling/time";
import { CancelService } from "@/components/cancel-service";
import { mayCancelServices } from "@/server/billing/cancel-service";
import { cancelServiceAction } from "../../../desk-actions";
import { openTaskAction, startVisitAction } from "../../../care-actions";
import { doctorQueueTasks } from "@/server/emr/visit-tasks";
import { QUEUE_TONE, QueueGroupHeading, QueueNumber, QueueSummary, type QueueGroup } from "@/components/queue-status";
import { LiveFresh } from "@/components/fresh";

/** Coming back shows the screen at once; <LiveFresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

const ORDER: Record<string, number> = { IN_PROGRESS: 0, CHECKED_IN: 1, BOOKED: 2, COMPLETED: 3, NO_SHOW: 4, CANCELLED: 5 };

export default async function MyQueuePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ finished?: string; ready?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "emr.write");
  const [t, format, sp, profileId] = await Promise.all([getTranslations(), getFormatter(), searchParams, getMyDoctorProfileId(ctx)]);
  const tz = ctx.tenant.timezone;
  const all = profileId ? await listDay(ctx, todayIn(tz), { doctorProfileId: profileId }) : [];
  const mine = all.filter((a) => a.doctorProfileId === profileId).sort((a, b) => ORDER[a.status]! - ORDER[b.status]! || (a.queueNumber ?? 999) - (b.queueNumber ?? 999) || +a.startsAt - +b.startsAt);
  const ids = [...new Set(mine.map((a) => a.patientId))];
  const [{ today: paid, debt, credit }, vitals, money, history, mainDx, th] = await Promise.all([todayMoney(ctx, ids), todayVitals(ctx, ids), moneyFormatter(), patientVisitSummaries(ctx, ids), lastMainDiagnoses(ctx, ids), getTranslations("history")]);
  const [from, freeVisits] = await Promise.all([sentBy(ctx, mine), freeVisitsOf(ctx, ids)]);
  const year = Number(todayIn(tz).slice(0, 4));
  // The doctor's own lab orders that have come back verified (optional "results_inbox" module).
  const ready = profileId && ctx.modules.has("results_inbox") ? await readyLabResults(ctx, profileId) : [];
  // What each patient came for, one button each: a study opens its own form, the consultation the visit.
  const tasks = await doctorQueueTasks(ctx, mine.map((a) => ({ appointmentId: a.id, patientId: a.patientId, sex: a.patient.sex, serviceId: a.serviceId, status: a.status })));
  const cabinet = profileId ? (await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) => tx.doctorProfile.findUnique({ where: { id: profileId }, select: { cabinet: true } })))?.cabinet : null;
  const encounters = new Map(
    (await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) => tx.encounter.findMany({ where: { appointmentId: { in: mine.map((a) => a.id) } }, select: { id: true, appointmentId: true } }))).map((e) => [e.appointmentId!, e.id]),
  );

  // One focal row, one ink button (Apple's "one primary action"): the visit in progress, else the next patient who came.
  const focusId = (mine.find((a) => a.status === "IN_PROGRESS") ?? mine.find((a) => a.status === "CHECKED_IN"))?.id;

  const canCancel = mayCancelServices(ctx);

  type Row = (typeof mine)[number];
  const groupOf = (a: Row): QueueGroup => (a.status === "IN_PROGRESS" ? "inRoom" : a.status === "CHECKED_IN" ? "waiting" : a.status === "BOOKED" ? "booked" : a.status === "COMPLETED" ? "done" : "other");
  const groups = (["inRoom", "waiting", "booked", "done", "other"] as const).map((key) => ({ key, rows: mine.filter((a) => groupOf(a) === key) }));
  const nextId = mine.find((a) => a.status === "CHECKED_IN")?.id;
  const active = mine.some((a) => a.status === "IN_PROGRESS" || a.status === "CHECKED_IN" || a.status === "BOOKED");
  const row = (a: Row) => {
              const enc = encounters.get(a.id);
              const focus = a.id === focusId;
              const money_ = paid.get(a.patientId);
              const rowTasks = tasks.get(a.id) ?? [];
              // Billed today without a form of its own (a lab test…): shown as well, so it can be taken off.
              const otherLines = rowTasks.length ? (money_?.lines ?? []).filter((l) => !rowTasks.some((x) => x.serviceId === l.serviceId)) : [];
              // What the × says about a service: its price, and what is handed back if it is already paid.
              const cancel = (name: string, serviceId: string) => {
                const l = money_?.lines.find((x) => x.serviceId === serviceId);
                return (
                  <CancelService
                    action={cancelServiceAction}
                    slug={ctx.tenant.slug}
                    name={name}
                    amount={l ? money(l.totalMinor, money_!.currency) : undefined}
                    refund={l && l.refundMinor > 0n && ctx.permissions.has("billing.refund") ? money(l.refundMinor, money_!.currency) : undefined}
                    fields={{ patientId: a.patientId, serviceId }}
                  />
                );
              };
              return (
                <li key={a.id} aria-current={focus ? "true" : undefined} className={cx("flex flex-col gap-3 border-l-[3px] px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5", QUEUE_TONE[groupOf(a)].edge)}>
                  <div className="flex min-w-0 items-start gap-3.5 sm:flex-1">
                    <div className="flex w-14 shrink-0 flex-col items-center gap-1.5">
                      <QueueNumber n={a.queueNumber} group={groupOf(a)} size={focus ? "lg" : "md"} label={a.queueNumber ? t("clinic.queue.numberLabel", { number: a.queueNumber }) : undefined} />
                      <p className="text-[0.75rem] font-medium tabular-nums text-text-2">{format.dateTime(a.startsAt, { timeStyle: "short", timeZone: tz })}</p>
                    </div>
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="text-[1rem] font-semibold">{patientName(a.patient)}</p>
                        {a.id === nextId ? <span className={cx("rounded-[6px] px-2.5 py-0.5 text-[0.78125rem] font-bold", QUEUE_TONE.waiting.tile)}>{a.calledAt ? t("clinic.call.calledBadge") : t("clinic.queue.nextBadge")}</span> : a.calledAt && a.status === "CHECKED_IN" ? <span className={cx("rounded-[6px] px-2.5 py-0.5 text-[0.78125rem] font-bold", QUEUE_TONE.waiting.tile)}>{t("clinic.call.calledBadge")}</span> : null}
                      </div>
                      <p className="text-[0.8125rem] text-text-2">
                        {t("clinic.desk.age", { age: year - a.patient.birthDate.getUTCFullYear() })} ({a.patient.birthDate.getUTCFullYear()}) · {t(`sex.${a.patient.sex}` as never)}
                        {a.patient.address ? ` · ${a.patient.address}` : ""}
                        {a.room ? ` · ${a.room.name}` : ""}
                      </p>
                      {from.has(a.id) ? <p className="text-[0.8125rem] font-semibold text-accent">{t("refer.sentBy", { doctor: from.get(a.id)! })}</p> : null}
                      <p className="text-[0.78125rem] text-text-3">
                        {(() => {
                          const h = historyBefore(history.get(a.patientId), a.startsAt);
                          return h.lastEarlier
                            ? t("clinic.patients.returning", { count: h.earlier, date: format.dateTime(h.lastEarlier.at, { dateStyle: "medium", timeZone: ctx.tenant.timezone }), doctor: h.lastEarlier.doctor })
                            : history.get(a.patientId)?.papers
                              ? t("clinic.patients.seenOnPaper", { count: history.get(a.patientId)!.papers!.count, date: format.dateTime(history.get(a.patientId)!.papers!.last, { dateStyle: "medium", timeZone: ctx.tenant.timezone }) })
                              : <span className="font-semibold text-accent">{t("clinic.patients.firstVisit")}</span>;
                        })()}
                      </p>
                      {/* A returning patient's main diagnosis: who is coming in, before opening anything */}
                      {mainDx.get(a.patientId)?.length ? (
                        <p className="text-[0.84375rem]">
                          <span className="text-text-3">{th("mainDx")}: </span>
                          <span className="font-semibold">{mainDx.get(a.patientId)!.join("; ")}</span>
                        </p>
                      ) : null}
                      {rowTasks.length && a.status !== "CANCELLED" && a.status !== "NO_SHOW" ? (
                        <div className="mt-2 flex flex-wrap gap-1.5" aria-label={t("clinic.visit.tasksLabel")}>
                          {rowTasks.map((task) => {
                            const off = canCancel && task.serviceId && !task.done;
                            return (
                              <div key={`${task.serviceId}-${task.target}`} className="flex max-w-full items-center rounded-[6px] border border-border bg-surface-2">
                                <Form action={openTaskAction} className="min-w-0 space-y-0">
                                  <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                                  <input type="hidden" name="appointmentId" value={a.id} />
                                  <input type="hidden" name="target" value={task.target} />
                                  <button className={buttonClass("ghost", "sm", cx(task.done ? "text-success!" : "text-text!", off && "pr-1.5"))}>
                                    {task.done ? <Check aria-hidden className="size-4 shrink-0" /> : task.target === "visit" ? <Stethoscope aria-hidden className="size-4 shrink-0" /> : <FileText aria-hidden className="size-4 shrink-0" />}
                                    {task.target === "visit" ? (task.name || t("clinic.visit.taskVisit")) : task.name}
                                  </button>
                                </Form>
                                {off ? cancel(task.name, task.serviceId) : null}
                              </div>
                            );
                          })}
                          {otherLines.map((l) => (
                            <div key={l.id} className="flex min-h-9 max-w-full items-center rounded-[6px] border border-border bg-surface-2 pl-3 text-[0.8125rem] font-medium">
                              <span className={cx("min-w-0 break-words", !(canCancel && l.serviceId) && "pr-3.5")}>{l.description}</span>
                              {canCancel && l.serviceId ? cancel(l.description, l.serviceId) : null}
                            </div>
                          ))}
                        </div>
                      ) : paid.get(a.patientId)?.services.length ? <p className="text-[0.8125rem] text-text-2">{paid.get(a.patientId)!.services.join(", ")}</p> : a.service ? <p className="text-[0.8125rem] text-text-2"><CatalogName name={a.service.name} /></p> : null}
                      {vitals.get(a.patientId) ? (
                        <p className="mt-1 flex flex-wrap gap-x-3 text-[0.8125rem] font-medium">
                          {vitals.get(a.patientId)!.systolic ? <span>{t("clinic.desk.bp")}: {vitals.get(a.patientId)!.systolic}/{vitals.get(a.patientId)!.diastolic ?? "—"}</span> : null}
                          {vitals.get(a.patientId)!.pulse ? <span>{t("clinic.desk.pulse")}: {vitals.get(a.patientId)!.pulse}</span> : null}
                          {vitals.get(a.patientId)!.weight ? <span>{t("clinic.desk.weight")}: {vitals.get(a.patientId)!.weight}</span> : null}
                          {vitals.get(a.patientId)!.height ? <span>{t("clinic.desk.height")}: {vitals.get(a.patientId)!.height}</span> : null}
                        </p>
                      ) : null}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        {money_?.freeVisit ? <Badge chip tone="success">{t("clinic.freeVisit.freeToday")}</Badge> : a.status === "BOOKED" || a.status === "CHECKED_IN" || a.status === "IN_PROGRESS" ? freeVisits.get(a.patientId)?.[0]?.paidOn === todayIn(tz) ? null : <FreeVisitBadge chip visits={freeVisits.get(a.patientId)} /> : null}
                        {money_?.relief ? <Badge chip tone="success">{t(money_.totalMinor === 0n ? "clinic.relief.badgeFree" : "clinic.relief.badge")}</Badge> : null}
                        {money_ && !((money_.freeVisit || money_.relief) && money_.totalMinor === 0n) ? money_.paidMinor >= money_.totalMinor ? <Badge chip tone="success">{t("clinic.desk.payPaid")}</Badge> : <Badge chip tone="warning">{t("clinic.desk.paidOf", { paid: money(money_.paidMinor, ctx.tenant.currency), total: money(money_.totalMinor, ctx.tenant.currency) })}</Badge> : null}
                        {credit.has(a.patientId) ? <Badge chip tone="accent">{t("credit.badge", { amount: money(credit.get(a.patientId)!, ctx.tenant.currency) })}</Badge> : null}
                        {(debt.get(a.patientId) ?? 0n) > 0n ? <Badge chip tone="danger">{t("clinic.desk.debtShort", { amount: money(debt.get(a.patientId)!, ctx.tenant.currency) })}</Badge> : null}
                        {(debt.get(a.patientId) ?? 0n) > 0n && mayGiveRelief(ctx) ? (
                          <Link href={`/c/${ctx.tenant.slug}/patients/${a.patientId}?relief=1#relief`} className="text-[0.8125rem] font-semibold text-accent hover:underline">{t("clinic.relief.link")}</Link>
                        ) : null}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 max-sm:[&_a]:w-full max-sm:[&_button]:w-full max-sm:[&_form]:w-full">
                    {a.status === "COMPLETED" ? (
                      <Link href={`/c/${ctx.tenant.slug}/my-queue/new?patient=${a.patientId}`} className={buttonClass("ghost", "sm")}>
                        <Plus aria-hidden className="size-4" /> {t("clinic.visit.intake.again")}
                      </Link>
                    ) : null}
                    {enc ? (
                      <Link href={`/c/${ctx.tenant.slug}/encounters/${enc}`} className={buttonClass(focus ? "primary" : "secondary", focus ? "md" : "sm")}>
                        {a.status === "COMPLETED" ? t("common.view") : t("clinic.visit.continue")}
                        {focus ? <ArrowRight aria-hidden className="size-4" /> : null}
                      </Link>
                    ) : a.status === "BOOKED" || a.status === "CHECKED_IN" ? (
                      <Form action={startVisitAction} className="space-y-0">
                        <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                        <input type="hidden" name="appointmentId" value={a.id} />
                        <button data-help={t("help.queue.start")} className={buttonClass(focus ? "primary" : "secondary", focus ? "md" : "sm")}>{t("clinic.visit.start")}</button>
                      </Form>
                    ) : null}
                  </div>
                </li>
              );
  };

  return (
    <div className="mx-auto w-full max-w-[65rem] space-y-5">
      <PageHeader title={t("clinic.visit.myQueue")} count={mine.length} description={t("clinic.visit.myQueueSubtitle")}
        action={profileId ? (
          <>
            {mayWriteTemplate(ctx, "PRESCRIPTION") ? (
              <ButtonLink href={`/c/${ctx.tenant.slug}/templates/new?kind=PRESCRIPTION`} variant="secondary">
                <Plus aria-hidden className="size-4" /> {t("templates.writeNew")}
              </ButtonLink>
            ) : null}
            <ButtonLink href={`/c/${ctx.tenant.slug}/my-queue/new`} variant={focusId ? "secondary" : "primary"}>
              <UserPlus aria-hidden className="size-4" /> {t("clinic.visit.intake.button")}
            </ButtonLink>
          </>
        ) : undefined}
      />
      {sp.finished ? (
        <Alert tone="success">
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("clinic.visit.finished")}</span>
            {/^[0-9a-f-]{36}$/.test(sp.finished) ? (
              // The papers of the visit just finished, one click away (printing comes after finishing too).
              <Link href={`/c/${ctx.tenant.slug}/encounters/${sp.finished}`} className="font-semibold underline underline-offset-2">
                {t("clinic.visit.finishedPapers")}
              </Link>
            ) : null}
          </span>
        </Alert>
      ) : null}
      {sp.ready ? <Alert tone="success">{t("clinic.visit.studyReady")}</Alert> : null}
      {!profileId ? <Alert tone="neutral">{t("clinic.mySchedule.noProfile")}</Alert> : null}
      {profileId ? (
        <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* "contents": the forms' buttons sit in this one row; a result message ("No. 2 called")
                takes a full line above them instead of pushing a button onto the next line. */}
            <Form action={callNextAction} className="contents" alertClassName="order-first basis-full">
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <span data-help={t("help.queue.next")} className="contents">
              <SubmitButton variant="secondary" disabled={!nextId} title={!nextId ? t("clinic.call.nobody") : undefined}>
                <Megaphone aria-hidden className="size-4" />
                {t("clinic.call.next")}
              </SubmitButton>
              </span>
            </Form>
            <Form action={callNextAction} className="contents" alertClassName="order-first basis-full">
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <input type="hidden" name="recall" value="1" />
              <SubmitButton variant="secondary" disabled={!mine.some((a) => a.status === "CHECKED_IN" || a.status === "IN_PROGRESS")}><RefreshCw aria-hidden className="size-4" /> {t("clinic.call.recall")}</SubmitButton>
            </Form>
          </div>
          <details className="group/cab sm:relative">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[8px] border border-border-strong bg-surface px-3 text-[0.875rem] font-medium text-text-2 hover:bg-surface-2 hover:text-text sm:min-h-10 [&::-webkit-details-marker]:hidden">
              <DoorOpen aria-hidden className="size-4" />
              <span>
                {t("clinic.call.cabinet")}: <span className="font-semibold text-text">{cabinet || "—"}</span>
              </span>
              <Pencil aria-hidden className="size-3.5 text-text-3" />
            </summary>
            <div className="animate-drop absolute inset-x-0 top-[calc(100%+6px)] z-20 min-w-[16rem] sm:left-auto sm:w-[20rem] rounded-[12px] border border-border bg-surface p-3 shadow-pop">
              <Form action={cabinetAction} className="flex items-end gap-2">
                <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                <div className="min-w-0 flex-1">
                  <TextField name="cabinet" label={t("clinic.call.cabinet")} defaultValue={cabinet ?? ""} placeholder={t("clinic.call.cabinetExample")} />
                </div>
                <SubmitButton variant="secondary">{t("common.save")}</SubmitButton>
              </Form>
            </div>
          </details>
        </div>
      ) : null}
      <LiveFresh seconds={5} />
      {ready.length > 0 ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border bg-surface-2 px-5 py-2.5">
            <FlaskConical aria-hidden className="size-4 shrink-0 text-accent" />
            <p className="text-[0.875rem] font-semibold">{t("clinic.visit.readyResults")}</p>
            <span className="text-[0.78125rem] text-text-3">{t("clinic.visit.readyResultsHint")}</span>
          </div>
          <ul className="divide-y divide-border">
            {ready.map((x) => (
              <li key={x.id}>
                <Link
                  href={x.encounterId ? `/c/${ctx.tenant.slug}/encounters/${x.encounterId}?view=full` : `/c/${ctx.tenant.slug}/lab/${x.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-2"
                >
                  <span className="min-w-0">
                    <span className="font-medium">{patientName(x.patient)}</span>
                    <span className="block text-[0.78125rem] text-text-3">{x.number} · {format.relativeTime(x.verifiedAt)}</span>
                  </span>
                  <Badge tone={x.abnormal ? "danger" : "success"}>{t(x.abnormal ? "clinic.visit.readyAbnormal" : "clinic.visit.readyNormal")}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {mine.length ? (
        <QueueSummary
          roomy
          items={(["inRoom", "waiting", "done"] as const).map((g) => ({ group: g, label: t(`clinic.desk.group.${g}`), count: groups.find((x) => x.key === g)!.rows.length }))}
        />
      ) : null}
      <Card className="overflow-hidden">
        {mine.length === 0 ? (
          <EmptyState icon={<Stethoscope className="size-6" />} title={t("clinic.visit.emptyQueue")} />
        ) : (
          <div>
            {groups.map((g) =>
              g.rows.length === 0 ? null : g.key === "other" || g.key === "done" ? (
                // Finished visits fold away while anyone is still waiting, so the work at hand stays on top.
                <details key={g.key} open={g.key === "done" && !active ? true : undefined} className="group/done border-t border-border first:border-t-0">
                  <summary className="flex cursor-pointer list-none items-center bg-surface-2 pr-4 hover:bg-tile [&::-webkit-details-marker]:hidden">
                    <span className="min-w-0 flex-1">
                      <QueueGroupHeading group={g.key} count={g.rows.length}>{t(`clinic.desk.group.${g.key}`)}</QueueGroupHeading>
                    </span>
                    <ChevronDown aria-hidden className="size-4 shrink-0 text-text-3 transition-transform group-open/done:rotate-180" />
                  </summary>
                  <ul className="divide-y divide-border">{g.rows.map(row)}</ul>
                </details>
              ) : (
                <section key={g.key} className="border-t border-border first:border-t-0">
                  <QueueGroupHeading group={g.key} count={g.rows.length}>{t(`clinic.desk.group.${g.key}`)}</QueueGroupHeading>
                  <ul className="divide-y divide-border border-t border-border">{g.rows.map(row)}</ul>
                </section>
              ),
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
