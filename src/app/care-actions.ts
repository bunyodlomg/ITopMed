"use server";

import { taskPath } from "@/server/emr/visit-tasks";
import { DomainError } from "@/server/errors";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ConsentPurpose } from "@/generated/prisma/client";
import type { FormState } from "@/lib/form-state";
import { formValues, toFormState } from "@/server/actions-util";
import { bookAppointment, cancelAppointment, checkIn, markNoShow, registerWalkIn, rescheduleAppointment } from "@/server/appointments/appointments";
import { isLocalDate, localToInstant } from "@/server/scheduling/time";
import { requireClinic } from "@/server/auth/guards";
import { NOTE_SECTIONS, addAllergy, addDiagnosis, amendNote, finishEncounter, getEncounter, recordVitals, saveDraft, setClinicalStatus, setNextVisit, signNote, startVisit } from "@/server/emr/record";
import { addDiagnosticResult, markDiagnosticError } from "@/server/emr/diagnostics";
import { requestMeta } from "@/server/http";
import { addPrescription, addPrescriptions, applyPrescriptionScheme, cancelPrescription, cancelPrescriptions, changePrescription } from "@/server/emr/prescriptions";
import { applyNoteTemplate } from "@/server/emr/documents";
import { addPhrase, removePhrase } from "@/server/emr/doctor-lines";
import { acceptPlan, applyPlanAtCheckIn, declinePlannedService } from "@/server/emr/next-visit-plan";
import { hideSuggestion } from "@/server/emr/treatment-assist";
import { removePatientFile } from "@/server/patients/files";
import { saveVisitSheet } from "@/server/emr/visit-sheet";
import { saveVisitAsTemplate } from "@/server/emr/treatment-templates";
import { copyPreviousNote } from "@/server/emr/assist";
import { deleteImportedPaper } from "@/server/import/word";
import { setMyPaperOption } from "@/server/clinic/paper-options";
import { closeDispensary, enrollDispensary, markFollowUpDone } from "@/server/emr/dispensary";
import { addNursingRecord, getPatientHistory, savePatientHistory } from "@/server/emr/history";
import { cookies } from "next/headers";
import { BREAK_GLASS_REASONS } from "@/server/emr/access";
import { CONSENT_METHODS, CONSENT_PURPOSES, recordConsent, registerPatient, updatePatient, withdrawConsent } from "@/server/patients/patients";

async function clinicFrom(fd: FormData) {
  const slug = String(fd.get("$slug") ?? "");
  return { slug, ctx: await requireClinic(slug) };
}
const ok = (message: string, messageValues?: Record<string, string | number>): FormState => ({ ok: true, message, messageValues, nonce: Date.now() });
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");

function patientFields(fd: FormData) {
  return {
    ...Object.fromEntries(["lastName", "firstName", "middleName", "birthDate", "sex", "phone", "address", "preferredLocale", "pinfl", "passport"].map((k) => [k, str(fd, k)])),
    // Only when the form has them (otherwise the stored values stay).
    ...Object.fromEntries(["referralSource", "referralDetail", "benefitCategoryId"].filter((k) => fd.has(k)).map((k) => [k, str(fd, k)])),
  };
}

// ───────────── Patients ─────────────

