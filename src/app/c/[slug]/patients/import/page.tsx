import { getTranslations } from "next-intl/server";
import { Alert, Card, CardBody, CardHeader, PageHeader } from "@/components/ui/primitives";
import { ArchiveImport } from "@/components/archive-import";
import { WordImport } from "@/components/word-import";
import { requireClinic } from "@/server/auth/guards";

/**
 * Brings the doctor's earlier Word papers (.docx) into the program: each file lands in its patient's
 * history on the paper's date (year / month / day), and the newest one can be carried onto the next
 * visit sheet in one click. Files are read for their text; nothing else from the computer is sent.
 */
export default async function WordImportPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ patient?: string }> }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireClinic(slug, "emr.write");
  const t = await getTranslations("clinic.wordImport");
  const patientId = sp.patient && /^[0-9a-f-]{36}$/.test(sp.patient) ? sp.patient : undefined;
  return (
    <>
      <PageHeader title={t("title")} description={t("subtitle")} />
      <div className="space-y-6">
      {patientId ? null : (
        <Card>
          <CardHeader title={t("archiveTitle")} description={t("archiveHint")} />
          <CardBody>
            <ArchiveImport slug={ctx.tenant.slug} canCreate={ctx.permissions.has("patients.create")} />
          </CardBody>
        </Card>
      )}
      <Card>
        {patientId ? null : <CardHeader title={t("filesTitle")} />}
        <CardBody className="space-y-4">
          <Alert tone="accent">{t("how")}</Alert>
          <WordImport slug={ctx.tenant.slug} patientId={patientId} canCreate={ctx.permissions.has("patients.create")} />
        </CardBody>
      </Card>
      </div>
    </>
  );
}
