"use server";

import { revalidatePath } from "next/cache";
import type { FormState } from "@/lib/form-state";
import { toFormState } from "@/server/actions-util";
import { requireClinic } from "@/server/auth/guards";
import { installKit } from "@/server/clinic/kits/install";
import { addWorker } from "@/server/clinic/structure";
import { requestMeta } from "@/server/http";
import { removeConsumable, setConsumable } from "@/server/inventory/consumables";

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

/** Opens a department of a field with its services, forms, notes and medicines (or adds what is missing). */
export async function installKitAction(_: FormState, fd: FormData): Promise<FormState> {
  const slug = str(fd, "$slug");
  const ctx = await requireClinic(slug, "clinic.settings.manage");
  let r: Awaited<ReturnType<typeof installKit>>;
  try {
    r = await installKit(ctx, str(fd, "field"), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}`, "layout");
  const nothing = !r.services && !r.forms && !r.medicines;
  return { ok: true, message: nothing ? "structure.kitComplete" : "structure.kitAdded", messageValues: { services: r.services, forms: r.forms, medicines: r.medicines }, nonce: Date.now() };
}

export async function addWorkerAction(_: FormState, fd: FormData): Promise<FormState> {
  const slug = str(fd, "$slug");
  const ctx = await requireClinic(slug, "staff.manage");
  let username: string;
  try {
    username = await addWorker(ctx, Object.fromEntries(["fullName", "username", "password", "workplace", "specialty", "cabinet", "days", "start", "end"].flatMap((k) => (fd.has(k) ? [[k, str(fd, k)]] : []))), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return { ok: true, message: "structure.workerAdded", messageValues: { username }, nonce: Date.now() };
}

export async function consumableAction(_: FormState, fd: FormData): Promise<FormState> {
  const slug = str(fd, "$slug");
  const ctx = await requireClinic(slug, "services.manage");
  const serviceId = str(fd, "serviceId");
  try {
    if (fd.get("op") === "remove") await removeConsumable(ctx, serviceId, str(fd, "id"), await requestMeta());
    else await setConsumable(ctx, serviceId, { itemId: str(fd, "itemId"), quantity: str(fd, "quantity") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/services/${serviceId}`);
  return { ok: true, message: "consumables.saved", nonce: Date.now() };
}
