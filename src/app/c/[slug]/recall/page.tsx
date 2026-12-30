import { CalendarPlus, PhoneCall } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { formatBirthDate, patientName } from "@/components/patients";
import { Form, SubmitButton } from "@/components/ui/form";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, Table, Td, Th, buttonClass } from "@/components/ui/primitives";
import { FilterChips } from "@/components/ui/toolbar";
import { explainCode } from "@/server/auth/explain";
import { requireClinic } from "@/server/auth/guards";
import { ABSENT_DAYS, INVITE_LISTS, RECALL_LISTS, recallList, recallReach, type RecallList } from "@/server/patients/recall";
import { INVITE_EVERY_DAYS } from "@/server/notifications/notifications";
import { inviteAction } from "../../../inpatient-actions";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

/** Whom to call back today: ready lists with the phone number and booking one click away. */
export default async function RecallPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ list?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("queue.manage") && !ctx.permissions.has("appointments.manage")) explainCode(ctx.tenant.slug, "errors.noPermission", "appointments.manage");
  const sp = await searchParams;
  const offered = RECALL_LISTS.filter((l) => l !== "debt" || ctx.permissions.has("billing.read"));
  const list: RecallList = offered.find((l) => l === sp.list) ?? "absent";
  const [t, format, money, { rows, total }] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), recallList(ctx, list)]);
  const base = `/c/${ctx.tenant.slug}`;
  const reach = rows.length && INVITE_LISTS.includes(list) && ctx.permissions.has("appointments.manage") ? await recallReach(ctx, list, rows.map((r) => r.id)) : null;
  const births = await Promise.all(rows.map((p) => formatBirthDate(p.birthDate, p.birthYearOnly)));
  const debts = list === "debt" || rows.some((r) => r.debtMinor);

  return (
    <div className="space-y-6">
      <Fresh />
      <PageHeader title={t("recall.title")} description={t("recall.subtitle")} />
      <FilterChips label={t("recall.lists")} chips={offered.map((l) => ({ label: t(`recall.list.${l}` as never), href: l === "absent" ? `${base}/recall` : `${base}/recall?list=${l}`, active: l === list }))} />
      {reach && !reach.off ? (
        <Card>
          <CardHeader title={t("recall.inviteTitle")} description={t("recall.inviteHint", { days: INVITE_EVERY_DAYS })} />
          <CardBody className="space-y-3">
            <p className="text-[0.875rem]">
              {t("recall.inviteReady", { ready: reach.ready, total: rows.length })}
              {reach.recent ? <span className="text-text-2"> {t("recall.inviteRecent", { count: reach.recent, days: INVITE_EVERY_DAYS })}</span> : null}
            </p>
            {reach.ready ? (
              <details>
                <summary className={buttonClass("secondary", "sm", "w-fit cursor-pointer list-none")}>{t("recall.invite")}</summary>
                <div className="mt-3 space-y-3 rounded-[var(--radius-tile)] border border-border bg-surface-2 p-4">
                  <p className="text-[0.875rem]">{t("recall.inviteConfirm", { count: reach.ready })}</p>
                  <Form action={inviteAction} className="space-y-2">
                    <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                    <input type="hidden" name="list" value={list} />
                    <SubmitButton size="sm">{t("recall.inviteSend")}</SubmitButton>
                  </Form>
                </div>
              </details>
            ) : null}
          </CardBody>
        </Card>
      ) : null}
      <Card className="overflow-hidden">
        <CardHeader title={t(`recall.list.${list}` as never)} description={`${t(`recall.hint.${list}` as never, { days: ABSENT_DAYS } as never)} ${t("recall.shown", { shown: rows.length, total })}`} />
        {rows.length === 0 ? (
          <EmptyState icon={<PhoneCall className="size-6" />} title={t("recall.empty")} />
        ) : (
          <Table caption={t(`recall.list.${list}` as never)}>
            <thead>
              <tr>
                <Th>{t("inpatient.patient")}</Th>
                <Th>{t("recall.phone")}</Th>
                <Th>{t("recall.birth")}</Th>
                <Th>{t("recall.lastVisit")}</Th>
                {list === "no_show" ? <Th>{t("recall.noShows")}</Th> : null}
                {debts ? <Th>{t("recall.debt")}</Th> : null}
                {ctx.permissions.has("appointments.manage") ? <Th><span className="sr-only">{t("clinic.patients.book")}</span></Th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => (
                <tr key={p.id}>
                  <Td>
                    <Link href={`${base}/patients/${p.id}`} className="font-medium hover:text-accent">{patientName(p)}</Link>
                    <p className="text-[0.78125rem] text-text-3">{p.mrn}</p>
                  </Td>
                  <Td label={t("recall.phone")}>{p.phone ? <a href={`tel:${p.phone}`} className="whitespace-nowrap text-accent-hover">{p.phone}</a> : "—"}</Td>
                  <Td label={t("recall.birth")}>{births[i]}</Td>
                  <Td label={t("recall.lastVisit")}>{p.lastVisit ? format.dateTime(p.lastVisit, { dateStyle: "medium", timeZone: ctx.tenant.timezone }) : "—"}</Td>
                  {list === "no_show" ? <Td label={t("recall.noShows")}>{p.noShows}</Td> : null}
                  {debts ? <Td label={t("recall.debt")}>{p.debtMinor ? money(p.debtMinor, ctx.tenant.currency) : "—"}</Td> : null}
                  {ctx.permissions.has("appointments.manage") ? (
                    <Td>
                      <Link href={`${base}/appointments?patient=${p.id}`} className={buttonClass("secondary", "sm")}>
                        <CalendarPlus aria-hidden className="size-4" />
                        {t("clinic.patients.book")}
                      </Link>
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
