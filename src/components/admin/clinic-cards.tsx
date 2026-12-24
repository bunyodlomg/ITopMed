import { getFormatter, getTranslations } from "next-intl/server";
import { clinicLoginAction, deleteClinicAction, separateAdminAction } from "@/app/admin/actions";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { Alert, Badge, Card, CardBody, CardHeader, DescriptionList } from "@/components/ui/primitives";
import { roleLabel } from "@/lib/role-label";
import type { listClinicLogins } from "@/server/platform/clinic-logins";
import type { clinicInside } from "@/server/platform/clinic-inside";

type Logins = Awaited<ReturnType<typeof listClinicLogins>>;
type Inside = Awaited<ReturnType<typeof clinicInside>>;

/** What the owner has built in the clinic and which workplaces are really used (set-up and counts only). */
export async function ClinicInsideCard({ inside, timezone }: { inside: Inside; timezone: string }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const when = (d: Date | null) => (d ? format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }) : t("common.never"));
  const c = inside.counts;
  return (
    <Card id="inside" className="overflow-hidden">
      <CardHeader title={t("admin.inside.title")} description={t("admin.inside.hint")} />
      <CardBody className="space-y-6">
        <section aria-label={t("structure.usedTitle")}>
          <h3 className="mb-2 text-[0.875rem] font-semibold">{t("structure.usedTitle")}</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {inside.use.map((u) => (
              <li key={u.section} className="flex items-center justify-between gap-3 rounded-[var(--radius-control)] border border-border px-3 py-2 text-[0.875rem]">
                <span className="min-w-0">
                  <span className="block font-medium">{t(`structure.section.${u.section}`)}</span>
                  <span className="block text-[0.75rem] text-text-3">{u.lastAt ? when(u.lastAt) : t("structure.notUsed")}</span>
                </span>
                <Badge tone={u.count30d > 0 ? "success" : "neutral"}>{format.number(u.count30d)}</Badge>
              </li>
            ))}
          </ul>
        </section>
        <DescriptionList
          items={[
            { label: t("admin.inside.services"), value: t("admin.inside.servicesValue", { all: c.services, priced: c.priced }) },
            { label: t("admin.inside.templates"), value: format.number(c.templates) },
            { label: t("admin.inside.medicines"), value: format.number(c.medicines) },
            { label: t("admin.inside.rooms"), value: format.number(c.rooms) },
            { label: t("admin.inside.beds"), value: format.number(c.beds) },
            { label: t("admin.inside.patients"), value: format.number(c.patients) },
            { label: t("admin.inside.departments"), value: inside.departments.length ? inside.departments.map((d) => d.name).join(", ") : "—" },
          ]}
        />
      </CardBody>
      {inside.changes.length ? (
        <CardBody>
          <h3 className="mb-2 text-[0.875rem] font-semibold">{t("admin.inside.changes")}</h3>
          <ul className="space-y-1.5 text-[0.8125rem]">
            {inside.changes.map((e) => {
              const key = `auditAction.${e.action.replaceAll(".", "_")}`;
              return (
                <li key={e.id} className="flex flex-wrap justify-between gap-x-4">
                  <span className="min-w-0">
                    {t.has(key as never) ? t(key as never) : <span className="font-mono">{e.action}</span>}
                    <span className="text-text-3"> · {e.by ?? t(`auditActor.${e.actorType}` as never)}</span>
                  </span>
                  <span className="text-text-3 tabular-nums">{when(e.at)}</span>
                </li>
              );
            })}
          </ul>
        </CardBody>
      ) : null}
    </Card>
  );
}

