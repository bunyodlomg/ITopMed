import "server-only";
import { z } from "zod";
import { Prisma, type BedState } from "@/generated/prisma/client";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { addInvoiceLine, createInvoice, issueInvoice, voidInvoice } from "../billing/billing";
import { applyPriceRules } from "../billing/rules";
import { assertBranch, auditClinic, branchWhere, inClinic, requirePermission } from "../clinic/context";
import { sequential, type Tx } from "../db";
import { mapStockError, takeStock } from "../inventory/inventory";
import { logger } from "../logger";
import { patientByMrn } from "../patients/patients";
import { addDays, dbDateToLocalDate, instantToLocalDate, isLocalDate, localDateToDbDate, todayIn, type LocalDate } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { DomainError } from "../tenancy/provisioning";
import { stayNights } from "./days";

/**
 * Inpatient care (module "inpatient"): wards and beds, admission, moving,
 * discharge, doctor's rounds, medicine orders and what was given.
 *  - `inpatient.manage`: beds and who lies where (names and dates, no clinical text);
 *  - `inpatient.care`: rounds, orders, doses, reason and summary of the stay.
 * The database itself keeps one patient per bed and one open stay per patient.
 * Bed-days are billed from the price list like any other service.
 */
const uuid = z.uuid();
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "validation.tooLong")
    .transform((v) => (v === "" ? undefined : v))
    .optional();
const optionalUuid = z.union([z.literal("").transform(() => undefined), uuid]).optional();
const optionalInt = (min: number, max: number) =>
  z.union([z.literal("").transform(() => undefined), z.coerce.number({ error: "validation.number" }).int("validation.wholeNumber").min(min, "validation.range").max(max, "validation.range")]).optional();

export const BED_STATES = ["READY", "CLEANING", "REPAIR"] as const satisfies readonly BedState[];
export const DISCHARGE_OUTCOMES = ["RECOVERED", "IMPROVED", "UNCHANGED", "TRANSFERRED", "DIED"] as const;

const patientSelect = { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, sex: true } as const;
const uniqueBroken = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

// ───────────── Wards and beds ─────────────

export const wardSchema = z.object({ branchId: uuid, name: z.string().trim().min(1, "validation.required").max(80, "validation.tooLong"), serviceId: optionalUuid });

