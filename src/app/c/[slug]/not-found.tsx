import { SearchX } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { BackButton } from "@/components/back-button";

/**
 * Inside a clinic, a record or page that is not there is explained (instead of a bare "404"): it may
 * have been deleted or archived, belong to another branch, or the address was typed wrong.
 */
export default async function ClinicNotFound() {
  const t = await getTranslations();
  return (
    <div role="alert" className="mx-auto flex max-w-lg flex-col items-center px-6 py-14 text-center">
      <div aria-hidden className="mb-5 grid size-16 place-items-center rounded-[20px] bg-warning-soft text-warning">
        <SearchX className="size-7" />
      </div>
      <h1 className="text-[1.375rem] font-semibold tracking-[-0.02em]">{t("clinic.problem.title")}</h1>
      <p className="mt-2 text-[1rem] font-medium">{t("errors.notFound")}</p>
      <p className="mt-3 text-[0.875rem] text-text-2">{t("clinic.problem.hint.missing")}</p>
      <BackButton className="mt-6 inline-flex min-h-11 items-center gap-2 rounded-[12px] border border-border-strong bg-surface px-4 text-[0.9375rem] font-medium hover:bg-surface-2">
        {t("clinic.problem.back")}
      </BackButton>
    </div>
  );
}
