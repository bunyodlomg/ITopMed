import "server-only";
import { cookies } from "next/headers";
import type { ClinicContext } from "../auth/clinic-auth";
import { DOCTOR_ROLE_KEYS } from "./doctors";

/**
 * Work modes: what one person sees, so nobody wades through screens that are
 * not their job. Purely a view choice — every page and service still checks
 * permissions on the server (CLAUDE.md rule 5); a mode never grants anything.
 *
 *  - doctor:  the doctor's own work only (today's patients, the visit, patients);
 *  - admin:   running the clinic (staff, prices, money, reports, settings, desk oversight);
 *  - desk:    the front desk (register / find a patient, services, queue, print);
 *  - cashier: taking payments and the cash shift.
 *
 * Someone who is both a doctor and an administrator (the owner-doctor) switches
 * between "doctor" and "admin"; everyone else has exactly one workplace.
 */
export type WorkMode = "doctor" | "admin" | "desk" | "cashier" | "general";

const MODE_COOKIE = "itm_mode";

export function isDoctorCtx(ctx: ClinicContext): boolean {
  return ctx.roleKeys.some((r) => (DOCTOR_ROLE_KEYS as readonly string[]).includes(r)) && ctx.permissions.has("emr.write");
}

/**
 * Runs the clinic: settings, staff or the money overview. A doctor who only sees the staff list (the head
 * doctor) is a doctor: once the admin works under a login of their own, the doctor's program has no admin side.
 */
export function isAdminCtx(ctx: ClinicContext): boolean {
  return ctx.permissions.has("clinic.settings.read") || ctx.permissions.has("finance.reports") || (ctx.permissions.has("staff.read") && !isDoctorCtx(ctx));
}

/** The modes this person may switch between (two only for the owner-doctor). */
export function switchableModes(ctx: ClinicContext): ("doctor" | "admin")[] {
  return isDoctorCtx(ctx) && isAdminCtx(ctx) ? ["doctor", "admin"] : [];
}

/** The mode a person works in now (the cookie decides only between the modes they have). */
export async function currentWorkMode(ctx: ClinicContext): Promise<WorkMode> {
  const doctor = isDoctorCtx(ctx);
  const admin = isAdminCtx(ctx);
  if (doctor && admin) {
    const v = (await cookies()).get(MODE_COOKIE)?.value;
    return v === "admin" ? "admin" : "doctor";
  }
  if (doctor) return "doctor";
  if (admin) return "admin";
  if (ctx.permissions.has("queue.manage")) return "desk";
  if (ctx.permissions.has("billing.payment") && ctx.permissions.has("billing.read")) return "cashier";
  return "general";
}

/** Stores the chosen mode for this clinic's pages (a view preference, not a credential). */
export async function storeWorkMode(slug: string, mode: "doctor" | "admin") {
  (await cookies()).set(MODE_COOKIE, mode, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: `/c/${slug}`, maxAge: 60 * 60 * 24 * 365 });
}

/** Where a mode starts: its main working screen. */
export function modeHome(slug: string, mode: WorkMode): string {
  const base = `/c/${slug}`;
  switch (mode) {
    case "doctor":
      return `${base}/my-queue`;
    case "desk":
      return `${base}/desk`;
    case "cashier":
      return `${base}/checkout`;
    default:
      return base;
  }
}
