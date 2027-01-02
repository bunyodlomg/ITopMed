import { createHash } from "node:crypto";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ADMIN_SECTIONS, adminPlace, inMode } from "./mode-pages";
import { roleLabel } from "@/lib/role-label";
import { AppShell } from "@/components/shell/app-shell";
import type { NavItem } from "@/components/shell/nav-links";
import { requireClinic } from "@/server/auth/guards";
import type { Permission } from "@/server/authz/permissions";
import { clinicLogoUrl } from "@/server/clinic/branding";
import { DOCTOR_ROLE_KEYS } from "@/server/clinic/doctors";
import { clinicLogoutAction } from "../../clinic-actions";
import { moneyFormatter } from "@/components/money";
import { Alert } from "@/components/ui/primitives";
import { subscriptionDue } from "@/server/clinic/subscription";
import { currentWorkMode, switchableModes } from "@/server/clinic/work-mode";
import { ModeSwitch } from "@/components/shell/mode-switch";
import { OfflineScope } from "@/components/offline-sync";
import { setWorkModeAction } from "../../clinic-actions";

/** The browser tab says the clinic's name and shows its logo ("Bugungi bemorlarim · Farhod MedServis"). */
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const name = ctx.tenant.name;
  // itm-owner: whose saved copy this page is (the service worker keeps pages for offline use per user + clinic).
  return { title: { absolute: name, template: `%s · ${name}` }, icons: { icon: clinicLogoUrl(ctx) }, appleWebApp: { title: name }, other: { "itm-owner": offlineOwnerOf(ctx) } };
}

