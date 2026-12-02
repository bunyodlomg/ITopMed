import { HeartPulse } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { PCard, PNote, PSection, PTitle } from "@/components/patient/ui";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { listMyReadings } from "@/server/emr/readings";
import { requirePatient } from "@/server/portal/guards";
import { portalReadingAction } from "../../../../portal-actions";

/** Home blood pressure and pulse: three big boxes and a save button; the last measurements below. */
export default async function PortalReadingsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, tp, format, readings] = await Promise.all([getTranslations("portal.readings"), getTranslations("patientApp"), getFormatter(), listMyReadings(p)]);
  return (
    <>
      <PTitle back={{ href: `/p/${p.tenant.slug}`, label: tp("back") }} title={t("title")} subtitle={t("subtitle")} />
      <PCard>
        <Form action={portalReadingAction} className="space-y-4">
          <input type="hidden" name="$slug" value={p.tenant.slug} />
          <div className="grid grid-cols-2 gap-3 [&_input]:h-14 [&_input]:text-center [&_input]:text-[24px] [&_input]:font-bold">
            <TextField name="systolic" label={t("systolic")} inputMode="numeric" placeholder="130" required />
            <TextField name="diastolic" label={t("diastolic")} inputMode="numeric" placeholder="80" required />
            <div className="col-span-2">
              <TextField name="pulse" label={t("pulse")} inputMode="numeric" placeholder="72" />
            </div>
          </div>
          <SubmitButton full className="min-h-14 text-[17px]">
            <HeartPulse aria-hidden className="size-5" />
            {t("save")}
          </SubmitButton>
        </Form>
      </PCard>
      {readings.length ? (
        <PSection title={tp("lastReadings")}>
          <PCard className="divide-y divide-pa-line p-0">
            {readings.slice(0, 20).map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                <p className="text-[15px] text-pa-ink-2">{format.dateTime(r.measuredAt, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: p.tenant.timezone })}</p>
                <p className="text-right">
                  <span className="text-[22px] font-bold tabular-nums">
                    {r.systolic}/{r.diastolic}
                  </span>
                  {r.pulse ? <span className="block text-[14px] tabular-nums text-pa-ink-3">{tp("pulse", { pulse: r.pulse })}</span> : null}
                </p>
              </div>
            ))}
          </PCard>
        </PSection>
      ) : null}
      <PNote>{t("note")}</PNote>
    </>
  );
}
