import type { WorkMode } from "@/server/clinic/work-mode";

/** Screens of each work mode, by the path under /c/<slug> ("" is the dashboard). */
const MODE_PAGES: Record<Exclude<WorkMode, "general" | "admin">, readonly string[]> = {
  doctor: ["my-queue", "patients", "medicines", "templates", "analysis", "inpatient", "my-schedule"],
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

/**
 * The administrator's menu: nine named sections in the order of a clinic's day, each with its main page
 * first. A page missing here would fall out of the menu, so tests/admin-menu.test.ts compares it with the layout.
 */
export const ADMIN_SECTIONS = [
  { id: "home", label: "nav.dashboard", icon: "dashboard", pages: [""] },
  { id: "desk", label: "nav.desk", icon: "desk", pages: ["desk", "queue", "appointments", "recall", "feedback"] },
  { id: "patients", label: "nav.patients", icon: "patients", pages: ["patients", "inpatient", "lab", "analysis"] },
  { id: "till", label: "nav.cash", icon: "cash", pages: ["checkout", "cash", "billing", "payment-plans"] },
  { id: "money", label: "nav.groupFinance", icon: "reports", pages: ["reports", "day-report", "expenses", "payouts"] },
  { id: "team", label: "nav.team", icon: "staff", pages: ["staff", "doctors", "hr", "roles"] },
  { id: "services", label: "nav.services", icon: "services", pages: ["services", "templates", "inventory"] },
  { id: "clinic", label: "nav.groupClinic", icon: "clinics", pages: ["structure", "facilities", "branches", "settings", "integrations"] },
  { id: "control", label: "nav.control", icon: "shield", pages: ["control", "audit", "support-access"] },
] as const;

/** Section and place of a page in the administrator's menu. */
export function adminPlace(page: string): { section: string; order: number } | null {
  let order = 0;
  for (const s of ADMIN_SECTIONS) {
    for (const p of s.pages as readonly string[]) {
      if (p === page) return { section: s.id, order };
      order++;
    }
  }
  return null;
}
