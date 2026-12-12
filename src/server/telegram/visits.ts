import "server-only";
import { queueEta } from "@/lib/queue-eta";
import { LOCALES, type Locale } from "@/i18n/config";
import { recordAudit } from "../audit";
import { withAppContext, type Tx } from "../db";
import { addDays, instantToLocalDate, localToInstant } from "../scheduling/time";

/**
 * The patient's own visits in the clinic bot's chat: when they are, the place
 * in today's queue, "I will come" and "I cannot come".
 *
 * Who the patient is comes only from the active links of the chat: every call
 * checks that the visit belongs to a patient this chat is linked to. The bot
 * shows the clinic's time and place only, never the doctor, service or reason.
 */

/** Later than this before the visit the patient calls the clinic instead (the same limit as the portal's). */
const CANCEL_CUTOFF_MS = 2 * 60 * 60_000;

export interface ChatVisit {
  id: string;
  /** Whose visit it is: set only when the chat serves several patients. */
  who: string | null;
  status: "BOOKED" | "CHECKED_IN" | "IN_PROGRESS";
  startsAt: Date;
  branch: string;
  confirmed: boolean;
  canCancel: boolean;
  queueNumber: number | null;
  /** The doctor called this patient already. */
  called: boolean;
  /** Place in the doctor's queue right now (only while waiting at the clinic). */
  eta: { ahead: number; at: Date } | null;
}

async function linkedIds(tx: Tx, tenantId: string, chatId: bigint) {
  const links = await tx.telegramLink.findMany({ where: { tenantId, chatId, revokedAt: null }, select: { patientId: true }, take: 20 });
  return links.length ? tx.patient.findMany({ where: { tenantId, id: { in: links.map((l) => l.patientId) }, status: "ACTIVE" }, select: { id: true, firstName: true } }) : [];
}

/** Coming visits and today's visit in progress, soonest first. */
export async function chatVisits(tenantId: string, chatId: bigint, now = new Date()): Promise<{ timeZone: string; visits: ChatVisit[] }> {
  return withAppContext({ tenantId }, async (tx) => {
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { timezone: true } });
    const tz = tenant.timezone;
    const patients = await linkedIds(tx, tenantId, chatId);
    if (!patients.length) return { timeZone: tz, visits: [] };
    const today = instantToLocalDate(now, tz);
    const day = { gte: localToInstant(today, 0, tz), lt: localToInstant(addDays(today, 1), 0, tz) };
    const rows = await tx.appointment.findMany({
      where: {
        tenantId,
        patientId: { in: patients.map((p) => p.id) },
        OR: [
          { status: "BOOKED", startsAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
          { status: { in: ["CHECKED_IN", "IN_PROGRESS"] }, startsAt: day },
        ],
      },
      select: { id: true, patientId: true, doctorProfileId: true, status: true, startsAt: true, queueNumber: true, calledAt: true, patientConfirmedAt: true, branch: { select: { name: true } } },
      orderBy: { startsAt: "asc" },
      take: 5,
    });
    const waiting = [...new Set(rows.filter((r) => r.status === "CHECKED_IN").map((r) => r.doctorProfileId))];
    const queue = waiting.length
      ? await tx.appointment.findMany({
          where: { tenantId, doctorProfileId: { in: waiting }, startsAt: day, status: { in: ["CHECKED_IN", "IN_PROGRESS"] } },
          select: { id: true, doctorProfileId: true, status: true, queueNumber: true, checkedInAt: true, startedAt: true, startsAt: true, endsAt: true },
        })
      : [];
    const eta = queueEta(queue, now);
    return {
      timeZone: tz,
      visits: rows.map((r) => {
        const e = eta.get(r.id);
        return {
          id: r.id,
          who: patients.length > 1 ? (patients.find((p) => p.id === r.patientId)?.firstName ?? null) : null,
          status: r.status as ChatVisit["status"],
          startsAt: r.startsAt,
          branch: r.branch.name,
          confirmed: Boolean(r.patientConfirmedAt),
          canCancel: r.status === "BOOKED" && r.startsAt.getTime() - now.getTime() > CANCEL_CUTOFF_MS,
          queueNumber: r.queueNumber,
          called: Boolean(r.calledAt),
          eta: e ? { ahead: e.ahead, at: e.at } : null,
        };
      }),
    };
  });
}

/** "I will come": the desk sees it beside the booking. Asking twice changes nothing. */
export async function confirmVisit(tenantId: string, chatId: bigint, id: string, now = new Date()): Promise<"saved" | "invalid"> {
  return withAppContext({ tenantId }, async (tx) => {
    const ids = (await linkedIds(tx, tenantId, chatId)).map((p) => p.id);
    const mine = { id, tenantId, patientId: { in: ids }, status: "BOOKED" as const, startsAt: { gt: now } };
    const r = await tx.appointment.updateMany({ where: { ...mine, patientConfirmedAt: null }, data: { patientConfirmedAt: now } });
    if (r.count === 1) {
      await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: "telegram.visit_confirmed", entityType: "Appointment", entityId: id });
      return "saved";
    }
    return (await tx.appointment.count({ where: mine })) ? "saved" : "invalid";
  });
}

/** "I cannot come", after the question: frees the time for someone else. */
export async function cancelVisit(tenantId: string, chatId: bigint, id: string, now = new Date()): Promise<"cancelled" | "tooLate" | "invalid"> {
  return withAppContext({ tenantId }, async (tx) => {
    const ids = (await linkedIds(tx, tenantId, chatId)).map((p) => p.id);
    const mine = { id, tenantId, patientId: { in: ids }, status: "BOOKED" as const };
    const r = await tx.appointment.updateMany({
      where: { ...mine, startsAt: { gt: new Date(now.getTime() + CANCEL_CUTOFF_MS) } },
      data: { status: "CANCELLED", cancelledAt: now, cancellationReason: "PATIENT_REQUEST" },
    });
    if (r.count === 1) {
      await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: "telegram.visit_cancelled", entityType: "Appointment", entityId: id });
      return "cancelled";
    }
    return (await tx.appointment.count({ where: { ...mine, startsAt: { gt: now } } })) ? "tooLate" : "invalid";
  });
}

/** The language of the clinic's messages, chosen in the chat: kept in the card of everyone the chat serves. */
export async function setChatLanguage(tenantId: string, chatId: bigint, locale: string): Promise<Locale | null> {
  const l = LOCALES.find((x) => x === locale);
  if (!l) return null;
  return withAppContext({ tenantId }, async (tx) => {
    const ids = (await linkedIds(tx, tenantId, chatId)).map((p) => p.id);
    if (!ids.length) return null;
    await tx.patient.updateMany({ where: { tenantId, id: { in: ids } }, data: { preferredLocale: l } });
    for (const id of ids) await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: "telegram.language_chosen", entityType: "Patient", entityId: id, metadata: { locale: l } });
    return l;
  });
}
