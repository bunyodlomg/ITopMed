import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { logger } from "../logger";
import { todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { takeStock } from "./inventory";

/**
 * What a service uses up (ultrasound gel, ECG paper, a syringe): written once on the service, then taken
 * from the branch's stock by itself when a visit with that service is finished. A visit is never held up
 * by stock: what is short is simply not taken, and the shortage is on the audit line.
 */
const uuid = z.uuid();

export async function serviceConsumables(ctx: ClinicContext, serviceId: string) {
  requirePermission(ctx, "services.manage");
  if (!ctx.modules.has("inventory") || !uuid.safeParse(serviceId).success) return null;
  return inClinic(ctx, async (tx) => {
    const [rows, items] = await sequential([
      tx.serviceConsumable.findMany({ where: { tenantId: ctx.tenant.id, serviceId }, orderBy: { item: { name: "asc" } }, select: { id: true, quantity: true, item: { select: { id: true, name: true, strength: true, unit: true } } } }),
      tx.inventoryItem.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, strength: true, unit: true } }),
    ]);
    return { rows, items: items.filter((i) => !rows.some((r) => r.item.id === i.id)) };
  });
}

export const consumableSchema = z.object({
  itemId: z.uuid("validation.required"),
  quantity: z.coerce.number({ error: "validation.range" }).int("validation.range").min(1, "validation.range").max(1000, "validation.range"),
});

/** Adds an item to the service's list, or changes how many units it takes. */
export async function setConsumable(ctx: ClinicContext, serviceId: string, raw: unknown, meta: RequestMeta): Promise<void> {
  requirePermission(ctx, "services.manage");
  if (!ctx.modules.has("inventory")) throw new DomainError("errors.forbidden");
  const input = consumableSchema.parse(raw);
  await inClinic(ctx, async (tx) => {
    const [service, item] = await sequential([
      tx.service.findFirst({ where: { id: uuid.parse(serviceId), tenantId: ctx.tenant.id }, select: { id: true } }),
      tx.inventoryItem.findFirst({ where: { id: input.itemId, tenantId: ctx.tenant.id, archivedAt: null }, select: { id: true } }),
    ]);
    if (!service || !item) throw new DomainError("errors.notFound");
    const changed = await tx.serviceConsumable.updateMany({ where: { serviceId, itemId: item.id, tenantId: ctx.tenant.id }, data: { quantity: input.quantity } });
    if (!changed.count) await tx.serviceConsumable.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, serviceId, itemId: item.id, quantity: input.quantity, createdById: ctx.principal.user.id } });
    await auditClinic(tx, ctx, meta, { action: "service.consumable_set", entityType: "Service", entityId: serviceId, metadata: { itemId: item.id, quantity: input.quantity } });
  });
}

export async function removeConsumable(ctx: ClinicContext, serviceId: string, id: string, meta: RequestMeta): Promise<void> {
  requirePermission(ctx, "services.manage");
  await inClinic(ctx, async (tx) => {
    const r = await tx.serviceConsumable.deleteMany({ where: { id: uuid.parse(id), serviceId: uuid.parse(serviceId), tenantId: ctx.tenant.id } });
    if (r.count !== 1) throw new DomainError("errors.notFound");
    await auditClinic(tx, ctx, meta, { action: "service.consumable_removed", entityType: "Service", entityId: serviceId });
  });
}

/**
 * Called once, after a visit has been finished and saved (in a transaction of its own, so whatever happens
 * here the visit stays finished). The services are those on the visit's bill; without a bill, the booked one.
 */
export async function consumeForVisit(ctx: ClinicContext, encounterId: string, meta: RequestMeta): Promise<void> {
  if (!ctx.modules.has("inventory")) return;
  const tenantId = ctx.tenant.id;
  try {
    await inClinic(ctx, async (tx) => {
      if ((await tx.serviceConsumable.count({ where: { tenantId } })) === 0) return;
      const visit = await tx.encounter.findFirst({
        where: { id: encounterId, tenantId },
        select: { patientId: true, appointment: { select: { branchId: true, serviceId: true, invoice: { select: { status: true, lines: { select: { serviceId: true, quantity: true } } } } } } },
      });
      const booked = visit?.appointment;
      if (!visit || !booked) return;
      const done = new Map<string, number>();
      if (booked.invoice && booked.invoice.status !== "VOID") for (const l of booked.invoice.lines) if (l.serviceId) done.set(l.serviceId, (done.get(l.serviceId) ?? 0) + l.quantity);
      if (!done.size && booked.serviceId) done.set(booked.serviceId, 1);
      if (!done.size) return;
      const recipe = await tx.serviceConsumable.findMany({ where: { tenantId, serviceId: { in: [...done.keys()] }, item: { archivedAt: null } }, select: { serviceId: true, itemId: true, quantity: true } });
      const need = new Map<string, number>();
      for (const r of recipe) need.set(r.itemId, (need.get(r.itemId) ?? 0) + r.quantity * done.get(r.serviceId)!);
      let units = 0;
      let short = 0;
      // Always in the same order, so two visits finished at once cannot lock each other out.
      for (const [itemId, wanted] of [...need].sort(([a], [b]) => a.localeCompare(b))) {
        const have = await tx.$queryRaw<{ n: number }[]>`
          SELECT coalesce(sum(quantity), 0)::int AS n FROM "StockBatch"
           WHERE "tenantId" = ${tenantId}::uuid AND "itemId" = ${itemId}::uuid AND "branchId" = ${booked.branchId}::uuid AND quantity > 0
             AND ("expiresOn" IS NULL OR "expiresOn" >= ${todayIn(ctx.tenant.timezone)}::date)`;
        const quantity = Math.min(wanted, have[0]?.n ?? 0);
        if (quantity > 0) await takeStock(tx, ctx, { itemId, branchId: booked.branchId, quantity, kind: "DISPENSE", patientId: visit.patientId });
        units += quantity;
        short += wanted - quantity;
      }
      if (need.size) await auditClinic(tx, ctx, meta, { action: "inventory.consumed", entityType: "Encounter", entityId: encounterId, metadata: { items: need.size, units, short } });
    });
  } catch (e) {
    logger.warn("inventory.consume_failed", { tenantId, error: e instanceof Error ? e.name : "unknown" });
  }
}
