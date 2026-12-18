import { getTranslations } from "next-intl/server";
import { PrinterSetup } from "@/components/printer-setup";
import { PageHeader } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";

/** Built by CI from print-agent/ and published next to the Windows app (.github/workflows/deploy.yml). */
const RELEASE_URL = "https://github.com/bunyodlomg/ITopMed/releases/download/main-latest/ITopMed-Printer.exe";

/**
 * Printers of THIS computer: every member may open it, because whoever prints sets up the printer
 * next to them. The choice is kept by the program on the computer; nothing is stored on the server.
 */
export default async function PrintersPage({ params }: { params: Promise<{ slug: string }> }) {
  const ctx = await requireClinic((await params).slug);
  const t = await getTranslations("printers");
  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader title={t("title")} description={t("subtitle")} />
      {/* The packaged clinic app carries the program itself: it works without internet. */}
      <PrinterSetup clinic={ctx.tenant.name} downloadUrl={process.env.ITM_PACKAGED === "1" ? "/downloads/ITopMed-Printer.exe" : RELEASE_URL} />
    </div>
  );
}
