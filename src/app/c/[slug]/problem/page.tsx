import { ArrowLeft, Home, ShieldAlert, SearchX, TriangleAlert } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { BackButton } from "@/components/back-button";
import { ButtonLink } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";

const CODE = /^errors\.[a-zA-Z][a-zA-Z0-9_.]{1,80}$/;
const PERMISSION = /^[a-z_]+\.[a-z_.]+$/;

/**
 * Where a clinic page that cannot be shown sends the person (instead of a bare "404"): what went
 * wrong in plain words, what usually helps, and the way back. A missing permission names it, so the
 * person can ask the clinic's Administrator for exactly that.
 */
export default async function ProblemPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ code?: string; need?: string }> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireClinic(slug);
  const t = await getTranslations();
  const code = sp.code && CODE.test(sp.code) && t.has(sp.code as never) ? sp.code : "errors.notFound";
  const need = sp.need && PERMISSION.test(sp.need) && t.has(`permissions.${sp.need.replace(/\./g, "_")}` as never) ? sp.need : null;
  const kind = code === "errors.noPermission" || code === "errors.forbidden" ? "permission" : code === "errors.notFound" ? "missing" : "other";
  const Icon = kind === "permission" ? ShieldAlert : kind === "missing" ? SearchX : TriangleAlert;
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center px-6 py-14 text-center">
      <div aria-hidden className="mb-5 grid size-16 place-items-center rounded-[20px] bg-warning-soft text-warning">
        <Icon className="size-7" />
      </div>
      <h1 className="text-[1.375rem] font-semibold tracking-[-0.02em]">{t("clinic.problem.title")}</h1>
      <p className="mt-2 text-[1rem] font-medium">{t(code as never)}</p>
      {need ? <p className="mt-2 text-[0.9375rem] text-text-2">{t("clinic.problem.need", { permission: t(`permissions.${need.replace(/\./g, "_")}` as never) })}</p> : null}
      <p className="mt-3 text-[0.875rem] text-text-2">{t(`clinic.problem.hint.${kind}`)}</p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <BackButton className="inline-flex min-h-11 items-center gap-2 rounded-[12px] border border-border-strong bg-surface px-4 text-[0.9375rem] font-medium hover:bg-surface-2">
          <ArrowLeft aria-hidden className="size-4" />
          {t("clinic.problem.back")}
        </BackButton>
        <ButtonLink href={`/c/${ctx.tenant.slug}`}>
          <Home aria-hidden className="size-4" />
          {t("clinic.problem.home")}
        </ButtonLink>
      </div>
    </div>
  );
}
