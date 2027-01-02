import "server-only";
import { stopIfAlreadyDone } from "./already-done";
import { explainCode } from "./explain";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { platformCan, type PlatformPermission } from "../authz/platform";
import type { Permission } from "../authz/permissions";
import { resolveClinic, validateClinicSession } from "./clinic-auth";
import { readAdminToken, readClinicToken } from "./cookies";
import { validatePlatformSession } from "./platform-auth";

/** Memoised per request. */
export const getPlatformPrincipal = cache(async () => validatePlatformSession(await readAdminToken()));
export const getClinicPrincipal = cache(async () => validateClinicSession(await readClinicToken()));

/** Every platform console page and action calls this first. */
export async function requirePlatform(permission?: PlatformPermission) {
  const p = await getPlatformPrincipal();
  if (!p) redirect("/admin/login");
  // The console (admin.itoppos.uz) is the SuperAdmin's alone.
  if (p.user.role !== "SUPER_ADMIN") redirect("/admin/login?only=1");
  // Resources the role may not use are reported as not found (no information leak).
  if (permission && !platformCan(p.user.role, permission)) notFound();
  return p;
}

export async function requireClinicUser() {
  const p = await getClinicPrincipal();
  if (!p) redirect("/login");
  return p;
}

const getClinicContext = cache(async (slug: string) => {
  const p = await requireClinicUser();
  return resolveClinic(p, slug);
});

/** Every clinic page and action calls this first: membership + tenant status + permission (any one of several). */
export async function requireClinic(slug: string, permission?: Permission, ...orAnyOf: Permission[]) {
  const ctx = await getClinicContext(slug);
  if (!ctx) {
    // A member of a stopped clinic is told so on the clinic list; anyone else learns nothing about it.
    const p = await getClinicPrincipal();
    if (p?.clinics.some((c) => c.slug === slug && (c.status === "SUSPENDED" || c.status === "ARCHIVED"))) redirect("/clinics");
    notFound();
  }
  await stopIfAlreadyDone(ctx); // a form sent again after its answer was lost
  // A member without the permission is told so (and which one) instead of a bare "not found";
  // someone who is not a member of the clinic still learns nothing about it.
  if (permission && ![permission, ...orAnyOf].some((p) => ctx.permissions.has(p))) explainCode(ctx.tenant.slug, "errors.noPermission", permission);
  return ctx;
}
