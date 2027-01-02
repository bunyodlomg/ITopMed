"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormState } from "@/lib/form-state";
import { formValues, toFormState } from "@/server/actions-util";
import { requireClinic } from "@/server/auth/guards";
import { saveLetterhead } from "@/server/clinic/branding";
import { importPriceList } from "@/server/clinic/price-list";
import { requestMeta } from "@/server/http";
import { cancelService, returnCredit } from "@/server/billing/cancel-service";
import { giveRelief } from "@/server/billing/relief";
import { replaceService, replacementOptions } from "@/server/billing/replace-service";
import { addExtraServices, approvePatientDebt, deskCheckIn, payPatientDebt } from "@/server/reception/desk";
import { doctorIntake, firstTarget } from "@/server/reception/doctor-intake";
import { startVisit } from "@/server/emr/record";
import { taskPath } from "@/server/emr/visit-tasks";
import { minorToDecimalString } from "@/lib/money";
import { PAYMENT_METHODS } from "@/server/billing/billing";
import { sendPapersToTelegram } from "@/server/papers/send";

async function clinicFrom(fd: FormData) {
  const slug = String(fd.get("$slug") ?? "");
  return { slug, ctx: await requireClinic(slug) };
}

function raw(fd: FormData): Record<string, unknown> {
  // Split payment: one amount field per method, "split_CASH", "split_CARD", ...
  const split = Object.fromEntries(PAYMENT_METHODS.map((m) => [m, String(fd.get(`split_${m}`) ?? "").trim()] as const).filter(([, v]) => v !== ""));
  return { ...Object.fromEntries(fd.entries()), serviceIds: fd.getAll("serviceIds").map(String), split };
}

/** Reception desk: patient + services + payment + measurements + queue number in one submit. */
export async function deskCheckInAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let appointmentId: string;
  let vitalsLost = false;
  try {
    const r = await deskCheckIn(ctx, raw(fd), await requestMeta());
    if (!r.ok) return { message: r.blocking ? "clinic.desk.duplicateBlocking" : "clinic.desk.duplicateFound", values: formValues(fd), nonce: Date.now() };
    appointmentId = r.appointmentId;
    vitalsLost = r.vitalsLost;
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/desk`);
  redirect(`/c/${slug}/desk?done=${appointmentId}${vitalsLost ? "&vitals=lost" : ""}`);
}

/** The doctor receives a patient who came in past the desk; the visit (or the only study's form) opens. */
export async function doctorIntakeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let r: Awaited<ReturnType<typeof doctorIntake>>;
  try {
    r = await doctorIntake(ctx, raw(fd), await requestMeta());
    if (!r.ok) return { message: r.blocking ? "clinic.desk.duplicateBlocking" : "clinic.desk.duplicateFound", values: formValues(fd), nonce: Date.now() };
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/my-queue`);
  redirect(taskPath(slug, r.encounterId, r.target));
}

/** Extra services (e.g. echo, ECG) decided during the visit: paid now or left as debt. */
export async function extraServicesAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let study: string | null = null;
  try {
    const meta = await requestMeta();
    await addExtraServices(ctx, raw(fd), meta);
    // Added by the doctor in the visit: the only study chosen opens its form at once.
    const appointmentId = String(fd.get("appointmentId") ?? "");
    if (fd.get("$open") === "1" && appointmentId && ctx.permissions.has("emr.write")) {
      const target = await firstTarget(ctx, appointmentId, fd.getAll("serviceIds").map(String));
      if (target !== "visit") study = taskPath(slug, await startVisit(ctx, appointmentId, meta), target);
    }
  } catch (e) {
    return toFormState(e, fd);
  }
  const back = String(fd.get("$back") ?? "");
  if (back.startsWith(`/c/${slug}/`)) revalidatePath(back);
  if (study) redirect(study);
  return { ok: true, message: "clinic.desk.extraAdded", nonce: Date.now() };
}

/** Groups of three digits for a message ("1 300 000"); no patient data. */
function plainAmount(minor: bigint, currency: string) {
  return minorToDecimalString(minor, currency).replace(/\.00$/, "").replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** Desk queue: take the patient's debt (all of it by default) in one step. */
export async function payDebtAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let r: Awaited<ReturnType<typeof payPatientDebt>>;
  try {
    r = await payPatientDebt(ctx, raw(fd), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/desk`);
  const fmt = (m: bigint) => plainAmount(m, ctx.tenant.currency);
  // Fully paid: the row's form disappears with the debt, so confirm at page level (amount only, no patient data in the URL).
  if (r.leftMinor === 0n) redirect(`/c/${slug}/desk?paid=${encodeURIComponent(fmt(r.paidMinor))}`);
  return { ok: true, message: "clinic.desk.debtPartlyPaid", messageValues: { paid: fmt(r.paidMinor), left: fmt(r.leftMinor) }, nonce: Date.now() };
}

/** Cashier: the patient pays everything they owe (or a part, or split over methods) before leaving. */
export async function checkoutPayAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const patientId = String(fd.get("patientId") ?? "");
  let r: Awaited<ReturnType<typeof payPatientDebt>>;
  try {
    r = await payPatientDebt(ctx, raw(fd), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/checkout`);
  revalidatePath(`/c/${slug}/desk`);
  redirect(`/c/${slug}/checkout?patient=${encodeURIComponent(patientId)}&paid=${encodeURIComponent(plainAmount(r.paidMinor, ctx.tenant.currency))}`);
}

/** Cashier: the patient may leave owing the rest (every open bill is marked approved; audited). */
export async function approvePatientDebtAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await approvePatientDebt(ctx, String(fd.get("patientId") ?? ""), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/checkout`);
  return { ok: true, message: "clinic.checkout.debtApproved", nonce: Date.now() };
}

export async function priceListAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let r: Awaited<ReturnType<typeof importPriceList>>;
  try {
    r = await importPriceList(ctx, { text: String(fd.get("text") ?? "") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/services`);
  return { ok: true, message: "clinic.services.priceListDone", messageValues: { created: r.created, updated: r.updated, skipped: r.skipped }, nonce: Date.now() };
}

