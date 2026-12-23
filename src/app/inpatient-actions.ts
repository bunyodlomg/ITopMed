"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { FormState } from "@/lib/form-state";
import { toFormState } from "@/server/actions-util";
import { requireClinic } from "@/server/auth/guards";
import { closePaymentPlan, createPaymentPlan } from "@/server/billing/payment-plans";
import { DomainError } from "@/server/errors";
import { requestMeta } from "@/server/http";
import { addBeds, addOrder, addRound, admitPatient, billBedDays, dischargePatient, movePatient, recordDose, saveWard, setBed, stopOrder } from "@/server/inpatient/inpatient";
import { addFeedback, closeFeedback } from "@/server/patients/feedback";
import { RECALL_LISTS, inviteRecall } from "@/server/patients/recall";

/** Inpatient care, payment plans, patients' feedback and invitations. Every service checks its own permission again. */
async function clinicFrom(fd: FormData) {
  const slug = String(fd.get("$slug") ?? "");
  return { slug, ctx: await requireClinic(slug) };
}
const ok = (message: string, messageValues?: Record<string, string | number>): FormState => ({ ok: true, message, messageValues, nonce: Date.now() });
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const fields = (fd: FormData, keys: string[]) => Object.fromEntries(keys.map((k) => [k, str(fd, k)]));

export async function wardAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    const meta = await requestMeta();
    if (str(fd, "op") === "beds") await addBeds(ctx, str(fd, "wardId"), str(fd, "count"), meta);
    else if (str(fd, "op") === "bed") await setBed(ctx, str(fd, "bedId"), str(fd, "state"), meta);
    else await saveWard(ctx, str(fd, "wardId") || null, fields(fd, ["branchId", "name", "serviceId"]), meta);
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/inpatient`, "layout");
  return ok("inpatient.saved");
}

export async function admitAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let id: string;
  try {
    id = await admitPatient(ctx, fields(fd, ["mrn", "bedId", "doctorProfileId", "reason"]), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  redirect(`/c/${slug}/inpatient/${id}`);
}

export async function stayAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const id = str(fd, "admissionId");
  let result = ok("inpatient.saved");
  try {
    const meta = await requestMeta();
    switch (str(fd, "op")) {
      case "move":
        await movePatient(ctx, id, str(fd, "bedId"), meta);
        break;
      case "bill": {
        const days = await billBedDays(ctx, id, meta);
        result = days ? ok("inpatient.billed", { days }) : ok("inpatient.nothingToBill");
        break;
      }
      case "discharge":
        await dischargePatient(ctx, id, fields(fd, ["outcome", "summary"]), meta);
        // The patient has left either way: a bill that cannot be made (no price set) is said, not hidden.
        try {
          const days = await billBedDays(ctx, id, meta);
          result = days ? ok("inpatient.dischargedBilled", { days }) : ok("inpatient.dischargedOk");
        } catch (e) {
          if (!(e instanceof DomainError)) throw e;
          result = ok("inpatient.dischargedNotBilled");
        }
        break;
      case "round":
        await addRound(ctx, id, fields(fd, ["temperature", "systolic", "diastolic", "pulse", "text", "plan"]), meta);
        break;
      case "order":
        await addOrder(ctx, id, fields(fd, ["medicine", "dose", "times", "days", "note", "itemId", "itemQuantity"]), meta);
        break;
      case "stop":
        await stopOrder(ctx, str(fd, "orderId"), meta);
        break;
      case "dose":
        await recordDose(ctx, fields(fd, ["orderId", "dueOn", "dueTime", "status", "stock"]), meta);
        break;
      default:
        return { message: "errors.invalidInput", nonce: Date.now() };
    }
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/inpatient`, "layout");
  return result;
}

export async function paymentPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const close = str(fd, "op") === "close";
  try {
    if (close) await closePaymentPlan(ctx, str(fd, "planId"), await requestMeta());
    else await createPaymentPlan(ctx, fields(fd, ["mrn", "parts", "firstDue", "downPayment"]), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/payment-plans`);
  return ok(close ? "paymentPlan.closed" : "paymentPlan.created");
}

/** "Invite everyone on this list who may be written to." */
export async function inviteAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    const list = RECALL_LISTS.find((l) => l === str(fd, "list"));
    if (!list) return { message: "errors.invalidInput", nonce: Date.now() };
    const { queued } = await inviteRecall(ctx, list, await requestMeta());
    revalidatePath(`/c/${slug}/recall`);
    return ok(queued ? "recall.invited" : "recall.nobody", { count: queued });
  } catch (e) {
    return toFormState(e, fd);
  }
}

export async function feedbackAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const close = str(fd, "op") === "close";
  try {
    if (close) await closeFeedback(ctx, str(fd, "id"), str(fd, "answer"), await requestMeta());
    else await addFeedback(ctx, fields(fd, ["mrn", "rating", "text"]), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/feedback`);
  return ok(close ? "feedback.answered" : "feedback.saved");
}
