import type { WorkMode } from "@/server/clinic/work-mode";

/** Screens of each work mode, by the path under /c/<slug> ("" is the dashboard). */
const MODE_PAGES: Record<Exclude<WorkMode, "general" | "admin">, readonly string[]> = {
  doctor: ["my-queue", "patients", "medicines", "analysis", "inpatient", "my-schedule"],
  desk: ["desk", "queue", "patients", "appointments", "checkout", "day-report", "recall", "feedback"],
  cashier: ["checkout", "cash", "billing", "payment-plans", "day-report", "reports"],
};
/** Admin: running the clinic — everything except the doctor's own work screens (the medicine catalog is one of them). */
const NOT_ADMIN = new Set(["my-queue", "my-schedule", "my-earnings", "nurse", "studies", "dispensary", "medicines"]);

/** Whether a work mode's menu shows a screen (a view choice only; every page checks permissions itself). */
export function inMode(mode: WorkMode, page: string): boolean {
  if (mode === "general") return true;
  if (mode === "admin") return !NOT_ADMIN.has(page);
  return MODE_PAGES[mode].includes(page);
}
