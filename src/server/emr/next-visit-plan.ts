import "server-only";
import { z } from "zod";
import { labCatalogKeys } from "@/lib/lab-catalog";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import type { Tx } from "../db";
import { DomainError } from "../errors";
import { addExtraServices, chargeOrderedServices, servicesBilledToday } from "../reception/desk";
import { openPlanFor, takePlan } from "../reception/open-plan";
import { instantToLocalDate, localToInstant, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { loadEncounter, ownOpenEncounter } from "./record";
import { withRecordAccess } from "./access";

/**
 * "Come back on …, we will do an echo and an ultrasound; bring your HbA1c":
 * the doctor's plan for the patient's next visit. It never touches today's
 * bill. When the patient returns - on the day, a few days early or late - the
 * desk gets the services already ticked (deskSuggestions); where the visit is
 * checked in without the desk's form they go on the bill by themselves. The
 * doctor sees the plan on that visit's sheet and takes off a service the
 * patient does not need after all: nothing is owed for it.
 */

const KEYS = new Set(labCatalogKeys());
const uuid = z.uuid();
const ids = z.string().default("").transform((v) => [...new Set(v.split(",").map((x) => x.trim()).filter(Boolean))]);

/** As posted with the visit sheet: comma separated ids and lab keys. */
export const nextPlanFields = {
  nextServices: ids.pipe(z.array(uuid).max(30)),
  nextLabs: ids.transform((a) => a.filter((k) => KEYS.has(k))),
  nextNote: z.string().trim().max(1000, "validation.tooLong").default(""),
};

export interface NextPlanInput {
  nextServices: string[];
  nextLabs: string[];
  nextNote: string;
}

/** Keeps the plan made in this visit in step with the sheet (inside the transaction that saves it). */
export async function syncNextVisitPlan(tx: Tx, ctx: ClinicContext, e: { id: string; patientId: string; doctorProfileId: string }, input: NextPlanInput, dueDate: Date | null, meta: RequestMeta) {
  const old = await tx.nextVisitPlan.findUnique({ where: { encounterId: e.id } });
  const empty = !input.nextServices.length && !input.nextLabs.length && !input.nextNote;
  if (!old && empty) return;
  // The patient is already back on this plan: that visit owns it now.
  if (old?.status === "USED") return;
  // Only this clinic's services (RLS) that still exist.
  const known = input.nextServices.length ? await tx.service.findMany({ where: { id: { in: input.nextServices }, archivedAt: null }, select: { id: true } }) : [];
  const serviceIds = input.nextServices.filter((id) => known.some((k) => k.id === id));
  const data = { dueDate, serviceIds, labItems: input.nextLabs, note: input.nextNote, status: empty ? "CANCELLED" : "OPEN", updatedAt: new Date() };
  const same =
    old && old.status === data.status && old.note === data.note && old.serviceIds.join() === serviceIds.join() && old.labItems.join() === data.labItems.join() && (old.dueDate?.getTime() ?? 0) === (dueDate?.getTime() ?? 0);
  if (same) return;
  if (old) await tx.nextVisitPlan.update({ where: { id: old.id }, data, select: { id: true } });
  else await tx.nextVisitPlan.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, patientId: e.patientId, encounterId: e.id, doctorProfileId: e.doctorProfileId, createdById: ctx.principal.user.id, ...data }, select: { id: true } });
  await auditClinic(tx, ctx, meta, { action: "encounter.next_plan_set", entityType: "Encounter", entityId: e.id, metadata: { services: serviceIds.length, tests: data.labItems.length } });
}

/**
 * A patient checked in without the desk's form (the queue's "Arrived" button): the planned services
 * go on the bill unpaid, when this person may put services on a bill; otherwise the plan waits for
 * the doctor, who adds it with one click.
 */
export async function applyPlanAtCheckIn(ctx: ClinicContext, appointmentId: string, meta: RequestMeta): Promise<number> {
  if (!ctx.permissions.has("billing.charge") && !ctx.permissions.has("billing.invoice")) return 0;
  const tz = ctx.tenant.timezone;
  const found = await inClinic(ctx, async (tx) => {
    const a = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { id: true, patientId: true, branchId: true, status: true, doctorProfileId: true, returnOfEncounterId: true } });
    if (!a || (a.status !== "CHECKED_IN" && a.status !== "IN_PROGRESS")) return null;
    const plan = await openPlanFor(tx, a.patientId, tz);
    // Another doctor's patient today: the plan keeps waiting for its own visit.
    if (!plan || (plan.doctorProfileId !== a.doctorProfileId && a.returnOfEncounterId !== plan.encounterId)) return null;
    return { a, plan };
  });
  if (!found) return 0;
  if (!(await inClinic(ctx, (tx) => takePlan(tx, ctx, found.plan, found.a.id, meta)))) return 0;
  if (!found.plan.serviceIds.length) return 0;
  await chargeOrderedServices(ctx, { patientId: found.a.patientId, branchId: found.a.branchId, serviceIds: found.plan.serviceIds }, meta);
  return found.plan.serviceIds.length;
}

