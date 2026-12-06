import { ArrowLeft, Check, ChevronDown, FileText, FlaskConical, FolderHeart, History, LayoutGrid, ListChecks, Plus, Printer, Stethoscope } from "lucide-react";
import { MoreMenu } from "@/components/ui/more-menu";
import { LabReferralPicker, type PickerGroup } from "@/components/lab-referral-picker";
import { LAB_CATALOG, labCatalogKeys, labItemName } from "@/lib/lab-catalog";
import { getLabReferral } from "@/server/emr/lab-referral";
import { paperLocale } from "@/lib/uz-script";
import { HistoryButton, HistoryDock } from "@/components/history-dock";
import { PatientHistory } from "@/components/patient-history";
import { patientTimeline } from "@/server/emr/timeline";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { AllergyBanner } from "@/components/clinical";
import { patientName } from "@/components/patients";
import { Form, SubmitButton } from "@/components/ui/form";
import { MedicinePicker } from "@/components/medicine-picker";
import { TabletFractionPicture } from "@/components/tablet-fraction";
import { DOSE_SUGGESTIONS } from "@/lib/tablet-fraction";
import { Alert, ButtonLink, Card, CardBody, buttonClass, moreItemClass } from "@/components/ui/primitives";
import { VisitSheet, type SheetTemplate, type SheetValues } from "@/components/visit-sheet";
import { bmi as bmiCalc } from "@/lib/calculators";
import { rxDrugLabel, rxHowText } from "@/lib/rx";
import { rxWords } from "@/server/papers/visit-values";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { printOnlyAtDesk } from "@/server/clinic/policy";
import { listTemplates, templatesForVisit, untouchedStarterIds } from "@/server/clinic/templates";
import { withAppContext } from "@/server/db";
import { frequentDiagnoses } from "@/server/emr/assist";
import { todayStudies } from "@/server/emr/diagnostics";
import type { getEncounter } from "@/server/emr/record";
import { previousVisitSheet } from "@/server/emr/visit-sheet";
import { doctorQueueTasks } from "@/server/emr/visit-tasks";
import type { RequestMeta } from "@/server/auth/platform-auth";
import { historyBefore, patientVisitSummaries } from "@/server/patients/overview";
import { addDays, instantToLocalDate } from "@/server/scheduling/time";
import { cancelPrescriptionAction, openTaskAction, prescriptionAction, quickRxAction, visitSheetAction } from "../../../../care-actions";
import { labReferralAction } from "../../../../lab-actions";
import { TreatmentAssist } from "@/components/treatment-assist";
import { RxQuickWrite } from "@/components/rx-quick-write";
import { SheetBlock } from "@/components/sheet-block";
import { doctorTreatmentKnowledge, previousTreatment } from "@/server/emr/treatment-assist";
import { suggestDiagnoses } from "@/lib/dx-suggest";
import { parseSchemeContent } from "@/lib/rx-scheme";

type EncounterData = Awaited<ReturnType<typeof getEncounter>>;

/** The sheet's form: the paper buttons below it submit it (save, then open the paper). */
const SHEET_FORM_ID = "visit-sheet";

/**
 * The visit as the doctor works it: who the patient is (one line), what they
 * came for today (each study one button, done ones ticked), and the visit
 * sheet — one paper-like form, already filled with the clinic's own text —
 * and the medicines (dose as a tablet piece, the four times of the day).
 * Everything else (prescription schemes, lab orders, calculators, dental
 * chart, dispensary…) lives in the full record, one click away.
 */
