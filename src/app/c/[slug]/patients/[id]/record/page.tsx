import { ArrowLeft, ChevronDown, ChevronRight, FileText, Printer, ShieldAlert } from "lucide-react";
import { summarizeDiagnoses } from "@/lib/dx-summary";
import { rxDrugLabel } from "@/lib/rx";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AllergyBanner, DiagnosisList, SignedNote, VitalsTable } from "@/components/clinical";
import { DeletePatientCard } from "../delete-card";
import { PatientNav, type PatientTab } from "@/components/patient-nav";
import { VitalCharts } from "@/components/vital-charts";
import { VitalTrends } from "@/components/vital-trends";
import { ageOn } from "@/server/patients/overview";
import { todayIn } from "@/server/scheduling/time";
import { formatBirthDate, patientName } from "@/components/patients";
import { Alert, Badge, Card, CardBody, CardHeader, PageHeader, STATUS_TONE, Table, Td, Th, buttonClass, moreItemClass } from "@/components/ui/primitives";
import { countImportedPapers } from "@/server/import/word";
import { MoreMenu } from "@/components/ui/more-menu";
import { requireClinic } from "@/server/auth/guards";
import { BREAK_GLASS_REASONS, type BreakGlassReason } from "@/server/emr/access";
import { getMedicalRecord } from "@/server/emr/record";
import { requestMeta } from "@/server/http";
import { DomainError } from "@/server/tenancy/provisioning";
import { PatientFiles } from "@/components/patient-files";
import { canAddPatientFile, listPatientFiles } from "@/server/patients/files";
import { amendAction, removePatientFileAction, breakGlassAction, clinicalStatusAction } from "../../../../../care-actions";
import { cookies } from "next/headers";
import { LabResultsList } from "@/components/lab";
import { DentalChart, DentalHistory } from "@/components/dental";
import { labReleaseAction } from "../../../../../portal-actions";
import { StudiesList } from "@/components/patient-history";
import { printOnlyAtDesk } from "@/server/clinic/policy";
import { patientTimeline } from "@/server/emr/timeline";
import { patientStory } from "@/server/emr/story";
import { PatientPath } from "@/components/patient-story";

/**
 * The patient's medical record. Access follows the care relationship; anyone
 * else may only "break the glass" with a reason category (audited). The choice is
 * made by a POST action and kept in a short-lived cookie scoped to this patient.
 */