export interface PlanOnSheet {
  id: string;
  /** Waiting (not on the bill yet) or already taken over by this visit. */
  open: boolean;
  plannedOn: string;
  services: { id: string; name: string; billed: boolean }[];
  labItems: string[];
  note: string;
}

/** The plan the doctor sees on the returning patient's sheet (after getEncounter checked the access). */
export async function planForVisit(ctx: ClinicContext, e: { id: string; patientId: string; appointmentId: string | null; doctorProfileId: string }): Promise<PlanOnSheet | null> {
  if (!ctx.permissions.has("emr.read")) return null;
  const tz = ctx.tenant.timezone;
  const plan = await inClinic(ctx, async (tx) => {
    const used = e.appointmentId ? await tx.nextVisitPlan.findFirst({ where: { usedAppointmentId: e.appointmentId, status: "USED" } }) : null;
    const p = used ? { ...used, open: false } : await openPlanFor(tx, e.patientId, tz).then((x) => (x && x.doctorProfileId === e.doctorProfileId ? { ...x, open: true } : null));
    if (!p || p.encounterId === e.id) return null;
    const services = p.serviceIds.length ? await tx.service.findMany({ where: { id: { in: p.serviceIds } }, select: { id: true, name: true } }) : [];
    return { ...p, services };
  });
  if (!plan) return null;
  const canSeeBill = ["billing.invoice", "billing.charge", "billing.read"].some((x) => ctx.permissions.has(x as never));
  const billed = canSeeBill && plan.services.length ? await servicesBilledToday(ctx, e.patientId) : new Set<string>();
  return { id: plan.id, open: plan.open, plannedOn: instantToLocalDate(plan.createdAt, tz), services: plan.services.map((s) => ({ ...s, billed: billed.has(s.id) })), labItems: plan.labItems, note: plan.note };
}

/** The plan this visit made (for the sheet's form). */
export async function planMadeIn(tx: Tx, encounterId: string) {
  return tx.nextVisitPlan.findUnique({ where: { encounterId }, select: { serviceIds: true, labItems: true, note: true, status: true } });
}

/** The doctor puts the waiting plan's services on today's bill (the desk could not, or the patient came another way). */
export async function acceptPlan(ctx: ClinicContext, encounterId: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  const { enc, plan } = await ownVisitPlan(ctx, encounterId, meta);
  if (!enc.appointmentId || !plan) throw new DomainError("errors.notFound");
  if (plan.status === "OPEN") await inClinic(ctx, (tx) => takePlan(tx, ctx, plan, enc.appointmentId!, meta));
  if (plan.serviceIds.length) await chargeOrderedServices(ctx, { patientId: enc.patientId, branchId: enc.branchId, serviceIds: plan.serviceIds }, meta);
}

async function ownVisitPlan(ctx: ClinicContext, encounterId: string, meta: RequestMeta) {
  const enc = await inClinic(ctx, (tx) => loadEncounter(tx, encounterId));
  const plan = await withRecordAccess(ctx, enc.patientId, meta, { auditView: false }, async (tx, access) => {
    await ownOpenEncounter(tx, enc.id, access.doctorProfileId);
    const used = enc.appointmentId ? await tx.nextVisitPlan.findFirst({ where: { usedAppointmentId: enc.appointmentId, status: "USED" } }) : null;
    if (used) return used;
    const open = await openPlanFor(tx, enc.patientId, ctx.tenant.timezone);
    return open && open.encounterId !== enc.id ? { ...open, status: "OPEN" } : null;
  });
  return { enc, plan };
}

/**
 * "Not needed today": the doctor takes a planned service off - the patient came for something else.
 * If it is already on today's bill and nothing is paid on that bill, the bill is voided and made
 * again without it, so nothing is owed for it. A bill with money on it, a discount given by hand,
 * or a price changed since, is the cashier's to change.
 *
 * Billing runs in several transactions, so the order keeps the patient's bill whole whatever fails:
 * the new bill is made first, the old one is voided after it (re-checked under a lock, together
 * with the plan), and a new bill left over by a failure is voided again.
 */