/** Letterhead: logo (PNG/JPEG/WebP up to 300 KB) and licence line for printed documents. */
export async function letterheadAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const logo = fd.get("logo");
  try {
    await saveLetterhead(ctx, { licenseText: fd.get("licenseText"), locationUrl: fd.get("locationUrl"), channelUrl: fd.get("channelUrl"), removeLogo: fd.get("removeLogo"), logo: logo instanceof File ? logo : null }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  // The whole workspace: its header and browser tab show the new logo at once.
  revalidatePath(`/c/${slug}`, "layout");
  return { ok: true, message: "clinic.settings.letterheadSaved", nonce: Date.now() };
}

/** Desk: the finished visit's papers to the patient's own Telegram chat, as PDF or Word files. */
export async function sendPapersAction(_: FormState, fd: FormData): Promise<FormState> {
  const { ctx } = await clinicFrom(fd);
  let r: Awaited<ReturnType<typeof sendPapersToTelegram>>;
  try {
    r = await sendPapersToTelegram(ctx, { appointmentId: String(fd.get("appointmentId") ?? ""), format: String(fd.get("format") ?? "pdf"), items: fd.getAll("items").map(String) }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  if (r.sent === 0) return { message: "clinic.deskPrint.tgFailed", nonce: Date.now() };
  return { ok: r.failed === 0, message: r.failed ? "clinic.deskPrint.tgPartly" : "clinic.deskPrint.tgSent", messageValues: { sent: r.sent, failed: r.failed }, nonce: Date.now() };
}

/** Cashier: the money of a service taken off (or replaced by a cheaper one) is handed back. */
export async function returnCreditAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const patientId = String(fd.get("patientId") ?? "");
  let r: Awaited<ReturnType<typeof returnCredit>>;
  try {
    r = await returnCredit(ctx, patientId, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}`, "layout");
  redirect(`/c/${slug}/checkout?patient=${encodeURIComponent(patientId)}&returned=${encodeURIComponent(plainAmount(r.refundedMinor, r.currency))}`);
}

/** A patient who cannot pay: the rest of the chosen services is waived, no debt stays. */
export async function reliefAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const patientId = String(fd.get("patientId") ?? "");
  let r: Awaited<ReturnType<typeof giveRelief>>;
  try {
    r = await giveRelief(ctx, { patientId, lineIds: fd.getAll("lineIds").map(String), pays: fd.get("mode") === "part" ? String(fd.get("pays") ?? "") : "", reason: fd.get("reason"), note: String(fd.get("note") ?? "") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  // Every open list shows the new bill: desk, cashier, doctor's queue.
  revalidatePath(`/c/${slug}`, "layout");
  const to = fd.get("$from") === "checkout" ? `/c/${slug}/checkout?patient=${encodeURIComponent(patientId)}&` : `/c/${slug}/patients/${encodeURIComponent(patientId)}?`;
  redirect(`${to}relieved=${encodeURIComponent(plainAmount(r.waivedMinor, r.currency))}`);
}

/** The services another one can be replaced with, for the × dialog. */
export async function replacementOptionsAction(slug: string) {
  const ctx = await requireClinic(slug);
  return replacementOptions(ctx);
}

/**
 * The × beside a service (doctor's queue, visit, desk, cashier, bill): off the bill and today's work
 * everywhere; with "replaceWith", another service takes its place.
 */
export async function cancelServiceAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const lineId = String(fd.get("lineId") ?? "");
  const replaceWith = String(fd.get("replaceWith") ?? "");
  const target = lineId ? { lineId } : { patientId: String(fd.get("patientId") ?? ""), serviceId: String(fd.get("serviceId") ?? "") };
  try {
    if (replaceWith) await replaceService(ctx, target, replaceWith, await requestMeta());
    else await cancelService(ctx, target, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  // Every open list shows the new bill: queue, visit, desk, cashier.
  revalidatePath(`/c/${slug}`, "layout");
  return { ok: true, nonce: Date.now() };
}