export async function registerPatientAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const method = str(fd, "consentMethod");
  const consents = fd
    .getAll("consents")
    .map(String)
    .filter((p): p is (typeof CONSENT_PURPOSES)[number] => (CONSENT_PURPOSES as readonly string[]).includes(p))
    .map((purpose) => ({ purpose: purpose as ConsentPurpose, method: (CONSENT_METHODS as readonly string[]).includes(method) ? (method as (typeof CONSENT_METHODS)[number]) : "VERBAL_RECORDED" }));
  let result: Awaited<ReturnType<typeof registerPatient>>;
  try {
    result = await registerPatient(ctx, patientFields(fd), { confirmNotDuplicate: fd.get("confirmNotDuplicate") === "on", consents }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  if (!result.ok) {
    const values = Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$")).map(([k, v]) => [k, String(v)]));
    return { values, nonce: Date.now(), data: { duplicates: result.duplicates, blocking: result.blocking } };
  }
  redirect(`/c/${slug}/patients/${result.id}?registered=${encodeURIComponent(result.mrn)}`);
}

export async function updatePatientAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const id = str(fd, "patientId");
  try {
    await updatePatient(ctx, id, patientFields(fd), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  redirect(`/c/${slug}/patients/${id}?saved=1`);
}

export async function consentAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const patientId = str(fd, "patientId");
  try {
    if (fd.get("op") === "withdraw") await withdrawConsent(ctx, str(fd, "consentId"), await requestMeta());
    else await recordConsent(ctx, patientId, { purpose: str(fd, "purpose"), method: str(fd, "method") }, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/patients/${patientId}`);
  return ok(fd.get("op") === "withdraw" ? "clinic.patients.withdrawn" : "clinic.patients.granted");
}

// ───────────── Booking & queue ─────────────

export async function bookAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await bookAppointment(
      ctx,
      { patientId: str(fd, "patientId"), doctorProfileId: str(fd, "doctorProfileId"), startsAt: str(fd, "startsAt"), serviceId: str(fd, "serviceId"), source: str(fd, "source") || "FRONT_DESK", adminNote: str(fd, "adminNote") },
      await requestMeta(),
    );
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/appointments`);
  redirect(`/c/${slug}/patients/${str(fd, "patientId")}?booked=1`);
}

export async function queueAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const id = str(fd, "appointmentId");
  const op = str(fd, "op");
  const meta = await requestMeta();
  try {
    if (op === "check_in") {
      const n = await checkIn(ctx, id, meta);
      // What the doctor planned for this return goes on the bill; a bill that cannot be made never blocks the queue.
      await applyPlanAtCheckIn(ctx, id, meta).catch((e) => {
        if (!(e instanceof DomainError)) throw e;
      });
      revalidatePath(`/c/${slug}/queue`);
      return ok("clinic.queue.checkedIn", { number: n });
    }
    if (op === "no_show") await markNoShow(ctx, id, meta);
    else if (op === "cancel") await cancelAppointment(ctx, id, str(fd, "reason"), meta);
    else return { message: "errors.invalidInput" };
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/queue`);
  return ok("clinic.queue.statusChanged");
}

export async function walkInAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await registerWalkIn(ctx, { patientId: str(fd, "patientId"), doctorProfileId: str(fd, "doctorProfileId"), branchId: str(fd, "branchId"), serviceId: str(fd, "serviceId"), adminNote: str(fd, "adminNote") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  redirect(`/c/${slug}/queue?added=1`);
}

// ───────────── Visits & medical record ─────────────

export async function startVisitAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let encounterId: string;
  try {
    encounterId = await startVisit(ctx, str(fd, "appointmentId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  redirect(`/c/${slug}/encounters/${encounterId}`);
}

/**
 * A button of the doctor's queue (a paid service): starts the visit if needed and
 * opens the service's form (or the visit). The target is re-checked on the server.
 */
export async function openTaskAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let encounterId: string;
  try {
    encounterId = await startVisit(ctx, str(fd, "appointmentId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  redirect(taskPath(slug, encounterId, str(fd, "target")));
}

/**
 * "Create the history": the generated complaints and history text go into the
 * doctor's draft note (added after what is already written), the anamnesis
 * flags into the patient's history (other fields kept), and each ticked
 * diagnosis is recorded (the first as the main one). Then the visit sheet.
 */
export async function historyWizardAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  try {
    const meta = await requestMeta();
    const { encounter: e } = await getEncounter(ctx, encounterId, meta);
    const draft = e.notes.find((n) => n.status === "DRAFT" && n.authorId === ctx.principal.user.id);
    if (!draft) throw new DomainError("errors.noteSigned");
    const join = (a: string | null, b: string) => [a?.trim(), b.trim()].filter(Boolean).join("\n");
    const sections = Object.fromEntries(NOTE_SECTIONS.map((k) => [k, (draft as Record<string, unknown>)[k] ?? ""])) as Record<(typeof NOTE_SECTIONS)[number], string>;
    await saveDraft(ctx, draft.id, { ...sections, complaints: join(sections.complaints, str(fd, "complaintsText")), history: join(sections.history, str(fd, "historyText")) }, meta);

    const h = await getPatientHistory(ctx, e.patient.id, meta);
    const keep = (v: unknown) => (v === null || v === undefined ? "" : String(v));
    const years = str(fd, "hypertensionYears");
    const heredity = fd.get("heredity") === "1";
    await savePatientHistory(
      ctx,
      e.patient.id,
      {
        pregnancy: keep(h?.pregnancy),
        pregnancyWeeks: keep(h?.pregnancyWeeks),
        priorMyocardialInfarction: str(fd, "priorMyocardialInfarction") === "yes" ? "yes" : h?.priorMyocardialInfarction === true ? "yes" : h?.priorMyocardialInfarction === false ? "no" : "",
        diabetes: str(fd, "diabetes") || keep(h?.diabetes),
        smoking: str(fd, "smoking") || keep(h?.smoking),
        hypertensionYears: years || keep(h?.hypertensionYears),
        hereditary: h?.hereditary || (heredity ? str(fd, "heredityText") || "+" : ""),
        surgeries: keep(h?.surgeries),
        otherNotes: keep(h?.otherNotes),
      },
      meta,
    );

    const ticked = fd.getAll("dx").map(String).slice(0, 12);
    for (const [i, v] of ticked.entries()) {
      const [code, ...rest] = v.split("|");
      await addDiagnosis(ctx, encounterId, { icd10Code: code ?? "", description: rest.join("|") || code || "", kind: i === 0 ? "PRIMARY" : "SECONDARY" }, meta);
    }
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  redirect(`/c/${slug}/encounters/${encounterId}#diagnoses`);
}

export async function noteAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const sections = { complaints: str(fd, "complaints"), history: str(fd, "history"), examination: str(fd, "examination"), assessment: str(fd, "assessment"), plan: str(fd, "plan") };
  const sign = fd.get("op") === "sign";
  try {
    if (sign) await signNote(ctx, str(fd, "noteId"), sections, await requestMeta());
    else await saveDraft(ctx, str(fd, "noteId"), sections, await requestMeta());
  } catch (e) {
    return { ...toFormState(e), values: sections };
  }
  revalidatePath(`/c/${slug}/encounters/${str(fd, "encounterId")}`);
  return { ...ok(sign ? "clinic.visit.signed" : "clinic.visit.draftSaved"), values: sections };
}

export async function amendAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await amendNote(ctx, str(fd, "noteId"), { reason: str(fd, "reason"), content: str(fd, "content") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return ok("clinic.visit.amended");
}

export async function diagnosisAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await addDiagnosis(ctx, str(fd, "encounterId"), { icd10Code: str(fd, "icd10Code"), description: str(fd, "description"), kind: str(fd, "kind"), stage: str(fd, "stage") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/encounters/${str(fd, "encounterId")}`);
  return ok("clinic.visit.diagnosisAdded");
}

export async function allergyAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await addAllergy(ctx, str(fd, "patientId"), { substance: str(fd, "substance"), reaction: str(fd, "reaction"), severity: str(fd, "severity") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return ok("clinic.visit.allergyAdded");
}

export async function vitalsAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const values = Object.fromEntries([...fd.entries()].filter(([k]) => /^[A-Z_0-9]+$/.test(k)).map(([k, v]) => [k, String(v)]));
  try {
    await recordVitals(ctx, str(fd, "patientId"), values, await requestMeta(), { encounterId: str(fd, "encounterId") || undefined });
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return ok("clinic.visit.vitalsRecorded");
}

export async function clinicalStatusAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await setClinicalStatus(ctx, fd.get("kind") === "allergy" ? "allergy" : "diagnosis", str(fd, "id"), str(fd, "status") as "RESOLVED", await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return ok("clinic.visit.statusUpdated");
}

/**
 * The visit sheet: one form, one save. "save" keeps a draft; "finish" signs
 * the note, closes the visit and goes back to today's patients.
 */
export async function visitSheetAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  const keys = ["complaints", "history", "examination", "plan", "dxPrimary", "dxSecondary", "dxComplication", "nextVisitDate"] as const;
  const values = Object.fromEntries(keys.map((k) => [k, str(fd, k)]));
  const op = String(fd.get("op") ?? "");
  const finish = op === "finish";
  // "paper:<path>": save, then open that paper of this visit (it prints what was just written).
  const paper = /^paper:(document\/[0-9a-f-]{36}|summary|prescription|lab-referral)$/.exec(op)?.[1] ?? null;
  try {
    const nextPlan = fd.has("nextPlan") ? { nextServices: str(fd, "nextServices"), nextLabs: str(fd, "nextLabs"), nextNote: str(fd, "nextNote") } : undefined;
    await saveVisitSheet(ctx, encounterId, { ...values, nextPlan }, finish, await requestMeta());
  } catch (e) {
    return { ...toFormState(e), values };
  }
  // "Save as template" (as in Word): the diagnosis, its medicines and the page's text, for the next patient.
  if (op === "template") {
    try {
      await saveVisitAsTemplate(ctx, encounterId, str(fd, "templateName"), { dxPrimary: values.dxPrimary ?? "", dxSecondary: values.dxSecondary ?? "", dxComplication: values.dxComplication ?? "", plan: values.plan ?? "" }, await requestMeta());
    } catch (e) {
      return { ...toFormState(e), values };
    }
    revalidatePath(`/c/${slug}/encounters/${encounterId}`);
    return { ...ok("visitSheet.tpl.saved"), values };
  }
  if (finish) redirect(`/c/${slug}/my-queue?finished=${/^[0-9a-f-]{36}$/.test(encounterId) ? encounterId : "1"}`);
  if (paper) redirect(`/c/${slug}/encounters/${encounterId}/${paper}`);
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  return { ...ok("clinic.visit.draftSaved"), values };
}

export async function finishVisitAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await finishEncounter(ctx, str(fd, "encounterId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  redirect(`/c/${slug}/my-queue?finished=1`);
}

/** Break-the-glass is a POST (origin-checked) — a crafted link cannot trigger it. */
export async function breakGlassAction(fd: FormData) {
  const { slug, ctx } = await clinicFrom(fd);
  if (!ctx.permissions.has("emr.read")) redirect(`/c/${slug}`);
  const patientId = str(fd, "patientId");
  const reason = str(fd, "bg");
  if (!/^[0-9a-f-]{36}$/.test(patientId) || !(BREAK_GLASS_REASONS as readonly string[]).includes(reason)) redirect(`/c/${slug}/patients`);
  (await cookies()).set(`itm_bg_${patientId}`, reason, { httpOnly: true, sameSite: "strict", secure: process.env.NODE_ENV === "production", path: `/c/${slug}/patients/${patientId}`, maxAge: 600 });
  redirect(`/c/${slug}/patients/${patientId}/record`);
}

export async function prescriptionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  try {
    const r = await addPrescription(
      ctx,
      encounterId,
      {
        drug: str(fd, "drug"),
        inn: str(fd, "inn"),
        dose: str(fd, "dose"),
        frequency: str(fd, "frequency"),
        route: str(fd, "route"),
        durationDays: str(fd, "durationDays"),
        times: str(fd, "times"),
        instructions: str(fd, "instructions"),
        allergyOverride: fd.get("allergyOverride") === "on",
        medicineId: str(fd, "medicineId"),
        saveToCatalog: fd.get("saveToCatalog") === "on",
      },
      await requestMeta(),
    );
    revalidatePath(`/c/${slug}/encounters/${encounterId}`);
    return ok(r.allergyOverride ? "clinic.rx.addedDespiteAllergy" : "clinic.rx.added");
  } catch (e) {
    return toFormState(e, fd);
  }
}

/** Adds the ticked lines of a ready-made prescription scheme to the visit. */
/** The sheet's quick treatment: several medicine lines (JSON) in one go. */
export async function quickRxAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  let lines: unknown[] = [];
  try {
    const parsed: unknown = JSON.parse(str(fd, "lines") || "[]");
    lines = Array.isArray(parsed) ? parsed : [];
  } catch {
    return { message: "errors.invalidInput", nonce: Date.now() };
  }
  try {
    const r = await addPrescriptions(ctx, encounterId, { lines, allergyOverride: fd.get("allergyOverride") === "on", skipExisting: fd.get("skipExisting") === "on" }, await requestMeta());
    revalidatePath(`/c/${slug}/encounters/${encounterId}`);
    return { ...ok(r.allergyOverride ? "clinic.rx.addedDespiteAllergy" : "clinic.rx.quickAdded", { count: r.count }), data: { ids: r.ids, others: r.others } };
  } catch (e) {
    return toFormState(e);
  }
}

/** Takes back the medicines a treatment template has just written. */
export async function undoRxAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    const count = await cancelPrescriptions(ctx, str(fd, "ids").split(",").filter(Boolean), await requestMeta());
    revalidatePath(`/c/${slug}/encounters/${str(fd, "encounterId")}`);
    return ok("clinic.rx.cancelled", { count });
  } catch (e) {
    return toFormState(e);
  }
}

/** The hours, dose or days of a medicine already on the sheet. */
export async function changePrescriptionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const raw = Object.fromEntries(["drug", "inn", "dose", "frequency", "route", "durationDays", "times", "instructions", "medicineId"].map((k) => [k, str(fd, k)]));
  try {
    await changePrescription(ctx, str(fd, "prescriptionId"), { ...raw, allergyOverride: fd.get("allergyOverride") === "on" }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/encounters/${str(fd, "encounterId")}`);
  return ok("clinic.rx.changed");
}

/** The doctor's own physiotherapy list: keep a line, take one off. */
export async function physioPhraseAction(_: FormState, fd: FormData): Promise<FormState> {
  const { ctx } = await clinicFrom(fd);
  try {
    if (str(fd, "op") === "remove") {
      await removePhrase(ctx, str(fd, "id"), await requestMeta());
      return { ok: true, nonce: Date.now() };
    }
    const id = await addPhrase(ctx, "physio", str(fd, "text"), await requestMeta());
    return { ok: true, nonce: Date.now(), data: { id } };
  } catch (e) {
    return toFormState(e);
  }
}

/** The plan made at the last visit: put it on today's bill, or take one service off ("not needed today"). */
export async function nextPlanAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  const op = str(fd, "op");
  try {
    if (op === "accept") await acceptPlan(ctx, encounterId, await requestMeta());
    else if (op.startsWith("decline:")) await declinePlannedService(ctx, encounterId, op.slice(8), await requestMeta());
    else return { message: "errors.invalidInput" };
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  return ok(op === "accept" ? "returnPlan.accepted" : "returnPlan.declined");
}

export async function removePatientFileAction(_: FormState, fd: FormData): Promise<FormState> {
  const { ctx } = await clinicFrom(fd);
  try {
    await removePatientFile(ctx, str(fd, "fileId"), await requestMeta());
    return { ok: true, nonce: Date.now() };
  } catch (e) {
    return toFormState(e);
  }
}

/** One click on a card of the doctor's own learned lists: that treatment / medicine is not offered again. */
export async function hideSuggestionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { ctx } = await clinicFrom(fd);
  try {
    await hideSuggestion(ctx, str(fd, "kind"), str(fd, "key"), await requestMeta());
    return ok("clinic.rx.hidden");
  } catch (e) {
    return toFormState(e);
  }
}

export async function applySchemeAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  try {
    const r = await applyPrescriptionScheme(ctx, encounterId, str(fd, "templateId"), { lines: fd.getAll("line").map(String), allergyOverride: fd.get("allergyOverride") === "on" }, await requestMeta());
    revalidatePath(`/c/${slug}/encounters/${encounterId}`);
    return ok(r.allergyOverride ? "clinic.rx.addedDespiteAllergy" : "clinic.rx.schemeApplied");
  } catch (e) {
    return toFormState(e);
  }
}