export async function declinePlannedService(ctx: ClinicContext, encounterId: string, serviceId: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  if (!uuid.safeParse(serviceId).success) throw new DomainError("errors.notFound");
  const { enc, plan } = await ownVisitPlan(ctx, encounterId, meta);
  if (!plan || !plan.serviceIds.includes(serviceId)) throw new DomainError("errors.notFound");
  const tz = ctx.tenant.timezone;
  const day = localToInstant(todayIn(tz), 0, tz);

  // 1. Today's bills holding the service and what each keeps: refused before anything is written.
  const bills = await inClinic(ctx, async (tx) => {
    const found = await tx.invoice.findMany({
      where: { patientId: enc.patientId, createdAt: { gte: day }, status: { not: "VOID" }, lines: { some: { serviceId } } },
      select: { id: true, branchId: true, status: true, paidMinor: true, lines: { select: { serviceId: true, quantity: true, unitPriceMinor: true, discountReason: true } } },
    });
    if (found.length && !ctx.permissions.has("billing.charge") && !ctx.permissions.has("billing.invoice")) throw new DomainError("errors.forbidden");
    const kept = [...new Set(found.flatMap((b) => b.lines.map((l) => l.serviceId)).filter((x): x is string => Boolean(x) && x !== serviceId))];
    const now = kept.length ? await tx.service.findMany({ where: { id: { in: kept }, archivedAt: null }, select: { id: true, priceMinor: true } }) : [];
    const price = new Map(now.map((s) => [s.id, s.priceMinor]));
    for (const b of found) {
      if (b.paidMinor > 0n || b.status === "PAID" || b.lines.some((l) => !l.serviceId || l.discountReason)) throw new DomainError("errors.planServicePaid");
      // Made again, a line takes today's catalogue price: a price changed since is the cashier's.
      if (b.lines.some((l) => l.serviceId !== serviceId && (l.quantity !== 1 || price.get(l.serviceId!) !== l.unitPriceMinor))) throw new DomainError("errors.planServicePriceChanged");
    }
    return found.map((b) => ({ id: b.id, branchId: b.branchId, keep: b.lines.map((l) => l.serviceId!).filter((x) => x !== serviceId) }));
  });

  // 2. The new bills first: if one cannot be made, the old bill still stands and nothing is lost.
  const made: string[] = [];
  try {
    for (const b of bills) if (b.keep.length) made.push(await addExtraServices(ctx, { patientId: enc.patientId, branchId: b.branchId, serviceIds: b.keep, payMode: "debt" }, meta));

    // 3. The old bills and the plan in one transaction, each bill locked: the cashier may be taking the money now.
    await inClinic(ctx, async (tx) => {
      for (const b of bills) {
        const [row] = await tx.$queryRaw<{ status: string; paid: bigint }[]>`SELECT "status"::text AS status, "paidMinor" AS paid FROM "Invoice" WHERE "id" = ${b.id}::uuid FOR UPDATE`;
        if (!row || row.status === "VOID" || row.status === "PAID" || row.paid > 0n) throw new DomainError("errors.planServicePaid");
        await tx.invoice.update({ where: { id: b.id }, data: { status: "VOID", voidedAt: new Date(), voidReason: "SERVICE_CANCELLED" }, select: { id: true } });
        await auditClinic(tx, ctx, meta, { action: "invoice.voided", entityType: "Invoice", entityId: b.id, metadata: { reason: "SERVICE_CANCELLED", via: "next_visit_plan" } });
      }
      const left = plan.serviceIds.filter((x) => x !== serviceId);
      const nothing = plan.status === "OPEN" && !left.length && !plan.labItems.length && !plan.note;
      await tx.nextVisitPlan.update({ where: { id: plan.id }, data: { serviceIds: left, updatedAt: new Date(), ...(nothing ? { status: "CANCELLED" } : {}) }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "encounter.next_plan_declined", entityType: "Encounter", entityId: plan.encounterId, metadata: { serviceId } });
    });
  } catch (e) {
    // The old bill still stands: the new one made for it would charge twice.
    for (const id of made) await voidUnpaidBill(ctx, id, meta);
    throw e;
  }
}

/** Voids a bill this request made itself, while nothing is paid on it. */
async function voidUnpaidBill(ctx: ClinicContext, id: string, meta: RequestMeta) {
  await inClinic(ctx, async (tx) => {
    const r = await tx.invoice.updateMany({ where: { id, paidMinor: 0n, status: { not: "VOID" } }, data: { status: "VOID", voidedAt: new Date(), voidReason: "SERVICE_CANCELLED" } });
    if (r.count) await auditClinic(tx, ctx, meta, { action: "invoice.voided", entityType: "Invoice", entityId: id, metadata: { reason: "SERVICE_CANCELLED", via: "next_visit_plan_undo" } });
  });
}
