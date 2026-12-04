import { getTranslations } from "next-intl/server";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, Card, CardBody, CardHeader } from "@/components/ui/primitives";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { deletePatientAction } from "../../../../data-actions";

/** Remove one patient (entered by mistake or twice) with their visits and payments. Clinic owner only. */
export async function DeletePatientCard({ ctx, patientId }: { ctx: ClinicContext; patientId: string }) {
  if (!ctx.roleKeys.includes("clinic_owner") || !ctx.permissions.has("clinic.settings.manage")) return null;
  const t = await getTranslations();
  return (
    <Card className="mt-6">
      <details>
        <summary className="flex min-h-11 cursor-pointer items-center px-5 py-3 text-[0.875rem] font-semibold text-danger">{t("clinic.patientDelete.title")}</summary>
        <CardHeader title={t("clinic.patientDelete.title")} description={t("clinic.patientDelete.hint")} />
        <CardBody className="space-y-4">
          <Alert tone="warning">{t("clinic.patientDelete.warning")}</Alert>
          <Form action={deletePatientAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <input type="hidden" name="patientId" value={patientId} />
            <label className="flex items-start gap-2 text-[0.875rem]">
              <input type="checkbox" name="confirm" required className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
              <span>{t("clinic.patientDelete.confirm")}</span>
            </label>
            <SubmitButton variant="danger" pendingLabel={t("clinic.patientDelete.working")}>
              {t("clinic.patientDelete.submit")}
            </SubmitButton>
          </Form>
        </CardBody>
      </details>
    </Card>
  );
}