export default async function RecordPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const { slug, id } = await params;
  const ctx = await requireClinic(slug);
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  if (!ctx.permissions.has("emr.read")) {
    return (
      <div className="mx-auto w-full max-w-2xl">
        <Alert tone="neutral">{t("clinic.record.noClinicalAccess")}</Alert>
      </div>
    );
  }
  // Set only by the POST break-glass action (origin-checked), scoped to this patient, 10 minutes.
  const bgRaw = (await cookies()).get(`itm_bg_${id}`)?.value;
  const breakGlass = (BREAK_GLASS_REASONS as readonly string[]).includes(bgRaw ?? "") ? (bgRaw as BreakGlassReason) : undefined;

  let record: Awaited<ReturnType<typeof getMedicalRecord>>;
  try {
    record = await getMedicalRecord(ctx, id, await requestMeta(), { breakGlass });
  } catch (e) {
    if (e instanceof DomainError && e.code === "errors.notFound") notFound();
    if (e instanceof DomainError && e.code === "errors.noCareRelationship") {
      return (
        <div className="mx-auto w-full max-w-2xl space-y-6">
          <PageHeader title={t("clinic.record.title")} />
          <Card>
            <CardBody className="space-y-4">
              <p className="flex items-center gap-2 text-[1rem] font-semibold">
                <ShieldAlert aria-hidden className="size-5 text-warning" />
                {t("clinic.record.breakGlassTitle")}
              </p>
              <p className="text-[0.875rem] text-text-2">{t("clinic.record.breakGlassBody")}</p>
              <form action={breakGlassAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                <input type="hidden" name="patientId" value={id} />
                <label className="flex-1">
                  <span className="mb-1.5 block text-[0.8125rem] font-medium">{t("clinic.record.breakGlassReason")}</span>
                  <select name="bg" className="h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[0.9375rem]">
                    {BREAK_GLASS_REASONS.map((r) => (
                      <option key={r} value={r}>{t(`breakGlass.${r}`)}</option>
                    ))}
                  </select>
                </label>
                <button className={buttonClass("danger", "lg")}>{t("clinic.record.breakGlassSubmit")}</button>
              </form>
            </CardBody>
          </Card>
        </div>
      );
    }
    throw e;
  }

  const { patient, allergies, diagnoses, vitals, encounters, access, labOrders, dental, prescriptions, studies } = record;
  const dxAll = summarizeDiagnoses(diagnoses);
  const tab: Exclude<PatientTab, "about" | "papers"> = (["visits", "results", "problems", "vitals"] as const).find((k) => k === sp.tab) ?? "summary";
  const tz = ctx.tenant.timezone;
  const s = ctx.tenant.slug;
  const activeAllergies = allergies.filter((a) => a.status === "ACTIVE");
  const activeMeds = prescriptions.filter((p) => p.status === "ACTIVE").slice(0, 30);
  const activeDx = dxAll.filter((d) => d.status === "ACTIVE");
  const canExtract = access.mode === "care" || access.mode === "oversight";
  // Earlier papers from the doctor's Word archive have their own tab (same record access as the visits).
  const imported = canExtract ? await countImportedPapers(ctx, patient.id) : 0;
  // The first screen: the whole path in one line of time (a break-the-glass view keeps to the program's own record).
  const story = tab === "summary" && canExtract ? await patientStory(ctx, patient.id, await requestMeta()) : null;
  const sheet = story?.sheet ?? null;
  const dxByVisit = new Map<string, string[]>();
  for (const d of diagnoses) if (d.encounterId && d.status !== "ENTERED_IN_ERROR") dxByVisit.set(d.encounterId, [...(dxByVisit.get(d.encounterId) ?? []), d.icd10Code ? `${d.icd10Code} ${d.description}` : d.description]);
  const rxByVisit = new Map<string, string[]>();
  for (const p of prescriptions) rxByVisit.set(p.encounterId, [...(rxByVisit.get(p.encounterId) ?? []), rxDrugLabel(p)]);
  const labCount = labOrders.length;
  const date = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeZone: tz });
  const age = ageOn(patient.birthDate, todayIn(tz));
  const recordHref = `/c/${s}/patients/${patient.id}/record`;
  // The doctor came here from the visit they are running: the way back is the first button.
  const openVisit = encounters.find((e) => e.status === "OPEN" && e.doctorProfileId === access.doctorProfileId);
  // Studies tab: each kind's latest with its numbers against the previous one, and a comparison
  // table (same record rules; a break-the-glass view keeps the plain list).
  const files = tab === "results" ? await listPatientFiles(ctx, patient.id) : [];
  const studyTimeline = tab === "results" && access.mode !== "break_glass" && studies.length ? (await patientTimeline(ctx, patient.id, await requestMeta())).studies : null;
  const canPrintStudies = studyTimeline ? !(await printOnlyAtDesk(ctx)) || ctx.permissions.has("documents.print") : false;

  const visitHead = (e: (typeof encounters)[number]) => (
    <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <p className="text-[0.9375rem] font-semibold">
          {format.dateTime(e.startedAt, { dateStyle: "medium", timeStyle: "short", timeZone: tz })}
        </p>
        <p className="text-[0.8125rem] text-text-2">
          {e.doctor.membership.user.fullName} · {t(`specialties.${e.doctor.specialty}` as never)}
        </p>
      </div>
      <Badge tone={STATUS_TONE[e.status]}>{t(`status.${e.status}`)}</Badge>
    </div>
  );
  const visitFacts = (e: (typeof encounters)[number]) => (
    <>
      {dxByVisit.get(e.id)?.length ? (
        <p className="text-[0.875rem]"><span className="text-text-3">{t("clinic.profile.visitDx")}: </span><span className="font-medium">{dxByVisit.get(e.id)!.join("; ")}</span></p>
      ) : null}
      {rxByVisit.get(e.id)?.length ? (
        <p className="text-[0.875rem]"><span className="text-text-3">{t("clinic.patientNav.medsGiven")}: </span>{[...new Set(rxByVisit.get(e.id))].join(", ")}</p>
      ) : null}
      {e.status === "OPEN" && e.doctorProfileId === access.doctorProfileId ? (
        <Link href={`/c/${s}/encounters/${e.id}`} className={buttonClass("secondary", "sm")}>{t("clinic.visit.continue")}</Link>
      ) : null}
    </>
  );
  // Summary: the visit in a few lines.
  const visitRow = (e: (typeof encounters)[number]) => (
    <li key={e.id} className="space-y-2 px-6 py-4">
      {visitHead(e)}
      {visitFacts(e)}
    </li>
  );
  // All visits: each folds away (the newest open), so a long history is a short list to scan.
  const visitFold = (e: (typeof encounters)[number], open: boolean) => (
    <li key={e.id}>
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none items-start gap-3 px-6 py-4 hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
          {visitHead(e)}
          <ChevronDown aria-hidden className="mt-1 size-4 shrink-0 text-text-3 transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-3 px-6 pb-5">
          {visitFacts(e)}
          {e.notes
            .filter((n) => n.status === "SIGNED")
            .map((n) => (
              <SignedNote key={n.id} note={n} timeZone={tz} amendAction={amendAction} slug={s} canAmend={ctx.permissions.has("emr.amend") && (n.authorId === ctx.principal.user.id || ctx.permissions.has("emr.read_all"))} />
            ))}
        </div>
      </details>
    </li>
  );

  const moreLink = (href: string, label: string) => (
    <Link href={href} className="inline-flex min-h-10 items-center gap-1 rounded-[8px] px-3 text-[0.8125rem] font-medium text-accent-hover hover:bg-accent-soft">
      {label} <ChevronRight aria-hidden className="size-4" />
    </Link>
  );

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader
        eyebrow={`${t("clinic.record.title")} · ${patient.mrn}`}
        title={patientName(patient)}
        description={`${t("clinic.desk.age", { age })} · ${await formatBirthDate(patient.birthDate, patient.birthYearOnly)} · ${t(`sex.${patient.sex}`)}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {openVisit ? (
              <Link href={`/c/${s}/encounters/${openVisit.id}`} className={buttonClass("primary", "sm")}>
                <ArrowLeft aria-hidden className="size-4" /> {t("clinic.record.backToVisit")}
              </Link>
            ) : null}
            {canExtract ? (
              <Link href={`/c/${s}/patients/${patient.id}/record/print`} className={buttonClass("secondary", "sm")}>
                <Printer aria-hidden className="size-4" /> {t("clinic.profile.print")}
              </Link>
            ) : null}
            {canExtract ? (
              // Files for other systems: rarely needed at the doctor's desk, so out of the way.
              <MoreMenu label={t("common.export")}>
                <form method="post" action={`/c/${s}/patients/${patient.id}/record/xlsx`}>
                  <button type="submit" className={moreItemClass} title={t("clinic.record.excelHint")}>
                    {t("clinic.record.excelExport")}
                  </button>
                </form>
                <form method="post" action={`/c/${s}/patients/${patient.id}/record/fhir`}>
                  <button type="submit" className={moreItemClass} title={t("clinic.record.fhirHint")}>
                    {t("clinic.record.fhirExport")}
                  </button>
                </form>
              </MoreMenu>
            ) : null}
          </div>
        }
      />
      <PatientNav slug={s} patientId={patient.id} active={tab} clinical counts={{ papers: imported + (canExtract ? encounters.filter((e) => e.status === "CLOSED").length + studies.length : 0), visits: encounters.length, results: labCount + studies.length, problems: activeDx.length }} />
      {access.mode === "break_glass" ? <Alert tone="danger">{t("clinic.record.accessAs", { mode: t(`accessMode.${access.mode}`) })}</Alert> : null}
      <AllergyBanner allergies={activeAllergies} />

      {imported && (tab === "visits" || (tab === "summary" && !story)) ? (
        <Link href={`/c/${s}/patients/${patient.id}/papers`} className="flex items-center justify-between gap-3 rounded-[12px] border border-accent bg-accent-soft/40 px-4 py-3 text-[0.9375rem] font-semibold hover:bg-accent-soft">
          <span className="flex min-w-0 items-center gap-2"><FileText aria-hidden className="size-5 shrink-0 text-accent" /> {t("clinic.earlierPapers.banner", { count: imported })}</span>
          <ChevronRight aria-hidden className="size-4 shrink-0 text-accent" />
        </Link>
      ) : null}
      {tab === "summary" ? (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t("clinic.patientNav.activeProblems")} action={moreLink(`${recordHref}?tab=problems`, t("clinic.patientNav.all"))} />
              {activeDx.length === 0 && sheet?.dx.length ? (
                <CardBody className="space-y-2 text-[0.875rem]">
                  {sheet.dx.slice(0, 8).map((d, i) => <p key={i} className={i === 0 ? "font-semibold" : undefined}>{d}</p>)}
                  <Link href={`/c/${s}/patients/${patient.id}/papers?p=${sheet.id}`} className="inline-flex min-h-9 items-center text-[0.8125rem] font-semibold text-accent hover:underline">{t("clinic.story.fromPaper", { date: date(sheet.at) })}</Link>
                </CardBody>
              ) : activeDx.length === 0 ? (
                <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.profile.noDx")}</p></CardBody>
              ) : (
                <ul className="divide-y divide-border">
                  {activeDx.slice(0, 8).map((d) => (
                    <li key={d.key} className="px-6 py-2.5 text-[0.875rem]">
                      <p className="font-medium">
                        {d.icd10Code ? <span className="mr-1.5 font-mono text-text-3">{d.icd10Code}</span> : null}
                        {d.description}
                        {d.stage ? <span className="text-text-2">, {d.stage}</span> : null}
                      </p>
                      <p className="text-[0.78125rem] text-text-3">{t("clinic.patientNav.dxSince", { first: date(d.first), count: d.count })}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card>
              <CardHeader title={t("clinic.profile.medsTitle")} />
              {activeMeds.length === 0 && sheet?.plan.length ? (
                <CardBody className="space-y-1.5 text-[0.875rem]">
                  {sheet.plan.slice(0, 12).map((l, i) => <p key={i} className="break-words">{l}</p>)}
                  <Link href={`/c/${s}/patients/${patient.id}/papers?p=${sheet.id}`} className="inline-flex min-h-9 items-center text-[0.8125rem] font-semibold text-accent hover:underline">{t("clinic.story.fromPaper", { date: date(sheet.at) })}</Link>
                </CardBody>
              ) : activeMeds.length === 0 ? (
                <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.rx.none")}</p></CardBody>
              ) : (
                <ul className="divide-y divide-border">
                  {activeMeds.slice(0, 8).map((p) => (
                    <li key={p.id} className="px-6 py-2.5 text-[0.875rem]">
                      <p className="font-medium">{rxDrugLabel(p)}</p>
                      <p className="text-text-2">{[p.dose, p.frequency, p.times, format.dateTime(p.createdAt, { dateStyle: "medium", timeZone: tz })].filter(Boolean).join(" · ")}</p>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
          {story ? <PatientPath story={story} slug={s} patientId={patient.id} timeZone={tz} /> : (
          <>
          <Card>
            <CardHeader title={t("clinic.patientNav.lastVisits")} action={encounters.length > 3 ? moreLink(`${recordHref}?tab=visits`, t("clinic.patientNav.allCount", { count: encounters.length })) : null} />
            {encounters.length === 0 ? (
              <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.record.noEncounters")}</p></CardBody>
            ) : (
              <ul className="divide-y divide-border">{encounters.slice(0, 3).map((e) => visitRow(e))}</ul>
            )}
          </Card>
          {studies.length > 0 || labCount > 0 ? (
            <Card>
              <CardHeader title={t("clinic.patientNav.lastResults")} action={moreLink(`${recordHref}?tab=results`, t("clinic.patientNav.all"))} />
              <ul className="divide-y divide-border">
                {studies.slice(0, 3).map((r) => (
                  <li key={r.id} className="px-6 py-2.5 text-[0.875rem]">
                    <p className="font-medium">{r.title} <span className="font-normal text-text-3">· {format.dateTime(r.performedAt, { dateStyle: "medium", timeZone: tz })}</span></p>
                    <p className="line-clamp-2 whitespace-pre-wrap text-text-2">{r.conclusion}</p>
                  </li>
                ))}
                {labCount > 0 ? <li className="px-6 py-2.5 text-[0.875rem] text-text-2">{t("clinic.patientNav.labOrders", { count: labCount })}</li> : null}
              </ul>
            </Card>
          ) : null}
          </>
          )}
          <Card>
            <CardHeader title={t("clinic.trend.title")} action={moreLink(`${recordHref}?tab=vitals`, t("clinic.patientNav.all"))} />
            <CardBody>
              <VitalTrends vitals={vitals} timeZone={tz} compact />
            </CardBody>
          </Card>
        </>
      ) : null}

      {tab === "visits" ? (
        <Card>
          <CardHeader title={t("clinic.record.encounters")} />
          {encounters.length === 0 ? (
            <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.record.noEncounters")}</p></CardBody>
          ) : (
            <ul className="divide-y divide-border">{encounters.map((e, i) => visitFold(e, i === 0))}</ul>
          )}
        </Card>
      ) : null}
      {tab === "results" ? (
        <>
          <Card>
            <CardBody>
              <PatientFiles slug={s} patientId={id} canAdd={canAddPatientFile(ctx) && canExtract} removeAction={removePatientFileAction} items={files.map((f) => ({ id: f.id, kind: f.kind, title: f.title, pdf: f.mimeType === "application/pdf", telegram: f.source === "TELEGRAM", when: format.dateTime(f.createdAt, { dateStyle: "medium", timeZone: tz }), canRemove: f.mine || (canExtract && ctx.permissions.has("emr.write")) }))} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("clinic.labOrder.results")} />
            <CardBody>
              <LabResultsList
                orders={labOrders}
                timeZone={tz}
                release={ctx.permissions.has("emr.write") && ctx.modules.has("patient_portal") && canExtract ? { slug: s, action: labReleaseAction } : undefined}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("clinic.profile.studiesTitle")} />
            {studies.length === 0 ? (
              <CardBody><p className="text-[0.875rem] text-text-2">{t("diagnostics.none")}</p></CardBody>
            ) : studyTimeline ? (
              <CardBody className="text-[0.875rem]">
                <StudiesList studies={studyTimeline} slug={s} canPrint={canPrintStudies} timeZone={tz} className="grid items-start gap-3 lg:grid-cols-2" />
              </CardBody>
            ) : (
              <ul className="divide-y divide-border">
                {studies.map((r) => (
                  <li key={r.id} className="px-6 py-3 text-[0.875rem]">
                    <p className="font-medium">{r.title} <span className="font-normal text-text-3">· {format.dateTime(r.performedAt, { dateStyle: "medium", timeZone: tz })}</span></p>
                    <p className="whitespace-pre-wrap text-text-2">{r.conclusion}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {dental ? (
            <Card>
              <CardHeader title={t("dental.title")} />
              <CardBody className="space-y-4">
                <DentalChart current={dental.current} dentition="permanent" />
                <DentalHistory history={dental.history} timeZone={tz} />
              </CardBody>
            </Card>
          ) : null}
        </>
      ) : null}

      {tab === "problems" ? (
        <>
          <Card>
            <CardHeader title={t("clinic.profile.dxTitle")} description={t("clinic.profile.dxHint")} />
            {dxAll.length === 0 ? (
              <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.profile.noDx")}</p></CardBody>
            ) : (
              <Table caption={t("clinic.profile.dxTitle")}>
                <thead>
                  <tr>
                    <Th>{t("clinic.profile.colDx")}</Th>
                    <Th>{t("clinic.profile.colCode")}</Th>
                    <Th>{t("clinic.profile.colFirst")}</Th>
                    <Th>{t("clinic.profile.colLast")}</Th>
                    <Th>{t("clinic.profile.colTimes")}</Th>
                    <Th>{t("clinic.profile.colStatus")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {dxAll.map((d) => (
                    <tr key={d.key}>
                      <Td>
                        <span className="font-semibold">{d.description}</span>
                        {d.stage ? <span className="text-text-2">, {d.stage}</span> : null}
                        <span className="block text-[0.78125rem] text-text-3">{t(`diagnosisKind.${d.kind}` as never)}</span>
                      </Td>
                      <Td label={t("clinic.profile.colCode")}><span className="font-mono">{d.icd10Code || "—"}</span></Td>
                      <Td label={t("clinic.profile.colFirst")}>{format.dateTime(d.first, { dateStyle: "medium", timeZone: tz })}</Td>
                      <Td label={t("clinic.profile.colLast")}>{format.dateTime(d.last, { dateStyle: "medium", timeZone: tz })}</Td>
                      <Td label={t("clinic.profile.colTimes")}>{d.count}</Td>
                      <Td label={t("clinic.profile.colStatus")}><Badge tone={d.status === "ACTIVE" ? "accent" : "neutral"}>{t(`status.${d.status}` as never)}</Badge></Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          <Card>
            <CardHeader title={t("clinic.patientNav.dxEntries")} />
            <CardBody>
              <DiagnosisList diagnoses={diagnoses} statusAction={clinicalStatusAction} slug={s} canEdit={ctx.permissions.has("emr.write") && access.mode === "care"} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("clinic.patientNav.medsHistory")} />
            {prescriptions.length === 0 ? (
              <CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.rx.none")}</p></CardBody>
            ) : (
              <ul className="divide-y divide-border">
                {prescriptions.slice(0, 60).map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-6 py-2.5 text-[0.875rem]">
                    <div className="min-w-0">
                      <p className="font-medium">{rxDrugLabel(p)}</p>
                      <p className="text-text-2">{[p.dose, p.frequency, p.times, format.dateTime(p.createdAt, { dateStyle: "medium", timeZone: tz })].filter(Boolean).join(" · ")}</p>
                    </div>
                    <Badge tone={STATUS_TONE[p.status] ?? "neutral"}>{t(`status.${p.status}` as never)}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      ) : null}

      {tab === "vitals" ? (
        <>
          <Card>
            <CardHeader title={t("clinic.charts.title")} description={t("clinic.charts.hint")} />
            <CardBody>
              <VitalCharts vitals={vitals} timeZone={tz} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("clinic.trend.title")} description={t("clinic.trend.hint")} />
            <CardBody>
              <VitalTrends vitals={vitals} timeZone={tz} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title={t("clinic.patientNav.allReadings")} />
            <CardBody>
              <VitalsTable vitals={vitals.slice(0, 60)} timeZone={tz} />
            </CardBody>
          </Card>
        </>
      ) : null}

      {tab === "summary" ? <DeletePatientCard ctx={ctx} patientId={patient.id} /> : null}
    </div>
  );
}
