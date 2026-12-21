import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { addInvoiceLine, createInvoice, removeInvoiceLine } from "./billing";
import { applyPriceRules } from "./rules";

/**
 * A bill the cashier puts together by hand (Billing) follows the same clinic rules as the desk's:
 * a repeat consultation within the free period costs nothing here too. The rules run after every
 * change, so the draft shows what the patient will really pay before it is issued.
 */
export async function openBill(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<string> {
  const id = await createInvoice(ctx, raw, meta);
  await applyPriceRules(ctx, id, {}, meta);
  return id;
}

export async function addBillLine(ctx: ClinicContext, invoiceId: string, raw: unknown, meta: RequestMeta) {
  await addInvoiceLine(ctx, invoiceId, raw, meta);
  await applyPriceRules(ctx, invoiceId, {}, meta);
}

export async function removeBillLine(ctx: ClinicContext, invoiceId: string, lineId: string, meta: RequestMeta) {
  await removeInvoiceLine(ctx, lineId, meta);
  await applyPriceRules(ctx, invoiceId, {}, meta);
}