/** Creates a ward, or renames it / changes its bed-day service (`wardId`). */
export async function saveWard(ctx: ClinicContext, wardId: string | null, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage");
  const input = wardSchema.parse(raw);
  assertBranch(ctx, input.branchId);
  await inClinic(ctx, async (tx) => {
    if (!(await tx.branch.findFirst({ where: { id: input.branchId, archivedAt: null }, select: { id: true } }))) throw new DomainError("errors.notFound");
    if (input.serviceId && !(await tx.service.findFirst({ where: { id: input.serviceId, archivedAt: null }, select: { id: true } }))) throw new DomainError("errors.notFound");
    const id = wardId ? uuid.parse(wardId) : uuidv7();
    if (wardId) {
      const w = await tx.ward.findFirst({ where: { id, archivedAt: null, ...branchWhere(ctx) } });
      if (!w || w.branchId !== input.branchId) throw new DomainError("errors.notFound");
      await tx.ward.update({ where: { id }, data: { name: input.name, serviceId: input.serviceId ?? null } });
    } else await tx.ward.create({ data: { id, tenantId: ctx.tenant.id, branchId: input.branchId, name: input.name, serviceId: input.serviceId } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.ward_saved", entityType: "Ward", entityId: id });
  });
}

/** Adds `count` beds, numbered on from the ward's highest number. */
export async function addBeds(ctx: ClinicContext, wardId: string, countRaw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage");
  const count = z.coerce.number().int().min(1, "validation.range").max(30, "validation.range").parse(countRaw);
  await inClinic(ctx, async (tx) => {
    const w = await tx.ward.findFirst({ where: { id: uuid.parse(wardId), archivedAt: null, ...branchWhere(ctx) } });
    if (!w) throw new DomainError("errors.notFound");
    await tx.$queryRaw`SELECT id FROM "Ward" WHERE id = ${w.id}::uuid FOR UPDATE`;
    const beds = await tx.bed.findMany({ where: { wardId: w.id, archivedAt: null }, select: { name: true } });
    const last = Math.max(0, ...beds.map((b) => Number(b.name)).filter(Number.isInteger));
    await tx.bed.createMany({ data: Array.from({ length: count }, (_, i) => ({ id: uuidv7(), tenantId: ctx.tenant.id, wardId: w.id, name: String(last + i + 1) })) });
    await auditClinic(tx, ctx, meta, { action: "inpatient.beds_added", entityType: "Ward", entityId: w.id, metadata: { count } });
  });
}

/** Cleaning / repair / ready again, or "ARCHIVE" to take the bed away. Not while someone lies in it. */
export async function setBed(ctx: ClinicContext, bedId: string, to: string, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage");
  const state = z.enum([...BED_STATES, "ARCHIVE"]).parse(to);
  await inClinic(ctx, async (tx) => {
    const bed = await lockBed(tx, ctx, bedId);
    if (await tx.bedStay.findFirst({ where: { bedId: bed.id, endedAt: null }, select: { id: true } })) throw new DomainError("errors.bedTaken");
    await tx.bed.update({ where: { id: bed.id }, data: state === "ARCHIVE" ? { archivedAt: new Date() } : { state } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.bed_changed", entityType: "Bed", entityId: bed.id, metadata: { state } });
  });
}

async function lockBed(tx: Tx, ctx: ClinicContext, bedId: string) {
  await tx.$queryRaw`SELECT id FROM "Bed" WHERE id = ${uuid.parse(bedId)}::uuid FOR UPDATE`;
  const bed = await tx.bed.findFirst({ where: { id: bedId, archivedAt: null, ward: { archivedAt: null, ...branchWhere(ctx) } }, include: { ward: { select: { branchId: true } } } });
  if (!bed) throw new DomainError("errors.notFound");
  return bed;
}

async function freeBed(tx: Tx, ctx: ClinicContext, bedId: string) {
  const bed = await lockBed(tx, ctx, bedId);
  if (bed.state !== "READY" || (await tx.bedStay.findFirst({ where: { bedId: bed.id, endedAt: null }, select: { id: true } }))) throw new DomainError("errors.bedTaken");
  return bed;
}

/** The board: every ward with its beds and who lies there. No clinical text. */
export async function wardBoard(ctx: ClinicContext) {
  requirePermission(ctx, "inpatient.manage", "inpatient.care");
  const tz = ctx.tenant.timezone;
  const [wards, stays] = await inClinic(ctx, (tx) =>
    sequential([
      tx.ward.findMany({
        where: { tenantId: ctx.tenant.id, archivedAt: null, ...branchWhere(ctx) },
        include: { branch: { select: { name: true } }, service: { select: { id: true, name: true, priceMinor: true, currency: true, archivedAt: true } }, beds: { where: { archivedAt: null } } },
        orderBy: [{ branchId: "asc" }, { name: "asc" }],
      }),
      tx.bedStay.findMany({ where: { tenantId: ctx.tenant.id, endedAt: null, admission: branchWhere(ctx) }, select: { bedId: true, admission: { select: { id: true, admittedAt: true, patient: { select: patientSelect } } } } }),
    ] as const),
  );
  const inBed = new Map(stays.map((s) => [s.bedId, s.admission]));
  const today = todayIn(tz);
  const rows = wards.map((w) => ({
    ...w,
    beds: w.beds
      .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))
      .map((b) => {
        const a = inBed.get(b.id);
        return { id: b.id, name: b.name, state: b.state, stay: a ? { admissionId: a.id, patient: a.patient, day: stayNights(instantToLocalDate(a.admittedAt, tz), today) + 1 } : null };
      }),
  }));
  const beds = rows.flatMap((w) => w.beds);
  return { wards: rows, total: beds.length, taken: beds.filter((b) => b.stay).length, free: beds.filter((b) => !b.stay && b.state === "READY").length };
}

/** Doctors to choose as the attending doctor. */
export async function inpatientDoctors(ctx: ClinicContext) {
  requirePermission(ctx, "inpatient.manage", "inpatient.care");
  const rows = await inClinic(ctx, (tx) => tx.doctorProfile.findMany({ where: { membership: { tenantId: ctx.tenant.id, status: "ACTIVE" } }, select: { id: true, membership: { select: { user: { select: { fullName: true } } } } } }));
  return rows.map((d) => ({ id: d.id, name: d.membership.user.fullName })).sort((a, b) => a.name.localeCompare(b.name));
}

// ───────────── Admission, moving, discharge ─────────────

export const admitSchema = z.object({ mrn: z.string().trim().min(1, "validation.required").max(20, "validation.tooLong"), bedId: z.uuid("validation.required"), doctorProfileId: optionalUuid, reason: text(1000) });

export async function admitPatient(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<string> {
  requirePermission(ctx, "inpatient.manage");
  const input = admitSchema.parse(raw);
  const id = uuidv7();
  await inClinic(ctx, async (tx) => {
    const patient = await patientByMrn(tx, ctx, input.mrn);
    const bed = await freeBed(tx, ctx, input.bedId);
    if (input.doctorProfileId && !(await tx.doctorProfile.findFirst({ where: { id: input.doctorProfileId, membership: { tenantId: ctx.tenant.id } }, select: { id: true } }))) throw new DomainError("errors.notFound");
    if (await tx.admission.findFirst({ where: { tenantId: ctx.tenant.id, patientId: patient.id, dischargedAt: null }, select: { id: true } })) throw new DomainError("errors.alreadyAdmitted");
    await tx.admission.create({
      data: { id, tenantId: ctx.tenant.id, branchId: bed.ward.branchId, patientId: patient.id, doctorProfileId: input.doctorProfileId, reason: input.reason, admittedById: ctx.principal.user.id },
    });
    await tx.bedStay.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, admissionId: id, bedId: bed.id } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.admitted", entityType: "Admission", entityId: id });
  }).catch((e) => {
    // Two people at once: the database lets only one have the bed.
    if (uniqueBroken(e)) throw new DomainError("errors.bedTaken");
    throw e;
  });
  return id;
}

async function lockAdmission(tx: Tx, ctx: ClinicContext, id: string, open = true) {
  if (!uuid.safeParse(id).success) throw new DomainError("errors.notFound");
  await tx.$queryRaw`SELECT id FROM "Admission" WHERE id = ${id}::uuid FOR UPDATE`;
  const a = await tx.admission.findFirst({ where: { id, tenantId: ctx.tenant.id, ...branchWhere(ctx) } });
  if (!a) throw new DomainError("errors.notFound");
  if (open && a.dischargedAt) throw new DomainError("errors.alreadyDischarged");
  return a;
}

export async function movePatient(ctx: ClinicContext, admissionId: string, bedId: string, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage");
  await inClinic(ctx, async (tx) => {
    const a = await lockAdmission(tx, ctx, admissionId);
    const bed = await freeBed(tx, ctx, bedId);
    if (bed.ward.branchId !== a.branchId) throw new DomainError("errors.branchScope");
    const now = new Date();
    const old = await tx.bedStay.findFirstOrThrow({ where: { admissionId: a.id, endedAt: null } });
    await tx.bedStay.update({ where: { id: old.id }, data: { endedAt: now } });
    await tx.bed.update({ where: { id: old.bedId }, data: { state: "CLEANING" } });
    await tx.bedStay.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, admissionId: a.id, bedId: bed.id, startedAt: now } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.moved", entityType: "Admission", entityId: a.id });
  }).catch((e) => {
    if (uniqueBroken(e)) throw new DomainError("errors.bedTaken");
    throw e;
  });
}

export const dischargeSchema = z.object({ outcome: z.enum(DISCHARGE_OUTCOMES, "validation.required"), summary: text(4000) });

/** Ends the stay: the bed goes to cleaning and running medicine orders stop. */
export async function dischargePatient(ctx: ClinicContext, admissionId: string, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage");
  const input = dischargeSchema.parse(raw);
  if (input.summary) requirePermission(ctx, "inpatient.care");
  await inClinic(ctx, async (tx) => {
    const a = await lockAdmission(tx, ctx, admissionId);
    const now = new Date();
    const by = ctx.principal.user.id;
    const stay = await tx.bedStay.findFirstOrThrow({ where: { admissionId: a.id, endedAt: null } });
    await tx.bedStay.update({ where: { id: stay.id }, data: { endedAt: now } });
    await tx.bed.update({ where: { id: stay.bedId }, data: { state: "CLEANING" } });
    await tx.inpatientOrder.updateMany({ where: { admissionId: a.id, stoppedAt: null }, data: { stoppedAt: now, stoppedById: by } });
    await tx.admission.update({ where: { id: a.id }, data: { dischargedAt: now, dischargedById: by, outcome: input.outcome, summary: input.summary } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.discharged", entityType: "Admission", entityId: a.id });
  });
}

// ───────────── Bed-days on the bill ─────────────

interface StayRow { id: string; startedAt: Date; endedAt: Date | null; billedDays: number }

/** Days of each bed not billed yet: nights, and at least one day for a finished stay within a single day. */
function unbilledDays(stays: StayRow[], tz: string, discharged: boolean): Map<string, number> {
  const today = todayIn(tz);
  const nights: number[] = stays.map((s) => stayNights(instantToLocalDate(s.startedAt, tz), s.endedAt ? instantToLocalDate(s.endedAt, tz) : today));
  if (discharged && nights.length && !nights.some((n) => n > 0)) nights[nights.length - 1] = 1;
  return new Map(stays.map((s, i) => [s.id, Math.max(0, nights[i]! - s.billedDays)]));
}

/**
 * Puts the bed-days not billed yet on the patient's bill (unpaid, price-list price, benefit discounts as
 * for any service); the cashier takes the money. Returns the days billed, 0 when there is nothing to bill.
 * The days are claimed first, in one locked step, so two clicks never bill the same day twice; if the bill
 * then cannot be made, the claim is given back.
 */
export async function billBedDays(ctx: ClinicContext, admissionId: string, meta: RequestMeta): Promise<number> {
  requirePermission(ctx, "inpatient.manage");
  if (!ctx.modules.has("billing")) return 0;
  const claim = await inClinic(ctx, async (tx) => {
    const a = await lockAdmission(tx, ctx, admissionId, false);
    const stays = await tx.bedStay.findMany({ where: { admissionId: a.id }, orderBy: { startedAt: "asc" }, include: { bed: { select: { ward: { select: { service: true } } } } } });
    const due = unbilledDays(stays, ctx.tenant.timezone, Boolean(a.dischargedAt));
    const taken: { stayId: string; days: number }[] = [];
    const lines = new Map<string, number>();
    const currencies = new Set<string>();
    for (const s of stays) {
      const days = due.get(s.id)!;
      const service = s.bed.ward.service;
      if (!days || !service) continue;
      if (service.archivedAt || service.priceMinor <= 0n) throw new DomainError("errors.servicePriceNotSet");
      currencies.add(service.currency);
      taken.push({ stayId: s.id, days });
      lines.set(service.id, (lines.get(service.id) ?? 0) + days);
    }
    if (currencies.size > 1 || (currencies.size === 1 && !currencies.has(ctx.tenant.currency))) throw new DomainError("errors.currencyMismatch");
    for (const x of taken) await tx.bedStay.update({ where: { id: x.stayId }, data: { billedDays: { increment: x.days } } });
    return { patientId: a.patientId, branchId: a.branchId, taken, lines };
  });
  if (!claim.taken.length) return 0;
  // `inpatient.manage` may bill exactly this: whole bed-days at the catalogue price, counted here.
  const billing: ClinicContext = { ...ctx, permissions: new Set([...ctx.permissions, "billing.invoice", "billing.charge"]) };
  let invoiceId: string | null = null;
  try {
    invoiceId = await createInvoice(billing, { patientId: claim.patientId, branchId: claim.branchId, appointmentId: "" }, meta);
    for (const [serviceId, days] of claim.lines) await addInvoiceLine(billing, invoiceId, { serviceId, quantity: days }, meta);
    await applyPriceRules(billing, invoiceId, {}, meta);
    await issueInvoice(billing, invoiceId, meta);
  } catch (e) {
    await inClinic(ctx, async (tx) => {
      for (const x of claim.taken) await tx.bedStay.update({ where: { id: x.stayId }, data: { billedDays: { decrement: x.days } } });
    });
    if (invoiceId) await voidInvoice(billing, invoiceId, "CREATED_IN_ERROR", meta).catch(() => logger.warn("inpatient.void_failed", { invoiceId }));
    throw e;
  }
  const days = claim.taken.reduce((s, x) => s + x.days, 0);
  await inClinic(ctx, (tx) => auditClinic(tx, ctx, meta, { action: "inpatient.days_billed", entityType: "Admission", entityId: admissionId, metadata: { days } }));
  return days;
}

// ───────────── Rounds, orders, doses ─────────────

export const roundSchema = z
  .object({
    temperature: z.union([z.literal("").transform(() => undefined), z.string().transform((v) => Number(v.replace(",", "."))).pipe(z.number({ error: "validation.number" }).min(30, "validation.range").max(45, "validation.range"))]).optional(),
    systolic: optionalInt(40, 300),
    diastolic: optionalInt(20, 200),
    pulse: optionalInt(20, 300),
    text: text(4000),
    plan: text(2000),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "validation.required", path: ["text"] });

export async function addRound(ctx: ClinicContext, admissionId: string, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.care");
  const input = roundSchema.parse(raw);
  await inClinic(ctx, async (tx) => {
    const a = await lockAdmission(tx, ctx, admissionId);
    const id = uuidv7();
    await tx.inpatientRound.create({ data: { id, tenantId: ctx.tenant.id, admissionId: a.id, authorId: ctx.principal.user.id, ...input } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.round_added", entityType: "InpatientRound", entityId: id });
  });
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** "8, 14:00 20.00" → ["08:00", "14:00", "20:00"]; null when a part is not a time. */
export function parseTimes(raw: string): string[] | null {
  const out = new Set<string>();
  for (const part of raw.split(/[\s,;]+/).filter(Boolean)) {
    const m = /^(\d{1,2})(?:[:.](\d{2}))?$/.exec(part);
    const v = m ? `${m[1]!.padStart(2, "0")}:${m[2] ?? "00"}` : "";
    if (!TIME.test(v)) return null;
    out.add(v);
  }
  return [...out].sort();
}

export const orderSchema = z.object({
  /** May stay empty when a stock item is chosen: its name is used. */
  medicine: z.string().trim().max(160, "validation.tooLong").default(""),
  itemId: optionalUuid,
  itemQuantity: optionalInt(1, 1000),
  dose: z.string().trim().min(1, "validation.required").max(100, "validation.tooLong"),
  times: z
    .string()
    .default("")
    .transform((v, c) => {
      const t = parseTimes(v);
      if (t && t.length <= 12) return t;
      c.addIssue({ code: "custom", message: "validation.time" });
      return z.NEVER;
    }),
  days: optionalInt(1, 90),
  note: text(300),
}).refine((v) => v.itemId || v.medicine.length >= 2, { message: "validation.required", path: ["medicine"] });

const fromStock = (ctx: ClinicContext) => ctx.modules.has("inventory");

/** Units of each item that can be given today in one branch (expired lots left out). */
async function onHand(tx: Tx, ctx: ClinicContext, branchId: string, itemIds?: string[]): Promise<Map<string, number>> {
  const today = localDateToDbDate(todayIn(ctx.tenant.timezone));
  const rows = await tx.stockBatch.groupBy({
    by: ["itemId"],
    where: { tenantId: ctx.tenant.id, branchId, quantity: { gt: 0 }, OR: [{ expiresOn: null }, { expiresOn: { gte: today } }], ...(itemIds ? { itemId: { in: itemIds } } : {}) },
    _sum: { quantity: true },
  });
  return new Map(rows.map((r) => [r.itemId, r._sum.quantity ?? 0]));
}

/** Medicines and consumables the stay's branch has in stock, for the order form (empty without the inventory module). */
export async function orderableStock(ctx: ClinicContext, branchId: string) {
  requirePermission(ctx, "inpatient.care");
  assertBranch(ctx, branchId);
  if (!fromStock(ctx)) return [];
  return inClinic(ctx, async (tx) => {
    const left = await onHand(tx, ctx, branchId);
    if (!left.size) return [];
    const items = await tx.inventoryItem.findMany({
      where: { tenantId: ctx.tenant.id, id: { in: [...left.keys()] }, archivedAt: null, category: { in: ["MEDICINE", "CONSUMABLE"] } },
      select: { id: true, name: true, strength: true, unit: true },
      orderBy: { name: "asc" },
    });
    return items.map((i) => ({ ...i, left: left.get(i.id)! }));
  });
}

/** A medicine for the stay. Needs the right to write prescriptions; nurses record, they do not order. */
export async function addOrder(ctx: ClinicContext, admissionId: string, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.care");
  requirePermission(ctx, "prescriptions.write", "emr.write");
  const input = orderSchema.parse(raw);
  const today = todayIn(ctx.tenant.timezone);
  await inClinic(ctx, async (tx) => {
    const a = await lockAdmission(tx, ctx, admissionId);
    const id = uuidv7();
    let item: { id: string; name: string; strength: string | null } | null = null;
    if (input.itemId) {
      if (!fromStock(ctx)) throw new DomainError("errors.invalidInput");
      item = await tx.inventoryItem.findFirst({ where: { id: input.itemId, tenantId: ctx.tenant.id, archivedAt: null }, select: { id: true, name: true, strength: true } });
      if (!item) throw new DomainError("errors.notFound");
    }
    const medicine = input.medicine || [item!.name, item!.strength].filter(Boolean).join(" ").slice(0, 160);
    await tx.inpatientOrder.create({
      data: {
        itemId: item?.id, itemQuantity: item ? (input.itemQuantity ?? 1) : undefined,
        id, tenantId: ctx.tenant.id, admissionId: a.id, medicine, dose: input.dose, note: input.note, times: input.times,
        startsOn: localDateToDbDate(today), endsOn: input.days ? localDateToDbDate(addDays(today, input.days - 1)) : null, createdById: ctx.principal.user.id,
      },
    });
    await auditClinic(tx, ctx, meta, { action: "inpatient.order_added", entityType: "InpatientOrder", entityId: id });
  });
}

async function openOrder(tx: Tx, ctx: ClinicContext, orderId: string) {
  const o = await tx.inpatientOrder.findFirst({ where: { id: uuid.parse(orderId), tenantId: ctx.tenant.id, admission: branchWhere(ctx) } });
  if (!o) throw new DomainError("errors.notFound");
  await lockAdmission(tx, ctx, o.admissionId);
  if (o.stoppedAt) throw new DomainError("errors.orderStopped");
  return o;
}

export async function stopOrder(ctx: ClinicContext, orderId: string, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.care");
  requirePermission(ctx, "prescriptions.write", "emr.write");
  await inClinic(ctx, async (tx) => {
    const o = await openOrder(tx, ctx, orderId);
    await tx.inpatientOrder.updateMany({ where: { id: o.id, stoppedAt: null }, data: { stoppedAt: new Date(), stoppedById: ctx.principal.user.id } });
    await auditClinic(tx, ctx, meta, { action: "inpatient.order_stopped", entityType: "InpatientOrder", entityId: o.id });
  });
}

/**
 * What the nurse did with a dose of today (or yesterday, after midnight). A planned dose is recorded once.
 * An order tied to a stock item takes its units out of the branch's stock in the same transaction: either
 * both are written or neither. When the shelf is short on paper but the medicine was given, the nurse says
 * so (`stock: "skip"`) - care is never held up by the stock count.
 */
export async function recordDose(ctx: ClinicContext, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.care");
  const input = z.object({ orderId: uuid, dueOn: z.string().refine(isLocalDate, "validation.date"), dueTime: z.string().default(""), status: z.enum(["GIVEN", "REFUSED"]), stock: z.literal(["", "skip"]).default("") }).parse(raw);
  const today = todayIn(ctx.tenant.timezone);
  await inClinic(ctx, async (tx) => {
    const o = await openOrder(tx, ctx, input.orderId);
    const running = input.dueOn >= dbDateToLocalDate(o.startsOn) && (!o.endsOn || input.dueOn <= dbDateToLocalDate(o.endsOn));
    if (!running || input.dueOn > today || input.dueOn < addDays(today, -1)) throw new DomainError("errors.invalidInput");
    if (o.times.length ? !o.times.includes(input.dueTime) : input.dueTime !== "") throw new DomainError("errors.invalidInput");
    const id = uuidv7();
    const linked = input.status === "GIVEN" && o.itemId && fromStock(ctx) ? { itemId: o.itemId, quantity: o.itemQuantity! } : null;
    const take = linked && input.stock !== "skip" ? linked : null;
    await tx.inpatientDose.create({ data: { id, tenantId: ctx.tenant.id, orderId: o.id, dueOn: localDateToDbDate(input.dueOn), dueTime: input.dueTime || null, status: input.status, stockTaken: take?.quantity, recordedById: ctx.principal.user.id } });
    if (take) {
      const a = await tx.admission.findUniqueOrThrow({ where: { id: o.admissionId }, select: { branchId: true, patientId: true } });
      const batches = await takeStock(tx, ctx, { ...take, branchId: a.branchId, kind: "DISPENSE", patientId: a.patientId });
      await auditClinic(tx, ctx, meta, { action: "inventory.dispensed", entityType: "Patient", entityId: a.patientId, metadata: { quantity: take.quantity, batches } });
    }
    await auditClinic(tx, ctx, meta, { action: "inpatient.dose_recorded", entityType: "InpatientDose", entityId: id, metadata: { status: input.status, ...(linked ? { fromStock: Boolean(take) } : {}) } });
  }).catch((e) => {
    if (e instanceof DomainError) throw e;
    if (uniqueBroken(e)) throw new DomainError("errors.doseRecorded");
    mapStockError(e);
  });
}

// ───────────── One stay, lists ─────────────

/** Everything about one stay. Clinical parts only with `inpatient.care`, and opening them is audited. */
export async function getAdmission(ctx: ClinicContext, id: string, meta: RequestMeta) {
  requirePermission(ctx, "inpatient.manage", "inpatient.care");
  if (!uuid.safeParse(id).success) return null;
  const care = ctx.permissions.has("inpatient.care");
  const tz = ctx.tenant.timezone;
  const today: LocalDate = todayIn(tz);
  return inClinic(ctx, async (tx) => {
    const a = await tx.admission.findFirst({
      where: { id, tenantId: ctx.tenant.id, ...branchWhere(ctx) },
      include: {
        patient: { select: patientSelect },
        doctor: { select: { membership: { select: { user: { select: { fullName: true } } } } } },
        stays: { orderBy: { startedAt: "asc" }, include: { bed: { select: { name: true, ward: { select: { name: true, service: { select: { priceMinor: true, currency: true } } } } } } } },
      },
    });
    if (!a) return null;
    const [rounds, orders] = care
      ? await sequential([
          tx.inpatientRound.findMany({ where: { admissionId: a.id }, orderBy: { createdAt: "desc" }, take: 100 }),
          tx.inpatientOrder.findMany({ where: { admissionId: a.id }, orderBy: { createdAt: "asc" }, include: { doses: { orderBy: { recordedAt: "desc" }, take: 60 }, item: { select: { unit: true } } } }),
        ] as const)
      : ([[], []] as [never[], never[]]);
    const people = [...new Set([...rounds.map((r) => r.authorId), ...orders.flatMap((o) => o.doses.map((d) => d.recordedById))])];
    const names = new Map((people.length ? await tx.user.findMany({ where: { id: { in: people } }, select: { id: true, fullName: true } }) : []).map((u) => [u.id, u.fullName]));
    const items = fromStock(ctx) && !a.dischargedAt ? [...new Set(orders.flatMap((o) => (o.itemId ? [o.itemId] : [])))] : [];
    const left = items.length ? await onHand(tx, ctx, a.branchId, items) : new Map<string, number>();
    if (care) await auditClinic(tx, ctx, meta, { action: "inpatient.viewed", entityType: "Admission", entityId: a.id });
    const due = unbilledDays(a.stays, tz, Boolean(a.dischargedAt));
    return {
      id: a.id,
      patient: a.patient,
      branchId: a.branchId,
      doctor: a.doctor?.membership.user.fullName ?? null,
      admittedAt: a.admittedAt,
      dischargedAt: a.dischargedAt,
      outcome: a.outcome,
      reason: care ? a.reason : null,
      summary: care ? a.summary : null,
      day: stayNights(instantToLocalDate(a.admittedAt, tz), a.dischargedAt ? instantToLocalDate(a.dischargedAt, tz) : today) + 1,
      stays: a.stays.map((s) => ({ id: s.id, ward: s.bed.ward.name, bed: s.bed.name, startedAt: s.startedAt, endedAt: s.endedAt, billedDays: s.billedDays, unbilled: s.bed.ward.service ? due.get(s.id)! : 0, price: s.bed.ward.service })),
      rounds: rounds.map((r) => ({ ...r, temperature: r.temperature?.toString() ?? null, author: names.get(r.authorId) ?? null })),
      orders: orders.map((o) => {
        const running = !o.stoppedAt && !a.dischargedAt && (!o.endsOn || dbDateToLocalDate(o.endsOn) >= today);
        const doses = o.doses.map((d) => ({ ...d, by: names.get(d.recordedById) ?? null, on: dbDateToLocalDate(d.dueOn) }));
        const stock = o.itemId && items.includes(o.itemId) ? { quantity: o.itemQuantity!, unit: o.item!.unit, left: left.get(o.itemId) ?? 0 } : null;
        return { ...o, running, doses, stock, today: o.times.map((time) => ({ time, done: doses.find((d) => d.on === today && d.dueTime === time) ?? null })) };
      }),
      today,
    };
  });
}

/** Finished stays, newest first (names and dates only). */
export async function recentDischarges(ctx: ClinicContext, take = 30) {
  requirePermission(ctx, "inpatient.manage", "inpatient.care");
  return inClinic(ctx, (tx) =>
    tx.admission.findMany({ where: { tenantId: ctx.tenant.id, dischargedAt: { not: null }, ...branchWhere(ctx) }, select: { id: true, admittedAt: true, dischargedAt: true, patient: { select: patientSelect } }, orderBy: { dischargedAt: "desc" }, take }),
  );
}

/** What the wards screen needs: wards with beds, the caller's branches, priced services for the bed-day. */
export async function inpatientSetup(ctx: ClinicContext) {
  requirePermission(ctx, "inpatient.manage");
  const board = await wardBoard(ctx);
  const [branches, services] = await inClinic(ctx, (tx) =>
    sequential([
      tx.branch.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, ...(ctx.branchIds ? { id: { in: ctx.branchIds } } : {}) }, select: { id: true, name: true }, orderBy: [{ isMain: "desc" }, { name: "asc" }] }),
      tx.service.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, priceMinor: { gt: 0n }, currency: ctx.tenant.currency }, select: { id: true, name: true, priceMinor: true, currency: true }, orderBy: { name: "asc" } }),
    ] as const),
  );
  return { wards: board.wards, branches, services };
}
