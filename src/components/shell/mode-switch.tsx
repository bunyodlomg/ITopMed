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
            "flex h-11 min-w-0 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-full px-4 text-[0.875rem] font-semibold transition-[background-color,color] duration-[var(--dur-quick)] lg:h-10 lg:flex-none",
            on ? "bg-accent-solid text-on-accent" : "text-text-2 hover:bg-tile hover:text-text",
          )}
        >
          <Icon aria-hidden className="size-[18px] shrink-0" />
          <span>{labels[value]}</span>
        </button>
      </form>
    );
  };
  return (
    <div role="group" aria-label={labels.group} className="flex w-full shrink-0 gap-1 rounded-full bg-surface p-1 shadow-control lg:w-auto">
      {item("doctor")}
      {item("admin")}
    </div>
  );
}
