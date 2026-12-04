import "server-only";
import { withPortal } from "../db";
import { addDays, instantToLocalDate } from "../scheduling/time";
import type { PatientPrincipal } from "./auth";

/** Without a duration a medicine stays on the list for a year (MED_DEFAULT_DAYS in notifications.ts limits the reminders, not this list). */
const OPEN_ENDED_DAYS = 365;

/**
 * The patient's current medicines (the Mini App opens this from a reminder):
 * active prescriptions still within their course — medicine, dose and schedule
 * only. The portal role has no access to the visit, notes or diagnoses.
 */
export async function listMyMedicines(p: PatientPrincipal) {
  const today = instantToLocalDate(new Date(), p.tenant.timezone);
  const rows = await withPortal({ sessionId: p.sessionId }, (tx) =>
    tx.prescription.findMany({
      where: { status: "ACTIVE", createdAt: { gte: new Date(Date.now() - 3651 * 86_400_000) } },
      select: { id: true, drug: true, inn: true, dose: true, frequency: true, route: true, durationDays: true, times: true, instructions: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  );
  const current = rows
    .map((r) => {
      const first = instantToLocalDate(r.createdAt, p.tenant.timezone);
      return { ...r, until: addDays(first, (r.durationDays ?? OPEN_ENDED_DAYS) - 1), open: r.durationDays === null };
    })
    .filter((r) => r.until >= today);
  // The same medicine written again at a later visit is one medicine to the patient:
  // the newest prescription stays, with the latest end date of them all.
  const byKey = new Map<string, (typeof current)[number]>();
  for (const r of current) {
    const key = [r.drug, r.dose, r.frequency, r.times].map((x) => (x ?? "").trim().toLowerCase().replace(/\s+/g, " ")).join("|");
    const seen = byKey.get(key);
    if (!seen) byKey.set(key, r);
    else {
      if (r.until > seen.until) seen.until = r.until;
      seen.open ||= r.open;
    }
  }
  return [...byKey.values()].slice(0, 50);
}