export async function VisitSheetPage({ ctx, data, meta }: { ctx: ClinicContext; data: EncounterData; meta: RequestMeta }) {
  const [t, tv, format] = await Promise.all([getTranslations(), getTranslations("visitSheet"), getFormatter()]);
  const { encounter: e, allergies, isOwn } = data;
  const s = ctx.tenant.slug;
  const tz = ctx.tenant.timezone;
  const open = e.status === "OPEN";
  const canWrite = isOwn && open && ctx.permissions.has("emr.write");
  const canPrescribe = isOwn && open && ctx.permissions.has("prescriptions.write");
  const activeRx = e.prescriptions.filter((p) => p.status === "ACTIVE");
  const words = rxWords(t as unknown as Parameters<typeof rxWords>[0]);
  const db = { tenantId: ctx.tenant.id, userId: ctx.principal.user.id };

  // What the patient came (and paid) for today, as the queue shows it.
  const appt = e.appointmentId ? await withAppContext(db, (tx) => tx.appointment.findUnique({ where: { id: e.appointmentId! }, select: { id: true, serviceId: true, status: true, startsAt: true } })) : null;
  const tasks = appt ? ((await doctorQueueTasks(ctx, [{ appointmentId: appt.id, patientId: e.patient.id, sex: e.patient.sex, serviceId: appt.serviceId, status: appt.status }])).get(appt.id) ?? []).filter((x) => x.target !== "visit") : [];
  const [studies, visits, previous, frequent, deskOnly, knowledge, prevRx, past, referral] = await Promise.all([
    ctx.permissions.has("emr.write") ? todayStudies(ctx, e.patient.id, meta) : Promise.resolve(null),
    patientVisitSummaries(ctx, [e.patient.id]),
    canWrite ? previousVisitSheet(ctx, { id: e.id, patientId: e.patient.id, startedAt: e.startedAt }) : Promise.resolve(null),
    canWrite ? frequentDiagnoses(ctx, 10) : Promise.resolve([]),
    printOnlyAtDesk(ctx),
    canWrite || canPrescribe ? doctorTreatmentKnowledge(ctx) : Promise.resolve({ kb: [], favorites: [] }),
    canPrescribe ? previousTreatment(ctx, { id: e.id, patientId: e.patient.id, startedAt: e.startedAt }) : Promise.resolve(null),
    // The patient's past beside the sheet (this visit left out).
    patientTimeline(ctx, e.patient.id, meta, { excludeEncounterId: e.id }),
    getLabReferral(ctx, e.id),
  ]);
  const serviceIds = appt?.serviceId ? [appt.serviceId] : [];
  const templates = e.doctorProfileId ? await templatesForVisit(ctx, { doctorProfileId: e.doctorProfileId, serviceIds }) : await listTemplates(ctx);
  // A clinic that brought its own blanks (its Word forms) works from those alone: the untouched
  // ready-made ones would only add look-alike buttons ("Kardiolog ko'ruvi" beside "Кардиолог кўруви").
  const starters = await untouchedStarterIds(templates);
  const ownFirst = <T extends { id: string }>(list: T[]) => {
    const own = list.filter((x) => !starters.has(x.id));
    return own.length ? own : list;
  };
  // Today's measurements, newest first (the desk takes them).
  const latest = new Map<string, number>();
  for (const v of [...e.vitals].sort((a, b) => +b.measuredAt - +a.measuredAt)) if (!latest.has(v.kind)) latest.set(v.kind, Number(v.value));
  // The blank's "А/Б __/__" (blood pressure) gets the pressure the desk measured, so the doctor does not retype it.
  const sys = latest.get("SYSTOLIC_BP");
  const dia = latest.get("DIASTOLIC_BP");
  const withBp = (text: string) => (sys !== undefined && dia !== undefined ? text.replace(/_{2,}\s*\/\s*_{2,}/, `${sys}/${dia}`) : text);
  // Newest first: the clinic's own blank (added after the starter set) opens the sheet.
  const noteTemplates: SheetTemplate[] = ownFirst(templates.filter((x) => x.kind === "NOTE"))
    .sort((a, b) => +b.createdAt - +a.createdAt)
    .map((x) => {
      let c: Record<string, string> = {};
      try {
        c = JSON.parse(x.content) as Record<string, string>;
      } catch {
        /* a broken template offers nothing */
      }
      return { id: x.id, name: x.name, values: { complaints: c.complaints ?? "", history: c.history ?? "", examination: withBp(c.examination ?? ""), plan: c.plan ?? "", dxPrimary: c.assessment ?? "" } };
    });
  // The clinic's own papers (added after the starter set) first.
  const allDocs = templates.filter((x) => x.kind === "DOCUMENT");
  const docTemplates = ownFirst(allDocs).sort((a, b) => +b.createdAt - +a.createdAt);
  // The built-in visit summary only when the clinic has no papers of its own (nor one with that name).
  const summaryTitle = t("clinic.summary.title");
  const showSummary = allDocs.every((d) => starters.has(d.id)) && !allDocs.some((d) => d.name.trim().toLowerCase() === summaryTitle.trim().toLowerCase());
  const canPrintHere = !deskOnly || ctx.permissions.has("documents.print");

  // Today's measurements in one line.
  const bmiNow = bmiCalc({ weightKg: latest.get("WEIGHT"), heightCm: latest.get("HEIGHT") });
  const vitals = [
    latest.has("SYSTOLIC_BP") ? `${t("clinic.desk.bp")} ${latest.get("SYSTOLIC_BP")}/${latest.get("DIASTOLIC_BP") ?? "—"}` : null,
    latest.has("HEART_RATE") ? `${t("clinic.desk.pulse")} ${latest.get("HEART_RATE")}` : null,
    latest.has("WEIGHT") ? `${t("clinic.desk.weight")} ${latest.get("WEIGHT")}` : null,
    latest.has("HEIGHT") ? `${t("clinic.desk.height")} ${latest.get("HEIGHT")}` : null,
    bmiNow.ok ? `${tv("bmi")} ${bmiNow.value.bmi}` : null,
  ].filter(Boolean);
  const year = Number(instantToLocalDate(new Date(), tz).slice(0, 4));
  const age = year - e.patient.birthDate.getUTCFullYear();
  const visit = historyBefore(visits.get(e.patient.id), appt?.startsAt ?? e.startedAt ?? new Date());

  const note = e.notes.find((n) => n.status === "DRAFT" && n.authorId === ctx.principal.user.id) ?? null;
  const signed = e.notes.filter((n) => n.status === "SIGNED");
  const dx = (k: string) => e.diagnoses.filter((d) => d.kind === k).map((d) => d.description).join("\n");
  const initial: SheetValues = {
    complaints: note?.complaints ?? "",
    history: note?.history ?? "",
    examination: note?.examination ?? "",
    plan: note?.plan ?? "",
    dxPrimary: dx("PRIMARY"),
    dxSecondary: dx("SECONDARY"),
    dxComplication: dx("COMPLICATION"),
    nextVisitDate: e.nextVisitDate ? e.nextVisitDate.toISOString().slice(0, 10) : "",
  };
  const today = instantToLocalDate(new Date(), tz);
  // What the sheet writes by itself (measurements line, diagnosis suggestion, quick phrases) follows
  // the blank's script: a Cyrillic Word blank gets "пульс 84 марта/дақ", not a Latin line inside it.
  const locale = await getLocale();
  const pLocale = paperLocale(locale, Object.values(noteTemplates[0]?.values ?? {}).join(" "));
  const tp = await getTranslations({ locale: pLocale, namespace: "visitSheet" });
  // Auto-fill: today's measurements as an examination line, and a diagnosis to start from
  // (the patient's previous one; for a first visit, a conservative rule on today's pressure / BMI).
  const spo2 = latest.get("SPO2");
  const temp = latest.get("TEMPERATURE");
  const vitalsLine = [
    sys !== undefined && dia !== undefined ? tp("examBp", { value: `${sys}/${dia}` }) : null,
    latest.has("HEART_RATE") ? tp("examPulse", { value: latest.get("HEART_RATE")! }) : null,
    spo2 !== undefined ? tp("examSpo2", { value: spo2 }) : null,
    temp !== undefined ? tp("examTemp", { value: temp }) : null,
    latest.has("WEIGHT") ? tp("examWeight", { value: latest.get("WEIGHT")! }) : null,
    latest.has("HEIGHT") ? tp("examHeight", { value: latest.get("HEIGHT")! }) : null,
    bmiNow.ok ? tp("examBmi", { value: bmiNow.value.bmi }) : null,
  ]
    .filter(Boolean)
    .join(", ");
  const tdx = await getTranslations({ locale: pLocale, namespace: "dxSuggest" });
  const ruleDx = suggestDiagnoses({ systolic: sys, diastolic: dia, systolicLeft: latest.get("SYSTOLIC_BP_LEFT"), diastolicLeft: latest.get("DIASTOLIC_BP_LEFT"), weightKg: latest.get("WEIGHT"), heightCm: latest.get("HEIGHT"), existing: e.diagnoses.filter((d) => d.status === "ACTIVE").map((d) => d.icd10Code) })
    .map((x) => tdx(x.code.replace(".", "_") as never))
    .join("\n");
  // Without the pressure, for a blank that already prints it.
  const vitalsRest = vitalsLine
    .split(", ")
    .filter((x) => sys === undefined || dia === undefined || !x.includes(`${sys}/${dia}`))
    .join(", ");
  const sentence = (x: string) => (x ? `${x.charAt(0).toLocaleUpperCase()}${x.slice(1)}.` : "");
  const assist = { vitalsLine: sentence(vitalsLine), vitalsRest: sentence(vitalsRest),vitalsMarker: sys !== undefined && dia !== undefined ? `${sys}/${dia}` : vitalsLine, dx: previous?.dxPrimary?.trim() || ruleDx, dxSecondary: previous?.dxSecondary ?? "", dxComplication: previous?.dxComplication ?? "", kb: knowledge.kb };
  const schemes = templates
    .filter((x) => x.kind === "PRESCRIPTION")
    .map((x) => ({
      id: x.id,
      name: x.name,
      lines: parseSchemeContent(x.content).items.map((it) => ({ drug: it.drug, inn: it.inn ?? "", dose: it.dose, frequency: it.frequency, route: "", durationDays: it.durationDays ?? "", times: it.times ?? "", instructions: it.instructions ?? "", medicineId: "" })),
    }))
    .filter((x) => x.lines.length > 0);
  const hasQuick = knowledge.kb.length > 0 || knowledge.favorites.length > 0 || Boolean(prevRx?.lines.length) || schemes.length > 0;
  const tvAll = await getTranslations({ locale: pLocale, namespace: "clinic.visit" });
  const doneStudies = (studies?.results ?? []).filter((r) => !r.enteredInErrorAt);

  const th = await getTranslations("history");
  const thp = await getTranslations("help");
  // The main diagnosis of the latest earlier visit (the doctor's latest picture of this patient).
  const mainDx = past.activeDx.filter((d) => d.current && d.kind === "PRIMARY").slice(0, 2);
  // A first visit has no past to show: the sheet keeps the page to itself.
  const hasPast = past.visitCount > 0 || past.studies.length > 0;
  const sheetOpen = Boolean(canWrite && note);
  // The lab blank in the screen's language (the printed referral picks its own language).
  const tl = await getTranslations("labRef");
  const tAll = t as unknown as (k: string) => string;
  const labGroups: PickerGroup[] = LAB_CATALOG.map((g) => ({
    key: g.group,
    label: tAll(`labCatalog.groups.${g.group}`),
    tests: g.tests.map((x) => ({ code: x.code, label: tAll(`labCatalog.tests.${x.code}`), variants: (x.variants ?? []).map((v) => ({ key: v, label: tAll(`labCatalog.variants.${v}`) })) })),
  }));
  const labNames = Object.fromEntries(labCatalogKeys().map((k) => [k, labItemName(k, tAll)]));

  return (
    // Wide screen: the sheet and, beside it, the patient's past (always in view). Narrower: the
    // sheet alone at full width; the past opens from the "Patient history" button.
    <div className={hasPast ? "mx-auto w-full max-w-4xl xl:grid xl:max-w-[88rem] xl:grid-cols-[minmax(0,1fr)_25rem] xl:items-start xl:gap-6" : "mx-auto w-full max-w-4xl"}>
    <div className="min-w-0 space-y-4">
      {/* The patient in one block */}
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-[18px] border border-border-strong bg-surface px-4 py-4 shadow-card sm:px-6">
        <div className="min-w-0">
          <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.03em] sm:text-[1.875rem]">{patientName(e.patient)}</h1>
          <p className="mt-1 text-[0.9375rem] text-text-2">
            {t("clinic.desk.age", { age })} ({e.patient.birthDate.getUTCFullYear()}) · {t(`sex.${e.patient.sex}`)}
            {e.patient.address ? ` · ${e.patient.address}` : ""}
          </p>
          <p className="mt-1.5 text-[0.875rem]">
            {visit.lastEarlier ? (
              <span className="text-text-2">{t("clinic.patients.returning", { count: visit.earlier, date: format.dateTime(visit.lastEarlier.at, { dateStyle: "medium", timeZone: tz }), doctor: visit.lastEarlier.doctor })}</span>
            ) : (
              <span className="inline-flex rounded-full bg-accent-soft px-2.5 py-0.5 font-semibold text-accent">{t("clinic.patients.firstVisit")}</span>
            )}
          </p>
          {/* A returning patient's standing diagnosis, readable without opening anything */}
          {mainDx.length ? (
            <p className="mt-1.5 text-[0.875rem]">
              <span className="text-text-3">{th("mainDx")}: </span>
              <span className="font-semibold">{mainDx.map((d) => d.text).join("; ")}</span>
            </p>
          ) : null}
          {/* Today's measurements from the desk, each one readable at a glance */}
          {vitals.length ? (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {vitals.map((v) => (
                <li key={v} className="rounded-[8px] border border-border-strong bg-surface-2 px-2.5 py-1 text-[0.875rem] font-semibold tabular-nums text-text">
                  {v}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPast ? (
            <span data-help={thp("sheet.history")} className="contents">
            <HistoryButton className={buttonClass("primary", "sm", "xl:hidden")}>
              <History aria-hidden className="size-4" /> {th("openCount", { count: past.visitCount })}
            </HistoryButton>
            </span>
          ) : null}
          <span data-help={thp("sheet.patientRecord")} className="contents">
          <ButtonLink href={`/c/${s}/patients/${e.patient.id}/record`} variant="secondary" size="sm">
            <FolderHeart aria-hidden className="size-4" />
            {tv("patientRecord")}
          </ButtonLink>
          </span>
          {/* Rarely needed: one small menu instead of three more buttons */}
          <span data-help={thp("sheet.more")} className="contents">
          <MoreMenu label={t("common.more")}>
            <Link href={`/c/${s}/my-queue`} className={moreItemClass}>
              <ArrowLeft aria-hidden className="size-4 text-text-2" /> {tv("backToQueue")}
            </Link>
            {canWrite && note ? (
              <Link href={`/c/${s}/encounters/${e.id}/history`} className={moreItemClass}>
                <ListChecks aria-hidden className="size-4 text-text-2" /> {tv("historyWizard")}
              </Link>
            ) : null}
            <Link href={`/c/${s}/encounters/${e.id}?view=full`} className={moreItemClass}>
              <LayoutGrid aria-hidden className="size-4 text-text-2" /> {tv("fullRecord")}
            </Link>
          </MoreMenu>
          </span>
        </div>
      </header>
      <AllergyBanner allergies={allergies} />

      {/* Today's studies: one button each */}
      {(open && canWrite && tasks.length) || doneStudies.length ? (
        <SheetBlock owner={ctx.principal.user.id} block="studies">
        <Card>
          <CardBody className="space-y-3 py-4 sm:py-4">
            <p className="text-[0.875rem] font-semibold">{tv("todayWork")}</p>
            <div data-help={thp("sheet.todayWork")} className="flex flex-wrap gap-2">
              {open && canWrite
                ? tasks.map((task) => (
                    <Form key={`${task.serviceId}-${task.target}`} action={openTaskAction} className="space-y-0">
                      <input type="hidden" name="$slug" value={s} />
                      <input type="hidden" name="appointmentId" value={appt!.id} />
                      <input type="hidden" name="target" value={task.target} />
                      <button className={buttonClass(task.done ? "secondary" : "primary", "md", task.done ? "text-success" : "")}>
                        {task.done ? <Check aria-hidden className="size-4" /> : <Stethoscope aria-hidden className="size-4" />}
                        {task.name}
                      </button>
                    </Form>
                  ))
                : null}
            </div>
            {doneStudies.length ? (
              <ul className="space-y-1.5">
                {doneStudies.map((r) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-[0.875rem]">
                    <span className="flex min-w-0 items-center gap-2">
                      <Check aria-hidden className="size-4 shrink-0 text-success" />
                      <span className="font-medium">{r.title}</span>
                      <span className="text-text-3">{format.dateTime(r.performedAt, { timeStyle: "short", timeZone: tz })}</span>
                    </span>
                    {canPrintHere ? (
                      <Link href={`/c/${s}/diagnostics/${r.id}/print`} className={buttonClass("ghost", "sm")}>
                        <Printer aria-hidden className="size-4" /> {t("diagnostics.print")}
                      </Link>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </CardBody>
        </Card>
        </SheetBlock>
      ) : null}

      {sheetOpen ? (
        <VisitSheet
          formId={SHEET_FORM_ID}
          action={visitSheetAction}
          slug={s}
          encounterId={e.id}
          initial={initial}
          templates={noteTemplates}
          previous={previous ? { ...previous, nextVisitDate: "", when: format.dateTime(previous.signedAt ?? new Date(), { dateStyle: "medium", timeZone: tz }) } : null}
          frequent={frequent.map((f) => f.description)}
          phrases={{ complaints: tvAll.raw("complaints") as string[], examination: [...(tvAll.raw("heart") as string[]), ...(tvAll.raw("lungs") as string[]), ...(tvAll.raw("edema") as string[])] }}
          canFinish={ctx.permissions.has("emr.sign")}
          minNextVisit={addDays(today, 1)}
          assist={assist}
          owner={ctx.principal.user.id}
          canSaveTemplate={ctx.permissions.has("clinic.settings.manage")}
          papers={
            canPrintHere
              ? [
                  ...docTemplates.map((d) => ({ path: `document/${d.id}`, name: d.name })),
                  ...(showSummary ? [{ path: "summary", name: summaryTitle }] : []),
                  ...(activeRx.length ? [{ path: "prescription", name: t("clinic.rx.paperTitle") }] : []),
                  ...(referral?.items.length || referral?.note ? [{ path: "lab-referral", name: tl("title") }] : []),
                ]
              : []
          }
          help={{ autofill: thp("sheet.autofill"), phrases: thp("sheet.phrases"), save: thp("sheet.save"), finish: thp("sheet.finish") }}
        />
      ) : (
        <>
          {!open ? <Alert tone="success">{tv(canPrintHere ? "finishedPrintHere" : "finishedNote")}</Alert> : canWrite ? null : <Alert tone="neutral">{tv("readOnly")}</Alert>}
          {signed.length || e.diagnoses.length ? (
            <Card>
              <CardBody className="space-y-4">
                {signed.map((n) => (
                  <dl key={n.id} className="space-y-3 text-[0.9375rem]">
                    {(["complaints", "history", "examination"] as const).map((k) =>
                      n[k].trim() ? (
                        <div key={k}>
                          <dt className="font-semibold">{tv(k)}</dt>
                          <dd className="whitespace-pre-wrap text-text-2">{n[k]}</dd>
                        </div>
                      ) : null,
                    )}
                    {(["PRIMARY", "SECONDARY", "COMPLICATION"] as const).map((k) =>
                      dx(k) ? (
                        <div key={k}>
                          <dt className="font-semibold">{tv(k === "PRIMARY" ? "dxPrimary" : k === "SECONDARY" ? "dxSecondary" : "dxComplication")}</dt>
                          <dd className="whitespace-pre-wrap font-medium">{dx(k)}</dd>
                        </div>
                      ) : null,
                    )}
                    {n.plan.trim() ? (
                      <div>
                        <dt className="font-semibold">{tv("plan")}</dt>
                        <dd className="whitespace-pre-wrap text-text-2">{n.plan}</dd>
                      </div>
                    ) : null}
                    {n.amendments.length ? <p className="text-[0.8125rem] text-text-3">{tv("hasAmendments", { count: n.amendments.length })}</p> : null}
                  </dl>
                ))}
              </CardBody>
            </Card>
          ) : null}
        </>
      )}

      {/* ⑤ Medicines: written here, printed on the prescription and the clinic's visit paper */}
      {canPrescribe || activeRx.length ? (
        <SheetBlock owner={ctx.principal.user.id} block={["rxQuick", "rxAssist", "rxManual"]} always={activeRx.length > 0}>
        <section aria-labelledby="sheet-rx" className="overflow-hidden rounded-[18px] border border-border-strong bg-surface shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-5 sm:px-7">
            <h2 id="sheet-rx" data-help={thp("sheet.rx")} className="flex items-center gap-2.5 text-[1.0625rem] font-semibold tracking-[-0.01em]">
              <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold ${activeRx.length ? "bg-success-soft text-success" : "bg-accent-soft text-accent"}`}>
                {activeRx.length ? <Check className="size-4" /> : 5}
              </span>
              {t("clinic.rx.sheetTitle")}
            </h2>
            {activeRx.length && canPrintHere ? (
              <ButtonLink href={`/c/${s}/encounters/${e.id}/prescription`} variant="secondary" size="sm">
                <Printer aria-hidden className="size-4" /> {t("clinic.rx.print")}
              </ButtonLink>
            ) : null}
          </div>
          {activeRx.length ? (
            <ol className="mx-4 mt-4 divide-y divide-border rounded-[12px] border border-border sm:mx-7">
              {activeRx.map((p, i) => (
                <li key={p.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3">
                  <div className="min-w-0 grow basis-56">
                    <p className="text-[0.96875rem] font-semibold">
                      <span className="mr-1.5 tabular-nums text-text-2">{i + 1}.</span>
                      {rxDrugLabel(p)}
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[0.875rem] text-text-2">
                      <TabletFractionPicture dose={p.dose} wholeToo />
                      {rxHowText(p, words)}
                    </p>
                  </div>
                  {p.prescribedById === ctx.principal.user.id && canPrescribe ? (
                    <Form action={cancelPrescriptionAction} className="space-y-0">
                      <input type="hidden" name="$slug" value={s} />
                      <input type="hidden" name="encounterId" value={e.id} />
                      <input type="hidden" name="prescriptionId" value={p.id} />
                      <button className="min-h-9 rounded-[8px] px-2 text-[0.8125rem] font-medium text-text-2 hover:bg-danger-soft hover:text-danger">{t("clinic.rx.cancel")}</button>
                    </Form>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
          {canPrescribe ? (
            <SheetBlock owner={ctx.principal.user.id} block="rxQuick">
            <div className="px-4 pt-4 sm:px-7">
              <RxQuickWrite action={quickRxAction} slug={s} encounterId={e.id} allergies={allergies.map((a) => a.substance)} tabletWord={t("clinic.rx.tabletWord")} />
            </div>
            </SheetBlock>
          ) : null}
          {canPrescribe && hasQuick ? (
            <SheetBlock owner={ctx.principal.user.id} block="rxAssist">
            <div className="px-4 pt-4 sm:px-7">
              <TreatmentAssist
                action={quickRxAction}
                slug={s}
                encounterId={e.id}
                kb={knowledge.kb}
                favorites={knowledge.favorites}
                previous={prevRx && prevRx.lines.length ? { when: format.dateTime(prevRx.at, { dateStyle: "medium", timeZone: tz }), lines: prevRx.lines } : null}
                schemes={schemes}
                active={activeRx.map((p) => ({ drug: p.drug }))}
                initialDx={[initial.dxPrimary, initial.dxSecondary].join("\n")}
                allergies={allergies.map((a) => a.substance)}
                tabletWord={t("clinic.rx.tabletWord")}
              />
            </div>
            </SheetBlock>
          ) : null}
          {canPrescribe ? (
            <SheetBlock owner={ctx.principal.user.id} block="rxManual">
            <details className="group mx-4 mb-6 mt-4 rounded-[14px] border border-border-strong sm:mx-7">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-4 text-[0.90625rem] font-semibold [&::-webkit-details-marker]:hidden">
              <Plus aria-hidden className="size-4 text-accent transition-transform group-open:rotate-45" /> {t("clinic.rx.manualTitle")}
            </summary>
            <Form action={prescriptionAction} className="space-y-4 border-t border-border px-4 pb-5 pt-4">
              <p className="text-[0.8125rem] text-text-2">{t("clinic.rx.sheetHint")}</p>
              <input type="hidden" name="$slug" value={s} />
              <input type="hidden" name="encounterId" value={e.id} />
              <MedicinePicker slug={s} canManage={ctx.permissions.has("medicines.manage")} doseSuggestions={[...DOSE_SUGGESTIONS]} tabletWord={t("clinic.rx.tabletWord")} />
              {allergies.length > 0 ? (
                <div className="space-y-2 rounded-[var(--radius-control)] border border-danger/40 bg-danger-soft p-3 text-[0.875rem]">
                  <p className="font-medium text-danger">{t("clinic.rx.allergyCheck", { list: allergies.map((a) => a.substance).join(", ") })}</p>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" name="allergyOverride" className="mt-0.5 size-4 accent-[var(--accent)]" />
                    <span>{t("clinic.rx.allergyConfirm")}</span>
                  </label>
                </div>
              ) : null}
              <SubmitButton>
                <Plus aria-hidden className="size-4" /> {t("clinic.rx.addToSheet")}
              </SubmitButton>
            </Form>
            </details>
            </SheetBlock>
          ) : null}
          <div className="h-5" />
        </section>
        </SheetBlock>
      ) : null}

      {/* ⑥ Tests: the clinic's lab blank (DIATEST form), ticked here and printed as a referral */}
      {canWrite || referral?.items.length ? (
        <SheetBlock owner={ctx.principal.user.id} block="lab">
        <section aria-labelledby="sheet-lab" className="overflow-hidden rounded-[18px] border border-border-strong bg-surface shadow-card">
          <details className="group">
            <summary data-help={thp("sheet.lab")} className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 px-4 py-5 sm:px-7 [&::-webkit-details-marker]:hidden">
              <h2 id="sheet-lab" className="flex items-center gap-2.5 text-[1.0625rem] font-semibold tracking-[-0.01em]">
                <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold ${referral?.items.length ? "bg-success-soft text-success" : "bg-accent-soft text-accent"}`}>
                  {referral?.items.length ? <Check className="size-4" /> : 6}
                </span>
                {tl("section")}
              </h2>
              <span className="flex items-center gap-2 text-[0.875rem] font-medium text-accent">
                {referral?.items.length ? tl("chosen", { count: referral.items.length }) : canWrite ? tl("open") : null}
                <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
              </span>
            </summary>
            <div className="space-y-4 border-t border-border px-4 pb-6 pt-4 sm:px-7">
              {canWrite ? (
                <>
                  <p className="text-[0.8125rem] text-text-2">{tl("hint")}</p>
                  <LabReferralPicker action={labReferralAction} slug={s} encounterId={e.id} groups={labGroups} initial={referral?.items ?? []} initialNote={referral?.note ?? ""} names={labNames} />
                </>
              ) : (
                <ul className="flex flex-wrap gap-1.5">
                  {referral!.items.map((k) => (
                    <li key={k} className="rounded-full border border-border-strong bg-surface-2 px-3 py-1 text-[0.8125rem]">
                      {labNames[k] ?? k}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </details>
        </section>
        </SheetBlock>
      ) : null}

      {/* Papers for the patient (when this clinic lets the doctor print) */}
      {canPrintHere && (docTemplates.length || signed.length) ? (
        <SheetBlock owner={ctx.principal.user.id} block="papers">
        <div data-help={thp("sheet.papers")} className="flex flex-wrap items-center gap-2 rounded-[18px] border border-border bg-surface px-4 py-3 sm:px-6">
          <span className="mr-1 text-[0.875rem] font-semibold text-text">{tv("papers")}</span>
          {referral?.items.length || referral?.note ? (
            <ButtonLink href={`/c/${s}/encounters/${e.id}/lab-referral`} variant="secondary" size="sm">
              <FlaskConical aria-hidden className="size-4" /> {tl("title")}
            </ButtonLink>
          ) : null}
          {[...docTemplates.map((d) => ({ key: d.id, path: `document/${d.id}`, name: d.name })), ...(showSummary ? [{ key: "summary", path: "summary", name: summaryTitle }] : [])].map((p) =>
            sheetOpen ? (
              // The sheet is saved first, so the paper prints what is on the screen now.
              <button key={p.key} form={SHEET_FORM_ID} name="op" value={`paper:${p.path}`} title={tv("paperSaves")} className={buttonClass("secondary", "sm")}>
                <Printer aria-hidden className="size-4" /> {p.name}
              </button>
            ) : (
              <ButtonLink key={p.key} href={`/c/${s}/encounters/${e.id}/${p.path}`} variant="secondary" size="sm">
                <FileText aria-hidden className="size-4" /> {p.name}
              </ButtonLink>
            ),
          )}
        </div>
        </SheetBlock>
      ) : deskOnly && !canPrintHere ? (
        <p className="text-[0.8125rem] text-text-3">{t("clinic.deskPrint.doctorHint")}</p>
      ) : null}
    </div>
    {hasPast ? (
      <HistoryDock label={th("title")} closeLabel={t("common.close")}>
        <PatientHistory data={past} slug={s} patientId={e.patient.id} timeZone={tz} canPrint={canPrintHere} />
      </HistoryDock>
    ) : null}
    </div>
  );
}
