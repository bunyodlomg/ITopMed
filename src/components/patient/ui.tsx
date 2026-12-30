import { ChevronLeft, ChevronRight } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import type { ReactNode } from "react";
import { cx } from "../ui/primitives";

/**
 * The patient app's building blocks: large type (17 px body), big touch
 * targets (≥ 56 px), one idea per card, plain words. Colours come from the
 * patient palette (--pa-*) and the shared status tokens, in both themes.
 */

export type PTone = "brand" | "accent" | "success" | "warning" | "danger" | "neutral";

export const P_TONE: Record<PTone, string> = {
  brand: "bg-pa-brand-soft text-pa-brand",
  accent: "bg-accent-soft text-accent",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  neutral: "bg-pa-bg text-pa-ink-2",
};

/** Page title with an optional way back. */
export function PTitle({ title, subtitle, back }: { title: string; subtitle?: string; back?: { href: string; label: string } }) {
  return (
    <div className="space-y-1 pb-1 pt-2">
      {back ? (
        <Link href={back.href} className="-ml-2 inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-[1rem] font-semibold text-pa-brand">
          <ChevronLeft aria-hidden className="size-5" />
          {back.label}
        </Link>
      ) : null}
      <h1 className="text-balance text-[1.75rem] font-bold leading-tight tracking-[-0.02em]">{title}</h1>
      {subtitle ? <p className="text-pretty text-[1rem] leading-snug text-pa-ink-2">{subtitle}</p> : null}
    </div>
  );
}

export function PCard({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("rounded-[24px] bg-pa-card p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)]", className)}>{children}</div>;
}

/** A card that opens something: the whole card is the link, with a chevron. */
export function PLinkCard({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cx("flex items-center gap-3 rounded-[24px] bg-pa-card p-5 shadow-[0_1px_2px_rgb(0_0_0/0.04)] active:scale-[0.99]", className)}>
      <div className="min-w-0 flex-1">{children}</div>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-pa-ink-3" />
    </Link>
  );
}

export function PSection({ title, action, children }: { title: string; action?: { href: string; label: string }; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-end justify-between gap-3 px-1">
        <h2 className="text-[1.25rem] font-bold tracking-[-0.01em]">{title}</h2>
        {action ? (
          <Link href={action.href} className="inline-flex min-h-11 items-center text-[1rem] font-semibold text-pa-brand">
            {action.label}
          </Link>
        ) : null}
      </div>
      {children}
    </section>
  );
}

/** Big button-looking link: the main thing to do on a screen. */
export function PButtonLink({ href, children, variant = "primary", className }: { href: string; children: ReactNode; variant?: "primary" | "soft"; className?: string }) {
  return (
    <Link
      href={href}
      className={cx(
        "flex min-h-14 w-full items-center justify-center gap-2 rounded-[18px] px-5 text-[1.0625rem] font-bold active:scale-[0.99]",
        variant === "primary" ? "bg-pa-brand-solid text-pa-on-brand" : "bg-pa-brand-soft text-pa-brand",
        className,
      )}
    >
      {children}
    </Link>
  );
}

export type PButtonVariant = "primary" | "soft" | "quiet" | "danger";

export const pButtonClass = (variant: PButtonVariant = "primary", className?: string) =>
  cx(
    "inline-flex min-h-14 w-full items-center justify-center gap-2 rounded-[18px] px-5 text-[1.0625rem] font-bold active:scale-[0.99] disabled:opacity-60",
    variant === "primary"
      ? "bg-pa-brand-solid text-pa-on-brand"
      : variant === "soft"
        ? "bg-pa-brand-soft text-pa-brand"
        : variant === "danger"
          ? "bg-danger-solid text-white"
          : "bg-pa-bg text-pa-ink-2",
    className,
  );

/**
 * One row of a menu card: a coloured icon, the label, an optional second line
 * (a date, a count, an amount due), a chevron. The whole row is the target (≥ 64 px).
 */
export function PMenuRow({ href, icon, label, sub, tone = "brand", subTone, external }: { href: string; icon: ReactNode; label: string; sub?: ReactNode; tone?: PTone; subTone?: "warning"; external?: boolean }) {
  const inner = (
    <>
      <span className={cx("grid size-11 shrink-0 place-items-center rounded-full [&>svg]:size-5", P_TONE[tone])}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[1.0625rem] font-semibold leading-snug">{label}</span>
        {sub ? <span className={cx("block break-words text-[0.9375rem] leading-snug", subTone === "warning" ? "font-semibold text-warning" : "text-pa-ink-2")}>{sub}</span> : null}
      </span>
      <ChevronRight aria-hidden className="size-5 shrink-0 text-pa-ink-3" />
    </>
  );
  const cls = "flex min-h-16 items-center gap-3 px-4 py-3 active:bg-pa-bg";
  return external ? (
    <a href={href} className={cls}>
      {inner}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  );
}

/** A square quick-action tile: coloured icon circle and one or two words. */
export function PTile({ href, icon, label, tone, external }: { href: string; icon: ReactNode; label: string; tone: PTone; external?: boolean }) {
  const inner = (
    <>
      <span className={cx("grid size-12 place-items-center rounded-full [&>svg]:size-6", P_TONE[tone])}>{icon}</span>
      <span className="text-[1rem] font-semibold leading-tight">{label}</span>
    </>
  );
  const cls = "flex min-h-[116px] flex-col justify-between gap-3 rounded-[24px] bg-pa-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)] active:scale-[0.98]";
  return external ? (
    <a href={href} className={cls}>
      {inner}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {inner}
    </Link>
  );
}

export function PChip({ tone, children }: { tone: PTone; children: ReactNode }) {
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[0.875rem] font-semibold", P_TONE[tone])}>{children}</span>;
}

/** Nothing here yet: an icon, one sentence, maybe the next step. */
export function PEmpty({ icon, text, action }: { icon: ReactNode; text: string; action?: ReactNode }) {
  return (
    <PCard className="flex flex-col items-center gap-3 py-8 text-center">
      <span className="grid size-14 place-items-center rounded-full bg-pa-brand-soft text-pa-brand [&>svg]:size-7">{icon}</span>
      <p className="max-w-xs text-pretty text-[1.0625rem] text-pa-ink-2">{text}</p>
      {action ? <div className="w-full pt-1">{action}</div> : null}
    </PCard>
  );
}

/** A quiet line of advice under a screen. */
export function PNote({ children }: { children: ReactNode }) {
  return <p className="px-1 text-pretty text-[0.9375rem] leading-snug text-pa-ink-3">{children}</p>;
}
