import { Banknote, BarChart3, CalendarCheck, CalendarClock, FileText, HandCoins, Users, Wallet } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { currentWorkMode } from "@/server/clinic/work-mode";

export type FinanceTab = "checkout" | "cash" | "billing" | "payment-plans" | "expenses" | "payouts" | "day-report" | "reports";

/**
 * One row of tabs over every money screen, so the cash desk reads as one
 * workplace: take a payment → the shift (drawer, takings) → bills → expenses →
 * reports. Only the screens the user may open are listed; each page still
 * checks its own permission on the server.
 */
export async function FinanceNav({ ctx, active }: { ctx: ClinicContext; active: FinanceTab }) {
  if ((await currentWorkMode(ctx)) === "admin") return null; // the administrator's menu has these pages as tabs already
  const t = await getTranslations("clinic.financeNav");
  const can = (p: string) => ctx.permissions.has(p as never);
  const base = `/c/${ctx.tenant.slug}`;
  const tabs: { key: FinanceTab; show: boolean; icon: React.ReactNode }[] = [
    { key: "checkout", show: can("billing.payment") && can("billing.read"), icon: <Wallet aria-hidden className="size-4" /> },
    { key: "cash", show: can("cash.shift"), icon: <Banknote aria-hidden className="size-4" /> },
    { key: "billing", show: can("billing.read"), icon: <FileText aria-hidden className="size-4" /> },
    { key: "payment-plans", show: can("billing.read"), icon: <CalendarClock aria-hidden className="size-4" /> },
    { key: "expenses", show: can("finance.manage"), icon: <HandCoins aria-hidden className="size-4" /> },
    { key: "payouts", show: can("finance.manage"), icon: <Users aria-hidden className="size-4" /> },
    { key: "day-report", show: can("finance.reports") || can("queue.manage") || can("reports.operational") || (can("cash.shift") && can("billing.read")), icon: <CalendarCheck aria-hidden className="size-4" /> },
    { key: "reports", show: can("finance.reports") || can("reports.operational"), icon: <BarChart3 aria-hidden className="size-4" /> },
  ];
  const shown = tabs.filter((x) => x.show);
  if (shown.length < 2) return null;
  return (
    <nav aria-label={t("label")} className="mb-5 max-w-full overflow-x-auto pb-1">
      <ul className="flex w-max gap-1 rounded-[8px] bg-sunken p-0.5">
        {shown.map((x) => {
          const on = x.key === active;
          return (
            <li key={x.key}>
              <Link
                href={`${base}/${x.key}`}
                aria-current={on ? "page" : undefined}
                className={`inline-flex min-h-9 items-center gap-2 rounded-[6px] px-3.5 text-[0.84375rem] font-medium transition-colors ${on ? "bg-surface font-semibold text-brand-ink shadow-control" : "text-text-2 hover:bg-surface/60 hover:text-text"}`}
              >
                {x.icon}
                {t(x.key)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
