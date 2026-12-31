import { Check, UserPlus } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { CatalogName } from "@/components/catalog-name";
import { WorkerForm } from "@/components/worker-form";
import { Drawer } from "@/components/ui/drawer";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass } from "@/components/ui/primitives";
import { PageTabs, activeTab } from "@/components/ui/toolbar";
import { roleLabel } from "@/lib/role-label";
import { requireClinic } from "@/server/auth/guards";
import { usualDayStart } from "@/server/clinic/doctors";
import { listKits } from "@/server/clinic/kits/install";
import { listClinicModules } from "@/server/clinic/practice";
import { WORKPLACES, WORK_DAYS, workplaces } from "@/server/clinic/structure";
import { SPECIALTIES } from "@/server/scheduling/specialties";
import { suggestPassword } from "@/server/security/password";
import { moduleAction } from "../../../practice-actions";
import { installKitAction } from "../../../structure-actions";

type Search = { add?: string; field?: string; tab?: string };
const TABS = ["places", "departments", "parts"] as const;

/** The owner builds the clinic here: workplaces and who works in them, departments by field, parts of the program. */
export default async function StructurePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<Search> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ctx = await requireClinic(slug, "clinic.settings.read");
  const [t, format, places, { kits, departments }, modules] = await Promise.all([getTranslations(), getFormatter(), workplaces(ctx), listKits(ctx), listClinicModules(ctx)]);
  const canBuild = ctx.permissions.has("clinic.settings.manage");
  const canAdd = ctx.permissions.has("staff.manage");
  const path = `/c/${ctx.tenant.slug}/structure`;
  const when = (d: Date | null) => (d ? format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.tenant.timezone }) : t("structure.notUsed"));
  const tab = activeTab(sp.tab, TABS);
  // The side panel opens over the part it was opened from.
  const here = tab === TABS[0] ? path : `${path}?tab=${tab}`;
  const add = WORKPLACES.find((w) => w === sp.add);
  const dayStart = canAdd && add ? await usualDayStart(ctx) : "";
  const field = SPECIALTIES.find((s) => s === sp.field);
  const moduleOf = (key: string) => modules.find((m) => m.key === key);
  const spec = (s: string) => t(`specialties.${s}` as never);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("structure.title")}
        description={t("structure.subtitle")}
        action={
          canAdd ? (
            <ButtonLink href={`${path}?add=doctor`} scroll={false}>
              <UserPlus aria-hidden className="size-4" />
              {t("structure.addWorker")}
            </ButtonLink>
          ) : null
        }
      />

      <PageTabs label={t("common.pageParts")} active={tab} path={path} tabs={TABS.map((k) => ({ key: k, label: t(`structure.tabs.${k}`) }))} />

      {tab === "places" ? (
        <>
      <Card>
        <CardHeader title={t("structure.placesTitle")} description={t("structure.placesHint")} />
        <CardBody>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {places.map((p) => {
              const m = p.module ? moduleOf(p.module) : null;
              return (
                <li key={p.section} className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-border p-4 text-[0.875rem]">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold">{t(`structure.section.${p.section}`)}</h3>
                    <Badge tone={!p.on ? "neutral" : p.count30d > 0 ? "success" : "neutral"}>{!p.on ? t("clinic.modules.off") : p.count30d > 0 ? t("structure.inUse") : t("structure.idle")}</Badge>
                  </div>
                  <p className="text-[0.8125rem] text-text-2">
                    {t("structure.last")}: {when(p.lastAt)}
                    {p.count30d > 0 ? <span className="block">{t("structure.count", { count: p.count30d })}</span> : null}
                  </p>
                  <p className="min-w-0 break-words text-[0.8125rem]">{p.people.length ? p.people.join(", ") : <span className="text-text-3">{t("structure.nobody")}</span>}</p>
                  <div className="mt-auto flex flex-wrap gap-2 pt-1">
                    {canAdd && p.on ? (
                      <Link href={`${path}?add=${p.role}`} scroll={false} className={buttonClass("secondary", "sm")}>
                        {t("structure.addHere")}
                      </Link>
                    ) : null}
                    {canBuild && m && !p.on && m.inPlan ? (
                      <Form action={moduleAction} className="space-y-0">
                        <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                        <input type="hidden" name="module" value={m.key} />
                        <input type="hidden" name="op" value="on" />
                        <SubmitButton size="sm">{t("clinic.modules.turnOn")}</SubmitButton>
                      </Form>
                    ) : null}
                    {m && !p.on && !m.inPlan ? <span className="text-[0.8125rem] text-text-3">{t("clinic.modules.notInPlan")}</span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </CardBody>
      </Card>
        </>
      ) : null}

      {tab === "departments" ? (
        <>
      <Card>
        <CardHeader title={t("structure.departmentsTitle")} description={t("structure.departmentsHint")} action={<ButtonLink href={`/c/${ctx.tenant.slug}/facilities`} variant="secondary">{t("nav.facilities")}</ButtonLink>} />
        {departments.length === 0 ? (
          <EmptyState title={t("structure.noDepartments")} description={t("structure.noDepartmentsHint")} />
        ) : (
          <ul className="divide-y divide-border">
            {departments.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 text-[0.875rem]">
                <div className="min-w-0">
                  <p className="font-medium"><CatalogName name={d.name} /></p>
                  <p className="break-words text-[0.8125rem] text-text-2">
                    {t("structure.departmentServices", { count: d.services })} · {d.doctors.length ? d.doctors.join(", ") : t("structure.noDoctors")}
                  </p>
                </div>
                {canAdd ? (
                  <Link href={`${path}?tab=departments&add=doctor${d.specialty ? `&field=${d.specialty}` : ""}`} scroll={false} className={buttonClass("secondary", "sm")}>
                    {t("structure.addDoctor")}
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card id="fields">
        <CardHeader title={t("structure.kitsTitle")} description={t("structure.kitsHint")} />
        <CardBody className="space-y-4">
          <Alert tone="neutral">{t("structure.kitsNote")}</Alert>
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {kits.map((k) => (
              <li key={k.key} className="flex flex-col gap-3 rounded-[var(--radius-control)] border border-border p-4 text-[0.875rem]">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="font-semibold">{spec(k.key)}</h3>
                  {k.installed ? (
                    <Badge tone="success">
                      <Check aria-hidden className="size-3.5" /> {t("structure.opened")}
                    </Badge>
                  ) : null}
                </div>
                <p className="text-[0.8125rem] text-text-2">{t("structure.kitCounts", { services: k.services.length, forms: k.forms.length + k.notes, medicines: k.medicines })}</p>
                <details className="text-[0.8125rem]">
                  <summary className="cursor-pointer font-medium text-accent">{t("structure.whatInside")}</summary>
                  <div className="mt-2 space-y-2">
                    <p className="font-medium">{t("nav.services")}</p>
                    <ul className="list-disc space-y-0.5 pl-5 text-text-2">{k.services.map((s) => <li key={s}><CatalogName name={s} /></li>)}</ul>
                    {k.forms.length ? (
                      <>
                        <p className="font-medium">{t("structure.forms")}</p>
                        <ul className="list-disc space-y-0.5 pl-5 text-text-2">{k.forms.map((s) => <li key={s}><CatalogName name={s} /></li>)}</ul>
                      </>
                    ) : null}
                    <p className="text-text-2">
                      {t("setup.modulesOn")}: {k.modules.map((m) => t(`modules.${m}` as never)).join(", ")}
                    </p>
                  </div>
                </details>
                {canBuild ? (
                  <Form action={installKitAction} className="mt-auto space-y-2">
                    <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                    <input type="hidden" name="field" value={k.key} />
                    <SubmitButton size="sm" variant="secondary">{t(k.installed ? "structure.refill" : "structure.open")}</SubmitButton>
                  </Form>
                ) : null}
              </li>
            ))}
          </ul>
        </CardBody>
      </Card>
        </>
      ) : null}

      {tab === "parts" ? (
        <>
      <Card>
        <CardHeader title={t("clinic.modules.title")} description={t("clinic.modules.hint")} />
        <ul className="divide-y divide-border">
          {modules.map((m) => (
            <li key={m.key} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
              <div className="min-w-0">
                <p className="text-[0.90625rem] font-medium">{t(`modules.${m.key}` as never)}</p>
                <p className="text-[0.8125rem] text-text-2">{t(`moduleHint.${m.key}` as never)}</p>
              </div>
              <div className="flex items-center gap-2">
                {!m.inPlan && !m.enabled ? <Badge>{t("clinic.modules.notInPlan")}</Badge> : <Badge tone={m.enabled ? "success" : "neutral"}>{t(m.enabled ? "clinic.modules.on" : "clinic.modules.off")}</Badge>}
                {canBuild && (m.enabled || m.inPlan) ? (
                  <Form action={moduleAction} className="space-y-1">
                    <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                    <input type="hidden" name="module" value={m.key} />
                    <input type="hidden" name="op" value={m.enabled ? "off" : "on"} />
                    <SubmitButton variant="secondary" size="sm">{t(m.enabled ? "clinic.modules.turnOff" : "clinic.modules.turnOn")}</SubmitButton>
                  </Form>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </Card>
        </>
      ) : null}

      {canAdd && add ? (
        <Drawer title={t("structure.addWorker")} description={t("clinic.staff.addHint")} closeHref={here}>
          <WorkerForm
            key={`${add}:${field ?? ""}`}
            slug={ctx.tenant.slug}
            workplace={add}
            specialty={field ?? ""}
            password={suggestPassword()}
            workplaces={WORKPLACES.map((w) => ({ value: w, label: roleLabel(t as never, w) }))}
            specialties={[{ value: "", label: "—" }, ...SPECIALTIES.map((s) => ({ value: s, label: spec(s) }))]}
            dayStart={dayStart}
            days={WORK_DAYS.map((d) => ({ value: d, label: t(`structure.days.${d}`) }))}
          />
        </Drawer>
      ) : null}
    </div>
  );
}
