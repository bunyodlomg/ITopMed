import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { DomainError } from "../errors";
import { auditClinic, inClinic } from "./context";

/**
 * The doctor's own choices for their papers, switched on the paper itself and kept for next time:
 * - labs: the visit's verified lab results printed on the visit paper (no separate sheet needed);
 * - oneSheet: a long paper is squeezed onto one A4 sheet with smaller letters;
 * - autoConclusion: a study's conclusion is drafted from the blank as it is filled (the doctor edits it);
 * - fullBlank: a study paper prints the whole blank, lines and table rows left empty included, as the
 *   clinic's printed form looks (off: only what was filled).
 * - short: the short visit paper - patient, blood pressure / pulse / saturation, diagnosis,
 *   recommendations, a line to sign before the name; complaints, history, examination and lab results
 *   stay in the record only.
 * A paper is printed with its own doctor's choices, whoever prints it (the desk too).
 */
export interface PaperOptions {
  labs: boolean;
  oneSheet: boolean;
  autoConclusion: boolean;
  fullBlank: boolean;
  short: boolean;
}

export const DEFAULT_PAPER_OPTIONS: PaperOptions = { labs: true, oneSheet: true, autoConclusion: true, fullBlank: true, short: false };
export const PAPER_OPTION_KEYS = ["labs", "oneSheet", "autoConclusion", "fullBlank", "short"] as const;
export type PaperOptionKey = (typeof PAPER_OPTION_KEYS)[number];

const COLUMN = { labs: "paperLabResults", oneSheet: "paperOneSheet", autoConclusion: "autoConclusion", fullBlank: "paperFullBlank", short: "paperShort" } as const;
const select = { paperLabResults: true, paperOneSheet: true, autoConclusion: true, paperFullBlank: true, paperShort: true } as const;
const toOptions = (p: { paperLabResults: boolean; paperOneSheet: boolean; autoConclusion: boolean; paperFullBlank: boolean; paperShort: boolean } | null): PaperOptions =>
  p ? { labs: p.paperLabResults, oneSheet: p.paperOneSheet, autoConclusion: p.autoConclusion, fullBlank: p.paperFullBlank, short: p.paperShort } : DEFAULT_PAPER_OPTIONS;

/** A doctor's choices by their profile (the visit's doctor); the defaults when there is none. */
export async function paperOptionsOf(ctx: ClinicContext, doctorProfileId: string | null | undefined): Promise<PaperOptions> {
  if (!doctorProfileId) return DEFAULT_PAPER_OPTIONS;
  return toOptions(await inClinic(ctx, (tx) => tx.doctorProfile.findUnique({ where: { id: doctorProfileId }, select })));
}

/** The signed-in person's own choices (study reports are written by whoever does the study). */
export async function myPaperOptions(ctx: ClinicContext): Promise<PaperOptions & { own: boolean }> {
  const p = await inClinic(ctx, (tx) => tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select }));
  return { ...toOptions(p), own: Boolean(p) };
}

/** The doctor switches one of their own choices; only their own profile, never a colleague's. */
export async function setMyPaperOption(ctx: ClinicContext, key: string, on: boolean, meta: RequestMeta): Promise<void> {
  if (!(PAPER_OPTION_KEYS as readonly string[]).includes(key)) throw new DomainError("errors.invalidInput");
  if (!ctx.permissions.has("emr.write") && !ctx.permissions.has("diagnostics.record")) throw new DomainError("errors.forbidden");
  await inClinic(ctx, async (tx) => {
    const p = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
    if (!p) throw new DomainError("errors.noDoctorProfile");
    await tx.doctorProfile.update({ where: { id: p.id }, data: { [COLUMN[key as PaperOptionKey]]: on }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "doctor.paper_option_set", entityType: "DoctorProfile", entityId: p.id, metadata: { key, on } });
  });
}

/** The choices of the doctor who wrote a paper, by their user (a study report's author). */
export async function paperOptionsOfUser(ctx: ClinicContext, userId: string): Promise<PaperOptions> {
  return toOptions(await inClinic(ctx, (tx) => tx.doctorProfile.findFirst({ where: { tenantId: ctx.tenant.id, membership: { userId } }, select })));
}
