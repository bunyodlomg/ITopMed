import { LayoutDashboard, Stethoscope } from "lucide-react";
import { cx } from "../ui/primitives";

/**
 * The owner-doctor's two workplaces as one segmented control: "Doctor" (only
 * today's patients and the visit) and "Admin" (running the clinic). A plain
 * form per side, so it works without JavaScript; the current one is pressed.
 */
export function ModeSwitch({ slug, mode, labels, action }: { slug: string; mode: "doctor" | "admin"; labels: { doctor: string; admin: string; group: string }; action: (fd: FormData) => Promise<void> }) {
  const item = (value: "doctor" | "admin") => {
    const on = mode === value;
    const Icon = value === "doctor" ? Stethoscope : LayoutDashboard;
    return (
      <form action={action} className="contents">
        <input type="hidden" name="$slug" value={slug} />
        <input type="hidden" name="mode" value={value} />
        <button
          type="submit"
          aria-pressed={on}
          className={cx(
            "flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] px-3 text-[0.8125rem] transition-colors duration-150 lg:h-[1.875rem] lg:flex-none",
            on ? "bg-surface font-semibold text-brand-ink shadow-control" : "font-medium text-text-2 hover:text-text",
          )}
        >
          <Icon aria-hidden className="size-4 shrink-0" />
          <span>{labels[value]}</span>
        </button>
      </form>
    );
  };
  return (
    <div role="group" aria-label={labels.group} className="flex w-full shrink-0 gap-0.5 rounded-[8px] bg-tile p-0.5 ring-1 ring-border lg:w-auto">
      {item("doctor")}
      {item("admin")}
    </div>
  );
}