export async function cancelPrescriptionAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await cancelPrescription(ctx, str(fd, "prescriptionId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/encounters/${str(fd, "encounterId")}`);
  return ok("clinic.rx.cancelled");
}

export async function rescheduleAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const date = str(fd, "date");
  const time = /^(\d{2}):(\d{2})$/.exec(str(fd, "time"));
  if (!isLocalDate(date) || !time) return { message: "validation.date", nonce: Date.now() };
  const startsAt = localToInstant(date, Number(time[1]) * 60 + Number(time[2]), ctx.tenant.timezone).toISOString();
  try {
    await rescheduleAppointment(ctx, str(fd, "appointmentId"), { startsAt, doctorProfileId: str(fd, "doctorProfileId") }, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/queue`);
  revalidatePath(`/c/${slug}/appointments`);
  return ok("clinic.queue.rescheduled");
}

export async function applyNoteTemplateAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  try {
    await applyNoteTemplate(ctx, encounterId, str(fd, "templateId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  return ok("templates.applied");
}

export async function copyPreviousNoteAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  let copied: boolean;
  try {
    copied = await copyPreviousNote(ctx, encounterId, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  if (!copied) return { message: "errors.noPreviousNote", nonce: Date.now() };
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  return ok("clinic.visit.copied");
}

export async function historyAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const fields = ["pregnancy", "pregnancyWeeks", "priorMyocardialInfarction", "diabetes", "smoking", "hypertensionYears", "hereditary", "surgeries", "otherNotes"] as const;
  try {
    await savePatientHistory(ctx, str(fd, "patientId"), Object.fromEntries(fields.map((k) => [k, str(fd, k)])), await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  const back = str(fd, "$back");
  if (back.startsWith(`/c/${slug}/`)) revalidatePath(back);
  return ok("anamnesis.saved");
}

export async function nursingAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await addNursingRecord(ctx, str(fd, "patientId"), { kind: str(fd, "kind"), text: str(fd, "text"), drug: str(fd, "drug"), dose: str(fd, "dose"), route: str(fd, "route"), appointmentId: str(fd, "appointmentId") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/nurse`);
  return ok("nursingLog.saved");
}

export async function nextVisitAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const encounterId = str(fd, "encounterId");
  try {
    await setNextVisit(ctx, encounterId, { nextVisitDate: str(fd, "nextVisitDate") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  return ok("clinic.visit.nextVisitSaved");
}

export async function diagnosticAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  const raw = Object.fromEntries([...fd.entries()].filter(([k, v]) => !k.startsWith("$") && typeof v === "string").map(([k, v]) => [k, String(v)]));
  // The clinic's blank (usual wording, computed values, draft conclusion) is saved only once the doctor confirmed reading it.
  if (str(fd, "$confirm") === "1" && str(fd, "reviewed") !== "on") return { message: "reportEditor.notReviewed", values: formValues(fd), nonce: Date.now() };
  try {
    await addDiagnosticResult(ctx, str(fd, "patientId"), raw, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  const back = str(fd, "$back");
  if (back.startsWith(`/c/${slug}/`)) revalidatePath(back);
  // "Tayyor" on a form opened from the queue: back to the queue (the result is ready to print at the desk).
  const next = str(fd, "$next");
  if (next.startsWith(`/c/${slug}/`) && !next.includes("//", 3)) redirect(next);
  return ok("diagnostics.saved");
}

export async function diagnosticErrorAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await markDiagnosticError(ctx, str(fd, "resultId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  const back = str(fd, "$back");
  if (back.startsWith(`/c/${slug}/`)) revalidatePath(back);
  return ok("diagnostics.markedError");
}

// ───────────── Dispensary follow-up ─────────────

function revalidateDispensary(slug: string, encounterId: string) {
  if (encounterId) revalidatePath(`/c/${slug}/encounters/${encounterId}`);
  revalidatePath(`/c/${slug}/dispensary`);
}

export async function enrollDispensaryAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await enrollDispensary(ctx, str(fd, "patientId"), { group: str(fd, "group"), intervalDays: str(fd, "intervalDays"), firstDue: str(fd, "firstDue"), labs: str(fd, "labs"), note: str(fd, "note") }, await requestMeta());
  } catch (e) {
    return toFormState(e, fd);
  }
  revalidateDispensary(slug, str(fd, "encounterId"));
  return ok("clinic.dispensary.enrolled");
}

export async function followUpDoneAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  let next: string;
  try {
    next = await markFollowUpDone(ctx, str(fd, "planId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidateDispensary(slug, str(fd, "encounterId"));
  return ok("clinic.dispensary.followedUp", { date: next.split("-").reverse().join(".") });
}

export async function closeDispensaryAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await closeDispensary(ctx, str(fd, "planId"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidateDispensary(slug, str(fd, "encounterId"));
  return ok("clinic.dispensary.closed");
}

export async function deleteImportedPaperAction(_: FormState, fd: FormData): Promise<FormState> {
  const { slug, ctx } = await clinicFrom(fd);
  try {
    await deleteImportedPaper(ctx, str(fd, "id"), await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}/patients/${str(fd, "patientId")}/record`);
  revalidatePath(`/c/${slug}/patients/${str(fd, "patientId")}/papers`);
  return ok("clinic.wordImport.deleted");
}

/** The doctor switches one of their own paper choices on the paper itself (lab results, one sheet, drafted conclusion). */
export async function paperOptionAction(slug: string, key: string, on: boolean): Promise<FormState> {
  const ctx = await requireClinic(slug);
  try {
    await setMyPaperOption(ctx, key, on, await requestMeta());
  } catch (e) {
    return toFormState(e);
  }
  revalidatePath(`/c/${slug}`, "layout");
  return ok("clinic.paperOptions.saved");
}
