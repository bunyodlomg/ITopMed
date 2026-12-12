import { CatalogName } from "@/components/catalog-name";
import { MapPin, Navigation, Phone, Stethoscope } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { FormState } from "@/lib/form-state";
import { cx } from "../ui/primitives";
import { CancelVisit } from "./cancel-visit";
import { PChip, type PTone } from "./ui";

export interface PortalAppointment {
  id: string;
  startsAt: Date;
  status: string;
  canCancel: boolean;
  branch: { name: string; address: string | null; phone: string | null };
  service: { name: string } | null;
  doctor: { fullName: string; specialty: string } | null;
}

const STATUS: Record<string, PTone> = { BOOKED: "brand", CHECKED_IN: "warning", IN_PROGRESS: "accent", COMPLETED: "success", CANCELLED: "neutral", NO_SHOW: "danger" };

/**
 * One visit, read at a glance: the day in words, the time large, who and where.
 * `hero` = the next visit on the home screen (the clinic's colour, white text).
 * A visit still ahead gets "Call" (the branch's phone) and "Directions" (its
 * address on the map: public clinic data only, nothing about the patient).
 */
export async function PatientVisitCard({ a, timeZone, slug, cancelAction, hero, label }: { a: PortalAppointment; timeZone: string; slug: string; cancelAction?: (s: FormState, fd: FormData) => Promise<FormState>; hero?: boolean; label?: string }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const day = format.dateTime(a.startsAt, { weekday: "long", day: "numeric", month: "long", timeZone });
  const time = format.dateTime(a.startsAt, { hour: "2-digit", minute: "2-digit", timeZone });
  const ahead = a.status === "BOOKED" || a.status === "CHECKED_IN" || a.status === "IN_PROGRESS";
  const phone = ahead ? a.branch.phone?.replace(/[^\d+]/g, "") || null : null;
  const address = ahead ? a.branch.address?.trim() || null : null;
  const pill = cx(
    "inline-flex min-h-12 flex-1 basis-36 items-center justify-center gap-2 rounded-[16px] px-4 text-[1rem] font-semibold active:scale-[0.98]",
    hero ? "ring-1 ring-current" : "bg-pa-brand-soft text-pa-brand",
  );
  return (
    <div className={cx("space-y-4 rounded-[24px] p-5", hero ? "bg-pa-brand-solid text-pa-on-brand" : "bg-pa-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {label ? <p className={cx("text-[0.9375rem] font-semibold", hero ? "opacity-90" : "text-pa-brand")}>{label}</p> : null}
          <p className="text-[1.125rem] font-semibold first-letter:uppercase">{day}</p>
          <p className="text-[2.75rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{time}</p>
        </div>
        {!hero && a.status !== "BOOKED" ? <PChip tone={STATUS[a.status] ?? "neutral"}>{t(`status.${a.status}` as never)}</PChip> : null}
      </div>
      <div className={cx("space-y-2 text-[1rem]", hero ? "" : "text-pa-ink-2")}>
        {a.doctor ? (
          <p className="flex items-start gap-2">
            <Stethoscope aria-hidden className="mt-0.5 size-5 shrink-0" />
            <span className="min-w-0">
              <span className={cx("block font-semibold", hero ? "" : "text-pa-ink")}>{a.doctor.fullName}</span>
              <span className="block">{t(`specialties.${a.doctor.specialty}` as never)}{a.service ? <> · <CatalogName name={a.service.name} /></> : null}</span>
            </span>
          </p>
        ) : null}
        <p className="flex items-start gap-2">
          <MapPin aria-hidden className="mt-0.5 size-5 shrink-0" />
          <span className="min-w-0 break-words">
            {a.branch.name}
            {a.branch.address ? `, ${a.branch.address}` : ""}
          </span>
        </p>
      </div>
      {phone || address ? (
        <div className="flex flex-wrap gap-2">
          {phone ? (
            <a href={`tel:${phone}`} className={pill}>
              <Phone aria-hidden className="size-5" />
              {t("patientApp.visitCall")}
            </a>
          ) : null}
          {address ? (
            <a href={`https://yandex.uz/maps/?text=${encodeURIComponent([a.branch.name, address].join(", "))}`} target="_blank" rel="noopener noreferrer" className={pill}>
              <Navigation aria-hidden className="size-5" />
              {t("patientApp.visitRoute")}
            </a>
          ) : null}
        </div>
      ) : null}
      {a.canCancel && cancelAction ? <CancelVisit action={cancelAction} slug={slug} appointmentId={a.id} when={`${day}, ${time}`} /> : null}
    </div>
  );
}
