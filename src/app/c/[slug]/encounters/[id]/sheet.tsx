import { ArrowLeft, Check, FileText, FolderHeart, HeartHandshake, LayoutGrid, ListChecks, Plus, Printer, Stethoscope, UserRoundPlus, X } from "lucide-react";
import { Letterhead } from "@/components/letterhead";
import { WorkRail, type RailTab } from "@/components/work-rail";
import { getLetterhead } from "@/server/clinic/branding";
import { inScript } from "@/lib/uz-script";
import { MoreMenu } from "@/components/ui/more-menu";
import { PatientFiles } from "@/components/patient-files";
import { PhysioPanel } from "@/components/physio-panel";
import { SheetVitals } from "@/components/sheet-vitals";
import { RxEdit } from "@/components/rx-edit";
import { CatalogName } from "@/components/catalog-name";
import { LabReferralPicker, type PickerGroup } from "@/components/lab-referral-picker";
import { LAB_CATALOG, labCatalogKeys, labItemName } from "@/lib/lab-catalog";
import { getLabReferral } from "@/server/emr/lab-referral";
import { paperLocale } from "@/lib/uz-script";
import { PatientHistory } from "@/components/patient-history";
import { patientTimeline } from "@/server/emr/timeline";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { AllergyBanner } from "@/components/clinical";
import { patientName } from "@/components/patients";
import { Form, SubmitButton } from "@/components/ui/form";
import { MedicinePicker } from "@/components/medicine-picker";
import { TabletFractionPicture } from "@/components/tablet-fraction";
import { DOSE_SUGGESTIONS } from "@/lib/tablet-fraction";
import { Alert, ButtonLink, Card, CardBody, buttonClass, cx, moreItemClass } from "@/components/ui/primitives";
import { VisitSheet, type PaperFrame, type SheetTemplate, type SheetValues } from "@/components/visit-sheet";
import { bmi as bmiCalc } from "@/lib/calculators";
import { rxDrugLabel, rxHowText, rxPaperLine } from "@/lib/rx";
import { dmy, hm, rxPaperWords, rxWords } from "@/server/papers/visit-values";
import { referralsOf } from "@/server/appointments/refer";
import { returnVisitOf } from "@/server/appointments/return-visit";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { printOnlyAtDesk } from "@/server/clinic/policy";
import { listTemplates, mayWriteTemplate, templatesForVisit, visitPapers } from "@/server/clinic/templates";
import { withAppContext } from "@/server/db";
import { frequentDiagnoses } from "@/server/emr/assist";
import { doctorLines } from "@/server/emr/doctor-lines";
import { planForVisit, planMadeIn } from "@/server/emr/next-visit-plan";
import { canAddPatientFile, listPatientFiles } from "@/server/patients/files";
import { todayStudies } from "@/server/emr/diagnostics";
import type { getEncounter } from "@/server/emr/record";
import { previousVisitSheet } from "@/server/emr/visit-sheet";
import { doctorQueueTasks } from "@/server/emr/visit-tasks";
import { CancelService } from "@/components/cancel-service";
import { mayCancelServices } from "@/server/billing/cancel-service";
import type { RequestMeta } from "@/server/auth/platform-auth";
import { historyBefore, patientVisitSummaries } from "@/server/patients/overview";
import { addDays, instantToLocalDate } from "@/server/scheduling/time";
import { cancelPrescriptionAction, changePrescriptionAction, hideSuggestionAction, nextPlanAction, openTaskAction, physioPhraseAction, prescriptionAction, removePatientFileAction, quickRxAction, undoRxAction, visitSheetAction, vitalsAction } from "../../../../care-actions";
import { labReferralAction } from "../../../../lab-actions";
import { cancelServiceAction, extraServicesAction } from "../../../../desk-actions";
import { mayGiveRelief } from "@/server/billing/relief";
import { priceRulesFor } from "@/server/billing/rules";
import { freeUntilByService } from "@/lib/free-until";
import { ServicePicker, type PickerService } from "@/components/service-picker";
import { listServices } from "@/server/clinic/resources";
import { servicesBilledToday } from "@/server/reception/desk";
import { TreatmentAssist } from "@/components/treatment-assist";
import { RxQuickWrite } from "@/components/rx-quick-write";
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
  // The doctor decides on more today (an ECG, an echo…): it goes on the patient's bill unpaid (the
  // cashier takes the money) and appears among today's work at once.
  const canAddService = open && isOwn && (ctx.permissions.has("billing.charge") || ctx.permissions.has("billing.invoice")) && (ctx.permissions.has("services.read") || ctx.permissions.has("services.manage"));
  const canTakeMoney = ctx.permissions.has("billing.invoice") && ctx.permissions.has("billing.payment");
  const addable: PickerService[] = canAddService
    ? await Promise.all([listServices(ctx), servicesBilledToday(ctx, e.patient.id), freeUntilByService(ctx, e.patient.id)]).then(([list, billed, free]) => list
        // Already on today's bill: not offered again (no double charge).
        .filter((x) => x.priceMinor > 0n && !billed.has(x.id))
        .sort((a, b) => Number(a.kind === "CONSULTATION") - Number(b.kind === "CONSULTATION"))
        .map((x) => ({ id: x.id, name: x.name, priceMinor: x.priceMinor.toString(), currency: x.currency, freeUntil: free.get(x.id) })))
    : [];
  const priceRules = addable.length ? await priceRulesFor(ctx, e.patient.id) : undefined;

  // What the patient came (and paid) for today, as the queue shows it.
  const appt = e.appointmentId ? await withAppContext(db, (tx) => tx.appointment.findUnique({ where: { id: e.appointmentId! }, select: { id: true, serviceId: true, status: true, startsAt: true } })) : null;
  const tasks = appt ? ((await doctorQueueTasks(ctx, [{ appointmentId: appt.id, patientId: e.patient.id, sex: e.patient.sex, serviceId: appt.serviceId, status: appt.status }])).get(appt.id) ?? []).filter((x) => x.target !== "visit") : [];
  const [studies, visits, previous, frequent, deskOnly, knowledge, prevRx, past, referral, learned, returnPlan, madePlan, files, clinicServices] = await Promise.all([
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
    canWrite ? doctorLines(ctx) : Promise.resolve(null),
    e.doctorProfileId ? planForVisit(ctx, { id: e.id, patientId: e.patient.id, appointmentId: e.appointmentId, doctorProfileId: e.doctorProfileId }) : Promise.resolve(null),
    withAppContext(db, (tx) => planMadeIn(tx, e.id)),
    listPatientFiles(ctx, e.patient.id),
    canWrite && (ctx.permissions.has("services.read") || ctx.permissions.has("services.manage")) ? listServices(ctx) : Promise.resolve([]),
  ]);
  const sentOn = await referralsOf(ctx, e.id);
  const serviceIds = appt?.serviceId ? [appt.serviceId] : [];
  const templates = e.doctorProfileId ? await templatesForVisit(ctx, { doctorProfileId: e.doctorProfileId, serviceIds }) : await listTemplates(ctx);
  // A clinic that brought its own blanks (its Word forms) works from those alone: the untouched
  // ready-made ones would only add look-alike buttons ("Kardiolog ko'ruvi" beside "Кардиолог кўруви").
  const summaryTitle = t("clinic.summary.title");
  const { ownFirst, docs: docTemplates, visitDoc, showSummary } = await visitPapers(templates, summaryTitle);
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
  const canPrintHere = !deskOnly || ctx.permissions.has("documents.print");

  const bmiNow = bmiCalc({ weightKg: latest.get("WEIGHT"), heightCm: latest.get("HEIGHT") });
  const year = Number(instantToLocalDate(new Date(), tz).slice(0, 4));
  const age = year - e.patient.birthDate.getUTCFullYear();
  const papersBefore = visits.get(e.patient.id)?.papers;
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
    nextServices: madePlan?.status === "OPEN" ? madePlan.serviceIds.join(",") : "",
    nextLabs: madePlan?.status === "OPEN" ? madePlan.labItems.join(",") : "",
    nextNote: madePlan?.status === "OPEN" ? madePlan.note : "",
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
    .map((x) => {
      const { items, dxPrimary = "", dxSecondary = "", dxComplication = "", plan = "" } = parseSchemeContent(x.content);
      return {
        id: x.id,
        name: x.name,
        values: { dxPrimary, dxSecondary, dxComplication, plan },
        lines: items.map((it) => ({ drug: it.drug, inn: it.inn ?? "", dose: it.dose, frequency: it.frequency, route: it.route ?? "", durationDays: it.durationDays ?? "", times: it.times ?? "", instructions: it.instructions ?? "", medicineId: "" })),
      };
    })
    .filter((x) => x.lines.length > 0 || x.values.dxPrimary);
  const tvAll = await getTranslations({ locale: pLocale, namespace: "clinic.visit" });
  const doneStudies = (studies?.results ?? []).filter((r) => !r.enteredInErrorAt);

  const th = await getTranslations("history");
  const thp = await getTranslations("help");
  // The main diagnosis of the latest earlier visit (the doctor's latest picture of this patient).
  const mainDx = past.activeDx.filter((d) => d.current && d.kind === "PRIMARY").slice(0, 2);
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

  // The doctor's paper around the writing, in the paper's language: what is seen is what prints.
  const [head, doctorProfile, returnVisit] = await Promise.all([
    getLetterhead(ctx),
    e.doctorProfileId ? withAppContext(db, (tx) => tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId! }, select: { contactPhone: true } })) : Promise.resolve(null),
    // The "come back on …" visit booked from this one (shown under the date: time and turn at the desk).
    withAppContext(db, (tx) => returnVisitOf(tx, e.id, tz)),
  ]);
  const tpAll = await getTranslations({ locale: pLocale });
  const tpS = (k: string) => tp(k as never).replace(/[:：]\s*$/, "");
  const paper: PaperFrame = {
    letterhead: <Letterhead data={head} locationLabel={tpAll("clinic.settings.locationQrLabel")} />,
    title: visitDoc?.name ?? summaryTitle,
    patient: `${inScript(pLocale, patientName(e.patient))}, ${tpAll("clinic.desk.age", { age })}`,
    date: dmy(e.startedAt ?? new Date(), tz),
    doctor: inScript(pLocale, ctx.principal.user.fullName),
    doctorPhone: doctorProfile?.contactPhone ?? undefined,
    locale: pLocale,
    labels: {
      patient: tpS("paper.patient"),
      date: tpS("paper.date"),
      doctor: tpS("paper.doctor"),
      complaints: tpS("complaints"),
      history: tpS("history"),
      examination: tpS("paper.examination"),
      dxPrimary: tpS("dxPrimary"),
      dxSecondary: tpS("dxSecondary"),
      dxComplication: tpS("dxComplication"),
      plan: tpS("plan"),
      next: tpS("nextVisit"),
    },
    rx: activeRx.map((p) => inScript(pLocale, rxPaperLine(p, rxPaperWords(tpAll as unknown as Parameters<typeof rxPaperWords>[0])))),
  };

  // The tool rail: everything the doctor reaches for while writing, one tab at a time.
  const rxPanel =
    canPrescribe || activeRx.length ? (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 data-help={thp("sheet.rx")} className="text-[1rem] font-semibold tracking-[-0.01em]">
            {t("clinic.rx.sheetTitle")}
          </h2>
          {activeRx.length && canPrintHere ? (
            <ButtonLink href={`/c/${s}/encounters/${e.id}/prescription`} variant="secondary" size="sm" aria-label={t("clinic.rx.print")} title={t("clinic.rx.print")} className="shrink-0">
              <Printer aria-hidden className="size-4" /> {t("clinic.rx.printNow")}
            </ButtonLink>
          ) : null}
        </div>
        {activeRx.length ? (
          <section aria-labelledby="rail-rx-on" className="space-y-1.5">
            <h3 id="rail-rx-on" className="flex items-baseline gap-2 text-[0.9375rem] font-semibold">
              {t("clinic.rx.onSheet")}
              <span className="text-[0.8125rem] font-normal tabular-nums text-text-3">{activeRx.length}</span>
            </h3>
            <ol className="divide-y divide-border overflow-hidden rounded-[10px] border border-border">
              {activeRx.map((p, i) => (
                <li key={p.id} className="group/rx relative flex flex-wrap items-start gap-x-2 px-3 py-2">
                  <TabletFractionPicture dose={p.dose} wholeToo />
                  <div className={`min-w-0 flex-1 ${p.prescribedById === ctx.principal.user.id && canPrescribe ? "pr-8" : ""}`}>
                    <p className="text-[0.875rem] font-semibold leading-snug">
                      <span className="mr-1 tabular-nums text-text-3">{i + 1}.</span>
                      {rxDrugLabel(p)}
                    </p>
                    <p className="text-[0.78125rem] leading-snug text-text-2">{rxHowText(p, words)}</p>
                  </div>
                  {p.prescribedById === ctx.principal.user.id && canPrescribe ? (
                    // One small cross, shown under the pointer (always on a touch screen and when reached with Tab).
                    <Form action={cancelPrescriptionAction} className="-mr-1 shrink-0 space-y-0">
                      <input type="hidden" name="$slug" value={s} />
                      <input type="hidden" name="encounterId" value={e.id} />
                      <input type="hidden" name="prescriptionId" value={p.id} />
                      <button aria-label={`${rxDrugLabel(p)}: ${t("clinic.rx.cancel")}`} title={t("clinic.rx.cancel")} className="grid size-8 place-items-center rounded-[8px] text-text-3 opacity-0 transition-[opacity,background-color,color] hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 group-hover/rx:opacity-100 [@media(hover:none)]:opacity-100">
                        <X aria-hidden className="size-4" />
                      </button>
                    </Form>
                  ) : null}
                  {p.prescribedById === ctx.principal.user.id && canPrescribe ? (
                    <RxEdit
                      action={changePrescriptionAction}
                      slug={s}
                      encounterId={e.id}
                      prescriptionId={p.id}
                      label={rxDrugLabel(p)}
                      allergic={allergies.length > 0}
                      line={{ drug: p.drug, inn: p.inn ?? "", dose: p.dose, frequency: p.frequency, route: p.route ?? "", durationDays: p.durationDays ? String(p.durationDays) : "", times: p.times ?? "", instructions: p.instructions ?? "", medicineId: p.medicineId ?? "" }}
                    />
                  ) : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {/* Writing first: the doctor's own earlier medicines come up there as they type. */}
        {canPrescribe ? (
          <RxQuickWrite
            action={quickRxAction}
            slug={s}
            encounterId={e.id}
            allergies={allergies.map((a) => a.substance)}
            tabletWord={t("clinic.rx.tabletWord")}
            mine={learned?.meds}
            favorites={knowledge.favorites}
            active={activeRx.map((p) => ({ drug: p.drug }))}
            canSave={ctx.permissions.has("medicines.manage")}
            hideAction={hideSuggestionAction}
          />
        ) : null}
        {/* One click: the previous treatment, the usual for the diagnosis; then the catalogue. */}
        {canPrescribe ? (
          <TreatmentAssist
            action={quickRxAction}
            slug={s}
            encounterId={e.id}
            kb={knowledge.kb}
            previous={prevRx && prevRx.lines.length ? { when: format.dateTime(prevRx.at, { dateStyle: "medium", timeZone: tz }), lines: prevRx.lines } : null}
            // Those with a diagnosis are one click in the templates tab (diagnosis and medicines together).
            schemes={schemes.filter((x) => !x.values.dxPrimary)}
            active={activeRx.map((p) => ({ drug: p.drug }))}
            initialDx={[initial.dxPrimary, initial.dxSecondary].join("\n")}
            allergies={allergies.map((a) => a.substance)}
            tabletWord={t("clinic.rx.tabletWord")}
            mine={learned?.meds ?? []}
          />
        ) : null}
        {sheetOpen ? <PhysioPanel action={physioPhraseAction} slug={s} initial={learned?.physio ?? []} /> : null}
        {canPrescribe ? (
          <details className="group rounded-[10px] border border-border-strong">
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 text-[0.875rem] font-semibold [&::-webkit-details-marker]:hidden">
              <Plus aria-hidden className="size-4 text-accent transition-transform group-open:rotate-45" /> {t("clinic.rx.manualTitle")}
            </summary>
            <Form action={prescriptionAction} className="space-y-4 border-t border-border px-3 pb-4 pt-3">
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
        ) : null}
      </div>
    ) : null;

  const labPanel =
    canWrite || referral?.items.length || files.length ? (
      <div className="space-y-3">
        <PatientFiles
          slug={s}
          patientId={e.patient.id}
          canAdd={canWrite && canAddPatientFile(ctx)}
          removeAction={removePatientFileAction}
          first={3}
          items={files.map((f) => ({ id: f.id, kind: f.kind, title: f.title, pdf: f.mimeType === "application/pdf", telegram: f.source === "TELEGRAM", when: format.dateTime(f.createdAt, { dateStyle: "medium", timeZone: tz }), canRemove: f.mine || canWrite }))}
        />
        <div className="flex items-center justify-between gap-2">
          <h2 data-help={thp("sheet.lab")} className="text-[1rem] font-semibold tracking-[-0.01em]">
            {tl("title")}
          </h2>
          {(referral?.items.length || referral?.note) && canPrintHere ? (
            <ButtonLink href={`/c/${s}/encounters/${e.id}/lab-referral`} variant="secondary" size="sm" aria-label={tl("print")} title={tl("print")} className="shrink-0">
              <Printer aria-hidden className="size-4" /> {t("clinic.rx.printNow")}
            </ButtonLink>
          ) : null}
        </div>
        {canWrite ? (
          <>
            <p className="text-[0.8125rem] text-text-2">{tl("hint")}</p>
            <LabReferralPicker action={labReferralAction} slug={s} encounterId={e.id} groups={labGroups} initial={referral?.items ?? []} initialNote={referral?.note ?? ""} />
          </>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {(referral?.items ?? []).map((k) => (
              <li key={k} className="rounded-[8px] border border-border-strong bg-surface-2 px-3 py-1 text-[0.8125rem]">
                {labNames[k] ?? k}
              </li>
            ))}
          </ul>
        )}
      </div>
    ) : null;

  const todayTasks = open && canWrite ? tasks : [];
  const canCancel = mayCancelServices(ctx);
  const addService = addable.length ? (
    <details id="add-service" className="group rounded-[10px] border border-border-strong">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-3 text-[0.875rem] font-semibold [&::-webkit-details-marker]:hidden">
        <Plus aria-hidden className="size-4 text-accent transition-transform group-open:rotate-45" /> {tv("addService.title")}
      </summary>
      <Form action={extraServicesAction} className="space-y-3 border-t border-border px-3 pb-4 pt-3">
        <p className="text-[0.8125rem] text-text-2">{canTakeMoney ? tv("addService.hintPay") : tv("addService.hint")}</p>
        <input type="hidden" name="$slug" value={s} />
        <input type="hidden" name="$back" value={`/c/${s}/encounters/${e.id}`} />
        <input type="hidden" name="$open" value="1" />
        <input type="hidden" name="patientId" value={e.patient.id} />
        <input type="hidden" name="branchId" value={e.branchId} />
        {e.appointmentId ? <input type="hidden" name="appointmentId" value={e.appointmentId} /> : null}
        <ServicePicker services={addable} rules={priceRules} withPayment={canTakeMoney} payDefault="debt" patientSex={e.patient.sex} dense />
        <SubmitButton>
          <Plus aria-hidden className="size-4" /> {canTakeMoney ? t("clinic.desk.addExtra") : t("clinic.checkout.addToBill")}
        </SubmitButton>
      </Form>
    </details>
  ) : !open && isOwn && ctx.permissions.has("emr.write") ? (
    // The visit is finished: one more study is a new visit of today, opened from here.
    <ButtonLink href={`/c/${s}/my-queue/new?patient=${e.patient.id}`} variant="secondary" className="w-full">
      <Plus aria-hidden className="size-4" /> {t("clinic.visit.intake.again")}
    </ButtonLink>
  ) : null;
  const todayPanel =
    todayTasks.length || doneStudies.length || addService ? (
      <div className="space-y-3">
        <h2 className="text-[1rem] font-semibold tracking-[-0.01em]">{tv("todayWork")}</h2>
        {todayTasks.length ? (
          <div data-help={thp("sheet.todayWork")} className="grid gap-2">
            {todayTasks.map((task) => (
              <div key={`${task.serviceId}-${task.target}`} className="flex items-center gap-1">
                <Form action={openTaskAction} className="min-w-0 flex-1 space-y-0">
                  <input type="hidden" name="$slug" value={s} />
                  <input type="hidden" name="appointmentId" value={appt!.id} />
                  <input type="hidden" name="target" value={task.target} />
                  <button className={buttonClass(task.done ? "secondary" : "primary", "md", cx("w-full justify-start", task.done && "text-success"))}>
                    {task.done ? <Check aria-hidden className="size-4" /> : <Stethoscope aria-hidden className="size-4" />}
                    {task.name}
                  </button>
                </Form>
                {canCancel && !task.done ? <CancelService action={cancelServiceAction} slug={s} name={task.name} fields={{ patientId: e.patient.id, serviceId: task.serviceId }} /> : null}
              </div>
            ))}
          </div>
        ) : null}
        {doneStudies.length ? (
          <ul className="divide-y divide-border overflow-hidden rounded-[10px] border border-border">
            {doneStudies.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[0.875rem]">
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
        {addService}
        {mayGiveRelief(ctx) ? (
          <ButtonLink href={`/c/${s}/patients/${e.patient.id}?relief=1#relief`} variant="ghost" className="w-full">
            <HeartHandshake aria-hidden className="size-4" /> {t("clinic.relief.title")}
          </ButtonLink>
        ) : null}
      </div>
    ) : null;

  const rail: RailTab[] = [
    ...(sheetOpen ? [{ key: "templates" as const, label: tv("rail.templates"), content: <div id="rail-templates-slot" /> }] : []),
    ...(rxPanel ? [{ key: "rx" as const, label: tv("rail.rx"), count: activeRx.length || undefined, content: rxPanel }] : []),
    ...(labPanel ? [{ key: "lab" as const, label: tv("rail.lab"), count: referral?.items.length || undefined, content: labPanel }] : []),
    ...(todayPanel ? [{ key: "today" as const, label: tv("rail.today"), count: todayTasks.filter((x) => !x.done).length || undefined, content: todayPanel }] : []),
    // Always there (a first visit says so), so the doctor never wonders where the history went.
    ...([{ key: "history" as const, label: tv("rail.history"), count: past.visitCount + past.paperCount || undefined, content: <PatientHistory data={past} slug={s} patientId={e.patient.id} timeZone={tz} canPrint={canPrintHere} /> }]),
  ];
  const firstTab: RailTab["key"] = sheetOpen && !initial.plan.trim() && !activeRx.length ? "templates" : sheetOpen ? "rx" : "history";

  return (
    // The desk: the doctor's paper in the middle of the work, the tool rail beside it (below it on a narrow screen).
    <div className={rail.length ? "mx-auto w-full max-w-[96rem] lg:grid lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start lg:gap-5 xl:grid-cols-[minmax(0,1fr)_21rem] 2xl:grid-cols-[minmax(0,1fr)_24rem]" : "mx-auto w-full max-w-5xl"}>
      <div className="min-w-0 space-y-3">
        {returnPlan && canWrite ? (
          <section aria-labelledby="return-plan" className="rounded-[12px] border border-accent/40 bg-accent-soft px-4 py-3">
            <h2 id="return-plan" className="text-[0.9375rem] font-semibold">
              {t("returnPlan.title", { date: format.dateTime(new Date(`${returnPlan.plannedOn}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" }) })}
            </h2>
            {returnPlan.services.length ? (
              <Form action={nextPlanAction} className="mt-2 space-y-2">
                <input type="hidden" name="$slug" value={s} />
                <input type="hidden" name="encounterId" value={e.id} />
                <ul className="flex flex-wrap gap-1.5">
                  {returnPlan.services.map((x) => (
                    <li key={x.id} className="inline-flex max-w-full items-center rounded-[6px] border border-border-strong bg-surface pl-3 text-[0.875rem] font-medium">
                      {x.billed ? <Check aria-hidden className="mr-1.5 size-4 shrink-0 text-success" /> : null}
                      <span className="min-w-0 break-words py-1">
                        <CatalogName name={x.name} />
                        {x.billed ? <span className="ml-1.5 text-[0.78125rem] font-normal text-text-2">{t("returnPlan.billed")}</span> : null}
                      </span>
                      <button name="op" value={`decline:${x.id}`} title={t("returnPlan.notNeeded")} aria-label={`${x.name}: ${t("returnPlan.notNeeded")}`} className="grid size-9 shrink-0 place-items-center rounded-[8px] text-text-3 hover:bg-danger-soft hover:text-danger">
                        <X aria-hidden className="size-4" />
                      </button>
                    </li>
                  ))}
                </ul>
                {canAddService && returnPlan.services.some((x) => !x.billed) ? (
                  <button name="op" value="accept" className={buttonClass("primary", "sm")}>
                    <Plus aria-hidden className="size-4" /> {t("returnPlan.accept")}
                  </button>
                ) : null}
              </Form>
            ) : null}
            {returnPlan.labItems.length || returnPlan.note ? (
              <p className="mt-2 text-[0.875rem]">
                <span className="font-semibold">{t("returnPlan.bring")}</span> {[...returnPlan.labItems.map((k) => labNames[k] ?? k), returnPlan.note].filter(Boolean).join(", ")}
              </p>
            ) : null}
          </section>
        ) : null}

        {/* The patient in one bar, the sheet's toolbar right under it: one card */}
        <div>
        <header className={cx("flex flex-wrap items-start justify-between gap-x-4 gap-y-2 bg-surface px-4 py-3 shadow-card", sheetOpen ? "rounded-t-[12px]" : "rounded-[12px]")}>
          <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
              <h1 className="text-[1.1875rem] font-semibold leading-tight tracking-[-0.01em]">{patientName(e.patient)}</h1>
              <p className="text-[0.8125rem] text-text-2">
                {t("clinic.desk.age", { age })} · {t(`sex.${e.patient.sex}`)}
                {e.patient.address ? ` · ${e.patient.address}` : ""}
              </p>
              {visit.lastEarlier ? (
                <span className="text-[0.8125rem] text-text-3">{t("clinic.patients.returning", { count: visit.earlier, date: format.dateTime(visit.lastEarlier.at, { dateStyle: "medium", timeZone: tz }), doctor: visit.lastEarlier.doctor })}</span>
              ) : papersBefore ? (
                <span className="text-[0.8125rem] text-text-3">{t("clinic.patients.seenOnPaper", { count: papersBefore.count, date: format.dateTime(papersBefore.last, { dateStyle: "medium", timeZone: tz }) })}</span>
              ) : (
                <span className="inline-flex rounded-[6px] bg-accent-soft px-2.5 py-0.5 text-[0.78125rem] font-semibold text-accent">{t("clinic.patients.firstVisit")}</span>
              )}
            </div>
            {mainDx.length ? (
              <p className="mt-1 text-[0.8125rem]">
                <span className="text-text-3">{th("mainDx")}: </span>
                <span className="font-semibold">{mainDx.map((d) => d.text).join("; ")}</span>
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <AllergyBanner chip allergies={allergies} />
            {sentOn.map((r) => <span key={r.id} className="inline-flex rounded-[6px] bg-accent-soft px-2.5 py-0.5 text-[0.78125rem] font-semibold text-accent">{t("refer.sentTo", { doctor: r.doctor, number: r.queueNumber ?? "—" })}</span>)}
            <SheetVitals
              action={vitalsAction}
              slug={s}
              patientId={e.patient.id}
              encounterId={e.id}
              values={Object.fromEntries(latest)}
              sex={e.patient.sex}
              canEdit={isOwn && open && ctx.permissions.has("vitals.write")}
            />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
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
                {canWrite ? (
                  <Link href={`/c/${s}/encounters/${e.id}/refer`} className={moreItemClass}>
                    <UserRoundPlus aria-hidden className="size-4 text-text-2" /> {t("refer.menu")}
                  </Link>
                ) : null}
                <Link href={`/c/${s}/encounters/${e.id}?view=full`} className={moreItemClass}>
                  <LayoutGrid aria-hidden className="size-4 text-text-2" /> {tv("fullRecord")}
                </Link>
              </MoreMenu>
            </span>
          </div>
        </header>
        {sheetOpen ? (
          <VisitSheet
            formId={SHEET_FORM_ID}
            action={visitSheetAction}
            slug={s}
            encounterId={e.id}
            initial={initial}
            templates={noteTemplates}
            previous={previous ? { ...previous, nextVisitDate: "", nextServices: "", nextLabs: "", nextNote: "", when: format.dateTime(previous.signedAt ?? new Date(), { dateStyle: "medium", timeZone: tz }) } : null}
            frequent={frequent.map((f) => f.description)}
            phrases={{ complaints: tvAll.raw("complaints") as string[], examination: [...(tvAll.raw("heart") as string[]), ...(tvAll.raw("lungs") as string[]), ...(tvAll.raw("edema") as string[])] }}
            canFinish={ctx.permissions.has("emr.sign")}
            minNextVisit={addDays(today, 1)}
            assist={assist}
            owner={ctx.principal.user.id}
            canSaveTemplate={mayWriteTemplate(ctx, "PRESCRIPTION")}
            treatments={canPrescribe ? { list: schemes, action: quickRxAction, undoAction: undoRxAction, allergies: allergies.map((a) => a.substance) } : null}
            paper={paper}
            canAddService={addable.length > 0}
            booked={returnVisit ? { date: returnVisit.date, time: hm(returnVisit.startsAt, tz), turn: returnVisit.turn } : null}
            railSlot="rail-templates-slot"
            hideAction={hideSuggestionAction}
            learned={learned ?? undefined}
            planOptions={{ services: clinicServices.filter((x) => x.kind !== "CONSULTATION").map((x) => ({ id: x.id, name: x.name })), labs: Object.entries(labNames).map(([id, name]) => ({ id, name })) }}
            // Only when last time's medicines belong to the same visit, and none is written yet today.
            previousMeds={prevRx && previous && prevRx.encounterId === previous.encounterId && !activeRx.length ? { lines: prevRx.lines, action: quickRxAction } : null}
            pendingToday={todayTasks.filter((x) => !x.done).map((x) => x.name)}
            papers={
              canPrintHere
                ? [
                    // The paper the sheet shows comes first.
                    ...(showSummary && !visitDoc ? [{ path: "summary", name: summaryTitle }] : []),
                    ...docTemplates.map((d) => ({ path: `document/${d.id}`, name: d.name })),
                    ...(showSummary && visitDoc ? [{ path: "summary", name: summaryTitle }] : []),
                    ...(activeRx.length ? [{ path: "prescription", name: t("clinic.rx.paperTitle") }] : []),
                    ...(referral?.items.length || referral?.note ? [{ path: "lab-referral", name: tl("title") }] : []),
                  ]
                : []
            }
            help={{ autofill: thp("sheet.autofill"), phrases: thp("sheet.phrases"), save: thp("sheet.save"), finish: thp("sheet.finish") }}
          />
        ) : (
          <div className="mt-3 space-y-3">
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
            {canPrintHere && (docTemplates.length || signed.length) ? (
              <div data-help={thp("sheet.papers")} className="flex flex-wrap items-center gap-2 rounded-[12px] border border-border bg-surface px-4 py-3 sm:px-6">
                <span className="mr-1 text-[0.875rem] font-semibold text-text">{tv("papers")}</span>
                {[...docTemplates.map((d) => ({ key: d.id, path: `document/${d.id}`, name: d.name })), ...(showSummary ? [{ key: "summary", path: "summary", name: summaryTitle }] : [])].map((p) => (
                  <ButtonLink key={p.key} href={`/c/${s}/encounters/${e.id}/${p.path}`} variant="secondary" size="sm">
                    <FileText aria-hidden className="size-4" /> {p.name}
                  </ButtonLink>
                ))}
              </div>
            ) : null}
          </div>
        )}
        </div>
        {deskOnly && !canPrintHere ? <p className="text-[0.8125rem] text-text-3">{t("clinic.deskPrint.doctorHint")}</p> : null}
      </div>
      {rail.length ? (
        <WorkRail tabs={rail} initial={firstTab} label={tv("rail.label")} className="mt-4 lg:mt-0" />
      ) : null}
    </div>
  );
}
