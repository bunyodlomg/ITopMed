import { User } from "lucide-react";
import type { Metadata } from "next";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AuthLayout } from "@/components/shell/auth-layout";
import { Form, PasswordField, SubmitButton, TextField } from "@/components/ui/form";
import { Alert } from "@/components/ui/primitives";
import { getPlatformPrincipal } from "@/server/auth/guards";
import { needsFirstRun } from "@/server/local/first-run";
import { adminLoginAction } from "../../actions";

export const metadata: Metadata = { title: "ITop Med Boshqaruv", manifest: "/admin.webmanifest" };

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ activated?: string; only?: string }> }) {
  if (await needsFirstRun()) redirect("/welcome");
  const p = await getPlatformPrincipal();
  if (p?.user.role === "SUPER_ADMIN") redirect("/admin");
  const [t, sp] = await Promise.all([getTranslations("auth"), searchParams]);
  return (
    <AuthLayout eyebrow="ITop Med" title={t("adminTitle")} subtitle={t("adminSubtitle")}>
      {sp.only ? (
        <div className="mb-5">
          <Alert tone="warning">{t("consoleSuperOnly")}</Alert>
        </div>
      ) : null}
      <Form action={adminLoginAction}>
        {sp.activated ? <Alert tone="success">{t("staffActivated")}</Alert> : null}
        <TextField name="username" label={t("username")} icon={<User />} autoComplete="username" required autoFocus />
        <PasswordField name="password" label={t("password")} autoComplete="current-password" required />
        <SubmitButton full>{t("submit")}</SubmitButton>
        <p className="text-center text-[0.8125rem] text-text-2">{t("consoleWho")}</p>
        <p className="text-center text-[0.8125rem]">
          <Link href="/login" className="text-accent hover:underline">
            {t("toClinic")}
          </Link>
        </p>
      </Form>
    </AuthLayout>
  );
}
