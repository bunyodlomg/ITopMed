import { User } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { AuthLayout } from "@/components/shell/auth-layout";
import { Form, PasswordField, SubmitButton, TextField } from "@/components/ui/form";
import { Alert } from "@/components/ui/primitives";
import { safeNext } from "@/lib/safe-next";
import { getClinicPrincipal } from "@/server/auth/guards";
import { needsFirstRun } from "@/server/local/first-run";
import { clinicLoginAction } from "../../clinic-actions";

export default async function ClinicLoginPage({ searchParams }: { searchParams: Promise<{ activated?: string; reset?: string; next?: string; welcome?: string }> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  if (await needsFirstRun()) redirect("/welcome");
  const p = await getClinicPrincipal();
  if (p) redirect(next ?? "/clinics");
  // Login + password only; the clinic comes from the account (one clinic → straight in, several → the list).
  const t = await getTranslations();
  return (
    <AuthLayout title={t("auth.clinicTitle")} subtitle={t("auth.clinicSubtitle")}>
      {sp.welcome ? (
        <div className="mb-5">
          <Alert tone="success">{t("welcome.done")}</Alert>
        </div>
      ) : null}
      {sp.activated || sp.reset ? (
        <div className="mb-5">
          <Alert tone="success">{sp.reset ? t("auth.resetDone") : t("invite.success")}</Alert>
        </div>
      ) : null}
      <Form action={clinicLoginAction}>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <TextField name="username" label={t("auth.username")} placeholder={t("auth.usernameExample")} icon={<User />} autoComplete="username" required autoFocus />
        <PasswordField
          name="password"
          label={t("auth.password")}
          autoComplete="current-password"
          required
          labelEnd={
            <Link href="/forgot-password" className="font-medium text-accent hover:underline">
              {t("auth.forgot")}
            </Link>
          }
        />
        <SubmitButton full className="min-h-11!">{t("auth.submit")}</SubmitButton>
        {process.env.LOCAL_MODE === "1" ? (
          <p className="text-center text-[0.8125rem]">
            <Link href="/connect" className="text-accent hover:underline">
              {t("connect.link")}
            </Link>
          </p>
        ) : null}
      </Form>
    </AuthLayout>
  );
}