export default async function ClinicLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const t = await getTranslations();
  const base = `/c/${ctx.tenant.slug}`;
  const can = (p: Permission) => ctx.permissions.has(p);
  const isDoctor = ctx.roleKeys.some((r) => (DOCTOR_ROLE_KEYS as readonly string[]).includes(r));

  const mode = await currentWorkMode(ctx);
  const modes = switchableModes(ctx);

  // Navigation is derived from permissions; every page re-checks on the server.
  const all: NavItem[] = [
    { href: base, label: t("nav.dashboard"), icon: "dashboard", group: "daily" as const, exact: true },
    ...(can("queue.manage") ? [{ href: `${base}/desk`, label: t("nav.desk"), icon: "desk" as const, group: "daily" as const }] : []),
    ...(can("billing.payment") && can("billing.read") ? [{ href: `${base}/checkout`, label: t("nav.checkout"), icon: "cash" as const, group: "daily" as const }] : []),
    ...(isDoctor && can("emr.write") ? [{ href: `${base}/my-queue`, label: t("nav.myQueue"), icon: "visits" as const, group: "care" as const }] : []),
    ...(can("vitals.write") && !isDoctor ? [{ href: `${base}/nurse`, label: t("nav.nurse"), icon: "nurse" as const, group: "care" as const }] : []),
    ...(can("patients.read") ? [{ href: `${base}/patients`, label: t("nav.patients"), icon: "patients" as const, group: "daily" as const }] : []),
    ...(can("queue.manage") ? [{ href: `${base}/queue`, label: t("nav.queue"), icon: "queue" as const, group: "daily" as const }] : []),
    ...(can("appointments.manage") ? [{ href: `${base}/appointments`, label: t("nav.appointments"), icon: "booking" as const, group: "daily" as const }] : []),
    ...(can("appointments.manage") || can("queue.manage") ? [{ href: `${base}/recall`, label: t("nav.recall"), icon: "call" as const, group: "clinic" as const }, { href: `${base}/feedback`, label: t("nav.feedback"), icon: "feedback" as const, group: "clinic" as const }] : can("clinic.settings.read") ? [{ href: `${base}/feedback`, label: t("nav.feedback"), icon: "feedback" as const, group: "clinic" as const }] : []),
    ...(can("diagnostics.record") && can("emr.read") ? [{ href: `${base}/studies`, label: t("nav.studies"), icon: "activity" as const, group: "care" as const }] : []),
    ...(can("prescriptions.write") || can("medicines.manage") ? [{ href: `${base}/medicines`, label: t("nav.medicines"), icon: "pill" as const, group: "care" as const }] : []),
    ...(can("lab.read") || can("lab.process") ? [{ href: `${base}/lab`, label: t("nav.lab"), icon: "lab" as const, group: "care" as const }] : []),
    ...((isDoctor && can("emr.read")) || can("emr.read_all") ? [{ href: `${base}/dispensary`, label: t("nav.dispensary"), icon: "activity" as const, group: "care" as const }] : []),
    ...((isDoctor && can("emr.read")) || can("emr.read_all") ? [{ href: `${base}/analysis`, label: t("nav.analysis"), icon: "reports" as const, group: "care" as const }] : []),
    ...(can("inpatient.manage") || can("inpatient.care") ? [{ href: `${base}/inpatient`, label: t("nav.inpatient"), icon: "bed" as const, group: "care" as const }] : []),
    ...(isDoctor ? [{ href: `${base}/my-schedule`, label: t("nav.mySchedule"), icon: "calendar" as const, group: "care" as const }] : []),
    ...(isDoctor ? [{ href: `${base}/my-earnings`, label: t("nav.myEarnings"), icon: "cash" as const, group: "finance" as const }] : []),
    ...(can("billing.read") ? [{ href: `${base}/billing`, label: t("nav.billing"), icon: "billing" as const, group: "finance" as const }] : []),
    ...(can("billing.read") ? [{ href: `${base}/payment-plans`, label: t("nav.paymentPlans"), icon: "booking" as const, group: "finance" as const }] : []),
    ...(can("cash.shift") ? [{ href: `${base}/cash`, label: t("nav.cash"), icon: "cash" as const, group: "finance" as const }] : []),
    ...(can("finance.manage") ? [{ href: `${base}/expenses`, label: t("nav.expenses"), icon: "expenses" as const, group: "finance" as const }] : []),
    ...(can("finance.manage") ? [{ href: `${base}/payouts`, label: t("nav.payouts"), icon: "staff" as const, group: "finance" as const }] : []),
    ...(can("finance.reports") || can("queue.manage") || can("reports.operational") || (can("cash.shift") && can("billing.read")) ? [{ href: `${base}/day-report`, label: t("nav.dayReport"), icon: "reports" as const, group: "finance" as const }] : []),
    ...(can("finance.reports") || can("reports.operational") ? [{ href: `${base}/reports`, label: t("nav.reports"), icon: "reports" as const, group: "finance" as const }] : []),
    ...(can("schedules.read") ? [{ href: `${base}/doctors`, label: t("nav.doctors"), icon: "doctors" as const, group: "clinic" as const }] : []),
    ...(can("services.read") ? [{ href: `${base}/services`, label: t("nav.services"), icon: "services" as const, group: "clinic" as const }] : []),
    ...(can("inventory.read") || can("inventory.dispense") ? [{ href: `${base}/inventory`, label: t("nav.inventory"), icon: "inventory" as const, group: "clinic" as const }] : []),
    ...(can("hr.read") ? [{ href: `${base}/hr`, label: t("nav.hr"), icon: "hr" as const, group: "clinic" as const }] : []),
    ...(can("staff.read") ? [{ href: `${base}/staff`, label: t("nav.team"), icon: "staff" as const, group: "clinic" as const }] : []),
    ...(can("audit.read") ? [{ href: `${base}/control`, label: t("nav.control"), icon: "shield" as const, group: "admin" as const }] : []),
    ...(can("clinic.settings.read") ? [{ href: `${base}/structure`, label: t("nav.structure"), icon: "clinics" as const, group: "clinic" as const }] : []),
    ...(can("clinic.settings.read") ? [{ href: `${base}/settings`, label: t("nav.settings"), icon: "settings" as const, group: "admin" as const }] : []),
    // A doctor writes their own treatment templates: with their daily work, not among the settings.
    ...(can("clinic.settings.read") || can("emr.write") ? [{ href: `${base}/templates`, label: t("nav.templates"), icon: "activity" as const, group: can("clinic.settings.read") ? ("admin" as const) : ("care" as const) }] : []),
    ...(can("clinic.settings.read") ? [{ href: `${base}/facilities`, label: t("nav.facilities"), icon: "facilities" as const, group: "admin" as const }] : []),
    ...(can("clinic.settings.read") ? [{ href: `${base}/branches`, label: t("nav.branches"), icon: "branches" as const, group: "admin" as const }] : []),
    ...(can("roles.manage") ? [{ href: `${base}/roles`, label: t("nav.roles"), icon: "roles" as const, group: "admin" as const }] : []),
    ...(can("clinic.settings.read") ? [{ href: `${base}/integrations`, label: t("nav.integrations"), icon: "integrations" as const, group: "admin" as const }] : []),
    ...(can("support_access.decide") ? [{ href: `${base}/support-access`, label: t("nav.supportAccess"), icon: "support" as const, group: "admin" as const }] : []),
    ...(can("audit.read") ? [{ href: `${base}/audit`, label: t("nav.clinicAudit"), icon: "audit" as const, group: "admin" as const }] : []),
  ];
  // Help mode: what each screen is for (shown when the user turns help on and points at it).
  const HELP_KEY: Record<string, string> = { "": "dashboard", desk: "desk", checkout: "checkout", inpatient: "inpatient", recall: "recall", feedback: "feedback", "payment-plans": "paymentPlans", payouts: "payouts", "my-queue": "myQueue", nurse: "nurse", patients: "patients", queue: "queue", appointments: "appointments", studies: "studies", medicines: "medicines", lab: "lab", dispensary: "dispensary", analysis: "analysis", "my-schedule": "mySchedule", "my-earnings": "myEarnings", billing: "billing", cash: "cash", expenses: "expenses", structure: "structure", "day-report": "dayReport", reports: "reports", doctors: "doctors", services: "services", inventory: "inventory", hr: "hr", staff: "team", control: "control", settings: "settings", templates: "templates", facilities: "facilities", branches: "branches", roles: "roles", integrations: "integrations", "support-access": "supportAccess", audit: "clinicAudit" };
  const help = Object.fromEntries(
    all.flatMap((i) => {
      const key = HELP_KEY[i.href === base ? "" : i.href.slice(base.length + 1)];
      return key ? [[i.href, t(`help.nav.${key}` as never)]] : [];
    }),
  );
  const groupLabel: Record<string, string> = { daily: t("nav.groupDaily"), care: t("nav.groupCare"), finance: t("nav.groupFinance"), clinic: t("nav.groupClinic"), admin: t("nav.groupAdmin") };
  // Each work mode shows only its own screens (a view choice; pages still check permissions).
  const pageOf = (i: NavItem) => (i.href === base ? "" : i.href.slice(base.length + 1));
  const own = all.filter((i) => inMode(mode, pageOf(i)));
  // Administrators: the same pages under nine named sections, the main page of each first.
  const wide = mode === "admin";
  const nav = wide
    ? own
        .flatMap((i) => {
          const at = adminPlace(pageOf(i));
          // Beside each other as tabs, the two cash screens need names that tell them apart.
          const page = pageOf(i);
          const label = page === "checkout" || page === "cash" ? t(`clinic.financeNav.${page}`) : i.label;
          return at ? [{ item: { ...i, label, group: at.section }, order: at.order }] : [];
        })
        .sort((a, b) => a.order - b.order)
        .map((x) => x.item)
    : own;
  const primary = wide ? ["", "desk", "checkout", "patients", "staff", "services", "reports"].flatMap((p) => nav.filter((i) => pageOf(i) === p)) : nav;
  // Subscription payment overdue: only those who manage the clinic see it.
  const due = await subscriptionDue(ctx);
  const money = due ? await moneyFormatter() : null;
  const offlineOwner = offlineOwnerOf(ctx);
  return (
    <AppShell
      context={ctx.tenant.name}
      logo={ctx.tenant.hasLogo ? clinicLogoUrl(ctx) : null}
      nav={nav}
      wide={wide}
      navGroups={wide ? ADMIN_SECTIONS.map((s) => ({ id: s.id, label: t(s.label), icon: s.icon, line: true })) : [
        { id: "daily", label: t("nav.groupDaily"), icon: "dashboard" },
        { id: "care", label: t("nav.groupCare"), icon: "services" },
        { id: "finance", label: t("nav.groupFinance"), icon: "cash" },
        { id: "clinic", label: t("nav.groupClinic"), icon: "clinics" },
        { id: "admin", label: t("nav.groupAdmin"), collapsible: true, icon: "settings" },
      ]}
      user={{ name: ctx.principal.user.fullName, detail: ctx.roleKeys.map((r) => roleLabel(t as never, r)).join(", ") }}
      signOut={clinicLogoutAction}
      securityHref={`/account/security?next=${encodeURIComponent(base)}`}
      printersHref={`${base}/printers`}
      primary={primary.slice(0, 4)}
      help={help}
      palette={{
        // Every screen the user may open (not only this work mode's), so nothing is ever "lost".
        pages: [...all.map((i) => ({ href: i.href, label: i.label, icon: i.icon, group: groupLabel[i.group ?? "daily"] })), { href: `${base}/printers`, label: t("printers.title"), icon: "printer" as const, group: groupLabel.admin }],
        actions: can("patients.create") ? [{ href: `${base}/patients/new`, label: t("palette.newPatient"), icon: "patients" }] : [],
        patientSearchUrl: can("patients.read") ? `${base}/patients/search` : undefined,
        patientHref: `${base}/patients`,
      }}
      modeSwitch={
        modes.length === 2 && (mode === "doctor" || mode === "admin") ? (
          <ModeSwitch slug={ctx.tenant.slug} mode={mode} action={setWorkModeAction} labels={{ doctor: t("workMode.doctor"), admin: t("workMode.admin"), group: t("workMode.group") }} />
        ) : undefined
      }
    >
      {due && money ? (
        <div className="mb-6" role="status">
          <Alert tone="warning" title={t("clinic.subscription.overdueTitle")}>
            {t("clinic.subscription.overdueBody", { amount: money(due.debtMinor, due.currency), date: due.suspendOn ? due.suspendOn.toISOString().slice(0, 10) : "—" })}
          </Alert>
        </div>
      ) : null}
      <OfflineScope owner={offlineOwner} warm={nav.filter((i) => !NOT_PREFETCHED.some((p) => i.href.endsWith(`/${p}`))).map((i) => i.href)}>{children}</OfflineScope>
    </AppShell>
  );
}

/**
 * Screens whose opening is audited as a view (dispensary worklist): never fetched in the
 * background for offline use, so the audit trail only shows real views. They are still
 * kept on the device once the user really opens them.
 */
const NOT_PREFETCHED = ["dispensary"];

/** Records and page copies kept on a device for offline use belong to this user in this clinic only (an opaque hash, not an ID). */
function offlineOwnerOf(ctx: { tenant: { id: string }; principal: { user: { id: string } } }): string {
  return createHash("sha256").update(`itm-offline:${ctx.tenant.id}:${ctx.principal.user.id}`).digest("base64url").slice(0, 32);
}
