import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthLayout } from "@/components/shell/auth-layout";
import { clinicPublicLogo } from "@/server/telegram/clinic-bot";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { Alert } from "@/components/ui/primitives";
import { getPatientPrincipal, getPortalTenant, PORTAL_RETURN } from "@/server/portal/guards";
import { portalLoginAction } from "../../../portal-actions";

export default async function PortalLoginPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ activated?: string; then?: string }> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const tenant = await getPortalTenant(slug);
  if (!tenant) notFound();
  const p = await getPatientPrincipal();
  const then = sp.then && PORTAL_RETURN.has(sp.then) ? sp.then : "";
  if (p && p.tenant.id === tenant.id) redirect(`/p/${tenant.slug}${then ? `/${then}` : ""}`);
  const t = await getTranslations();
  return (
    <AuthLayout logo={await clinicPublicLogo(tenant.slug)} staff={false} eyebrow={tenant.name} title={t("portal.login.title")} subtitle={t("portal.login.subtitle")}>
      {sp.activated ? (
        <div className="mb-5">
          <Alert tone="success">{t("portal.activate.done")}</Alert>
        </div>
      ) : null}
      <Form action={portalLoginAction}>
        <input type="hidden" name="$slug" value={tenant.slug} />
        {then ? <input type="hidden" name="then" value={then} /> : null}
        <TextField name="phone" type="tel" label={t("portal.phone")} hint={t("portal.phoneHint")} autoComplete="username" inputMode="tel" placeholder="+998 90 123 45 67" required autoFocus />
        <TextField name="password" type="password" label={t("auth.password")} autoComplete="current-password" required />
        <SubmitButton full>{t("auth.submit")}</SubmitButton>
      </Form>
      <div className="mt-6 space-y-2 text-center text-[0.84375rem] text-text-2">
        <p>
          {t("portal.login.firstTime")}{" "}
          <Link href={`/p/${tenant.slug}/activate`} className="font-medium text-accent hover:underline">
            {t("portal.login.activate")}
          </Link>
        </p>
        <p className="text-[0.78125rem] text-text-3">{t("portal.login.forgot")}</p>
      </div>
    </AuthLayout>
  );
}
