import { MapPin, Stethoscope } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { FormState } from "@/lib/form-state";
import { Form, SubmitButton } from "../ui/form";
import { cx } from "../ui/primitives";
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
 */
export async function PatientVisitCard({ a, timeZone, slug, cancelAction, hero, label }: { a: PortalAppointment; timeZone: string; slug: string; cancelAction?: (s: FormState, fd: FormData) => Promise<FormState>; hero?: boolean; label?: string }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const day = format.dateTime(a.startsAt, { weekday: "long", day: "numeric", month: "long", timeZone });
  const time = format.dateTime(a.startsAt, { hour: "2-digit", minute: "2-digit", timeZone });
  return (
    <div className={cx("space-y-4 rounded-[24px] p-5", hero ? "bg-pa-brand-solid text-pa-on-brand" : "bg-pa-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]")}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {label ? <p className={cx("text-[15px] font-semibold", hero ? "opacity-90" : "text-pa-ink-2")}>{label}</p> : null}
          <p className="text-[18px] font-semibold first-letter:uppercase">{day}</p>
          <p className="text-[44px] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{time}</p>
        </div>
        {!hero && a.status !== "BOOKED" ? <PChip tone={STATUS[a.status] ?? "neutral"}>{t(`status.${a.status}` as never)}</PChip> : null}
      </div>
      <div className={cx("space-y-2 text-[16px]", hero ? "" : "text-pa-ink-2")}>
        {a.doctor ? (
          <p className="flex items-start gap-2">
            <Stethoscope aria-hidden className="mt-0.5 size-5 shrink-0" />
            <span className="min-w-0">
              <span className={cx("block font-semibold", hero ? "" : "text-pa-ink")}>{a.doctor.fullName}</span>
              <span className="block">{t(`specialties.${a.doctor.specialty}` as never)}{a.service ? ` · ${a.service.name}` : ""}</span>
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
      {a.canCancel && cancelAction ? (
        <Form action={cancelAction} className="space-y-0">
          <input type="hidden" name="$slug" value={slug} />
          <input type="hidden" name="appointmentId" value={a.id} />
          <SubmitButton variant="secondary" className="w-full">
            {t("portal.appointments.cancel")}
          </SubmitButton>
        </Form>
      ) : null}
    </div>
  );
}