/** Everyone who works in the clinic: login, job and last sign-in; a lost login or password is replaced from the row. */
export async function ClinicPeopleCard({ tenantId, people, logins, timezone }: { tenantId: string; people: Inside["people"]; logins: Logins; timezone: string }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  return (
    <Card id="logins">
      <CardHeader title={t("admin.inside.people")} description={t("admin.clinicLogins.hint")} />
      <ul className="divide-y divide-border pt-2">
        {people.map((m) => {
          const login = logins.find((l) => l.membershipId === m.id);
          return (
            <li key={m.id} className="px-5 py-4 sm:px-6">
              <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 text-[0.875rem]">
                <div className="min-w-0">
                  <p className="text-[0.9375rem] font-semibold">
                    {m.name} {m.active ? null : <Badge tone="warning">{t("status.SUSPENDED")}</Badge>}
                  </p>
                  <p className="text-text-2">
                    {m.roleKeys.map((k) => roleLabel(t as never, k)).join(", ")}
                    {m.specialty ? <span> · {t(`specialties.${m.specialty}` as never)}</span> : null}
                  </p>
                </div>
                <dl className="grid shrink-0 grid-cols-[auto_1fr] gap-x-3 text-[0.8125rem]">
                  <dt className="text-text-3">{t("admin.clinicLogins.login")}</dt>
                  <dd className="break-all font-mono">{m.login}</dd>
                  <dt className="text-text-3">{t("admin.inside.lastLogin")}</dt>
                  <dd>{m.lastLoginAt ? format.dateTime(m.lastLoginAt, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }) : t("common.never")}</dd>
                </dl>
              </div>
              {login ? (
                <details className="mt-2">
                  <summary className="inline-flex min-h-9 cursor-pointer items-center text-[0.8125rem] font-medium text-accent">{t("admin.clinicLogins.change")}</summary>
                  <Form action={clinicLoginAction} className="mt-2 space-y-3 rounded-[10px] bg-surface-2 p-4">
                    <input type="hidden" name="tenantId" value={tenantId} />
                    <input type="hidden" name="membershipId" value={m.id} />
                    <div className="grid gap-3 sm:grid-cols-2">
                      <TextField name="username" label={t("admin.clinicLogins.login")} defaultValue={login.username} autoComplete="off" required />
                      <TextField name="password" label={t("admin.clinicLogins.password")} hint={t("admin.clinicLogins.passwordHint")} autoComplete="new-password" />
                    </div>
                    <SubmitButton variant="secondary">{t("admin.clinicLogins.save")}</SubmitButton>
                  </Form>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** Shown while one person is both the clinic's admin and its doctor: gives the admin a login of their own. */
export async function SeparateAdminCard({ tenantId, people }: { tenantId: string; people: Inside["people"] }) {
  const t = await getTranslations();
  const both = people.filter((m) => m.active && m.roleKeys.some((k) => k === "clinic_owner" || k === "clinic_admin") && m.roleKeys.some((k) => k === "doctor" || k === "head_doctor"));
  if (!both.length) return null;
  return (
    <Card id="separate-admin">
      <CardHeader title={t("admin.inside.separateTitle")} description={t("admin.inside.separateHint")} />
      <CardBody className="space-y-5">
        {both.map((m) => (
          <Form key={m.id} action={separateAdminAction} className="space-y-3 border-t border-border pt-4 first:border-t-0 first:pt-0">
            <input type="hidden" name="tenantId" value={tenantId} />
            <input type="hidden" name="membershipId" value={m.id} />
            <p className="text-[0.875rem]">{t("admin.inside.separateWho", { name: m.name, roles: m.roleKeys.filter((k) => k !== "clinic_owner" && k !== "clinic_admin").map((k) => roleLabel(t as never, k)).join(", ") })}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <TextField name="fullName" label={t("admin.inside.adminName")} autoComplete="off" required />
              <TextField name="username" label={t("admin.inside.adminLogin")} autoComplete="off" required />
              <TextField name="password" label={t("admin.inside.adminPassword")} hint={t("admin.inside.adminPasswordHint")} autoComplete="new-password" required />
            </div>
            <SubmitButton>{t("admin.inside.separate")}</SubmitButton>
          </Form>
        ))}
      </CardBody>
    </Card>
  );
}

/** Deleting a clinic for good: its address is typed; one with patients is archived first. */
export async function DeleteClinicCard({ tenantId, slug, patients, people, archived }: { tenantId: string; slug: string; patients: number; people: number; archived: boolean }) {
  const t = await getTranslations("admin.deleteClinic");
  return (
    <Card id="delete">
      <CardHeader title={t("title")} description={t("hint")} />
      <CardBody>
        {patients > 0 && !archived ? (
          <Alert tone="warning">{t("archiveFirst", { patients })}</Alert>
        ) : (
          <details>
            <summary className="cursor-pointer text-[0.875rem] font-medium text-danger">{t("open")}</summary>
            <Form action={deleteClinicAction} className="mt-3 space-y-3">
              <input type="hidden" name="tenantId" value={tenantId} />
              <Alert tone="danger">{t("warning", { patients, people })}</Alert>
              <TextField name="confirm" label={t("confirm", { slug })} autoComplete="off" required />
              <SubmitButton variant="danger" full>{t("submit")}</SubmitButton>
            </Form>
          </details>
        )}
      </CardBody>
    </Card>
  );
}
