"use client";

import { UserCheck, UserPlus, UserSearch } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, cx } from "./ui/primitives";

interface Found {
  id: string;
  mrn: string;
  name: string;
  birth: string;
  phone: string | null;
  duplicate: boolean;
  same: boolean;
  visits: number;
  last: string | null;
  today: boolean;
  /** Days left of the free return period (0 = today is the last one); null = the visit is paid. */
  freeDays: number | null;
}

const FIELDS = ["lastName", "firstName", "birthDate", "phone"] as const;
const KEPT = [...FIELDS, "middleName", "address", "sex"];

/**
 * What was typed when a patient was picked by itself, for "this is another person". Only in this
 * page's memory: never in the address, never on the device.
 */
let picked: { id: string; typed: Record<string, string> } | null = null;
let carry: { typed: Record<string, string>; not: string } | null = null;

const read = (form: HTMLFormElement, names: readonly string[]) => {
  const fd = new FormData(form);
  return Object.fromEntries(names.map((n) => [n, String(fd.get(n) ?? "").trim()]));
};

/**
 * Under the name fields of a new patient: the clinic's own patients who fit what is being typed, in any
 * letter case, alphabet or word order. One tap takes the known patient; when name and birth year both
 * fit exactly one person, that person is taken at once (with a way back). A possible double is settled
 * here, in the first step, never at the end of the check-in.
 */
export function KnownPatients({ url, chooseHref }: { url: string; chooseHref: string }) {
  const t = useTranslations("clinic.known");
  const router = useRouter();
  const root = useRef<HTMLDivElement>(null);
  const [found, setFound] = useState<Found[]>([]);
  /** People the desk said are somebody else. */
  const [others, setOthers] = useState<string[]>(() => (carry ? [carry.not] : []));
  const othersNow = useRef(others);
  useEffect(() => {
    othersNow.current = others;
  }, [others]);

  useEffect(() => {
    const form = root.current?.closest("form");
    if (!form) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    let before = "";

    const look = async () => {
      const typed = read(form, FIELDS);
      const key = JSON.stringify(typed);
      if (key === before) return;
      before = key;
      request?.abort();
      if (`${typed.lastName}${typed.firstName}`.length < 3 && (typed.phone ?? "").replace(/\D/g, "").length < 9) return setFound([]);
      request = new AbortController();
      try {
        const r = await fetch(url, { method: "POST", body: key, headers: { "Content-Type": "application/json" }, signal: request.signal });
        if (!r.ok) return;
        const { items } = (await r.json()) as { items: Found[] };
        const open = items.filter((p) => !othersNow.current.includes(p.id));
        const same = items.filter((p) => p.same);
        if (same.length === 1 && open.includes(same[0]!) && open.filter((p) => p.duplicate).length === 1) {
          picked = { id: same[0]!.id, typed: read(form, KEPT) };
          router.push(`${chooseHref}?patient=${same[0]!.id}`);
          return;
        }
        setFound(items);
        // The desk went on before the answer came: back to where the question stands.
        if (open.some((p) => p.duplicate)) root.current?.dispatchEvent(new CustomEvent("itm:known-patient", { bubbles: true }));
      } catch {
        // No connection or a newer request: the check on saving still stands.
      }
    };
    const later = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void look(), 250);
    };

    if (carry) {
      for (const [name, value] of Object.entries(carry.typed)) {
        if (name === "sex") {
          const radio = form.querySelector<HTMLInputElement>(`input[name="sex"][value="${CSS.escape(value)}"]`);
          if (radio) radio.checked = true;
          continue;
        }
        const el = form.elements.namedItem(name);
        if (el instanceof HTMLInputElement) el.value = value;
      }
      setTimeout(() => (carry = null), 0);
      later();
    }
    form.addEventListener("input", later);
    return () => {
      form.removeEventListener("input", later);
      clearTimeout(timer);
      request?.abort();
    };
  }, [url, chooseHref, router]);

  const shown = found.filter((p) => !others.includes(p.id));
  const asking = shown.filter((p) => p.duplicate);
  const settled = !asking.length && others.length > 0;
  return (
    <div ref={root} aria-live="polite" data-known-open={asking.length ? "true" : undefined} tabIndex={-1} className="focus:outline-none">
      {settled ? <input type="hidden" name="confirmNotDuplicate" value="on" /> : null}
      {shown.length ? (
        <section className={cx("overflow-hidden rounded-[10px] border", asking.length ? "border-warning" : "border-border")}>
          <header className={cx("flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5", asking.length ? "bg-warning-soft" : "bg-surface-2")}>
            <p className="flex min-w-0 items-center gap-2 text-[0.875rem] font-semibold">
              <UserSearch aria-hidden className={cx("size-4 shrink-0", asking.length ? "text-warning" : "text-text-2")} />
              {asking.length ? t("ask") : t("similar")}
            </p>
            {asking.length ? (
              <Button variant="secondary" size="sm" onClick={() => setOthers((x) => [...x, ...asking.map((p) => p.id)])}>
                <UserPlus aria-hidden className="size-4" /> {t("somebodyElse")}
              </Button>
            ) : null}
          </header>
          <ul className="divide-y divide-border">
            {shown.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => router.push(`${chooseHref}?patient=${p.id}`)} className="flex min-h-12 w-full items-center justify-between gap-3 px-3.5 py-2 text-left hover:bg-accent-soft focus-visible:bg-accent-soft">
                  <span className="min-w-0">
                    <span className="block break-words text-[0.9375rem] font-semibold">
                      {p.name} <span className="font-normal tabular-nums text-text-2">· {p.birth}</span>
                    </span>
                    <span className="block break-words text-[0.8125rem] text-text-2">
                      {[p.mrn, p.phone, p.visits ? t("seen", { count: p.visits, date: p.last ?? "—" }) : t("notSeen"), p.today ? t("today") : null].filter(Boolean).join(" · ")}
                    </span>
                    {p.freeDays !== null ? <span className="block text-[0.8125rem] font-semibold text-success">{p.freeDays > 0 ? t("free", { count: p.freeDays }) : t("freeLast")}</span> : null}
                  </span>
                  <span className="shrink-0 text-[0.8125rem] font-semibold text-accent">{t("take")}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

const never = () => () => {};

/** On the chosen patient: "found by itself", and the way back with everything that was typed. */
export function PickedByItself({ patientId, backHref }: { patientId: string; backHref: string }) {
  const t = useTranslations("clinic.known");
  const router = useRouter();
  const mine = useSyncExternalStore(never, () => picked?.id === patientId, () => false);
  if (!mine) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-success-soft px-3.5 py-2 text-[0.875rem]">
      <p className="flex min-w-0 items-center gap-2 font-semibold text-success">
        <UserCheck aria-hidden className="size-4 shrink-0" /> {t("picked")}
      </p>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          if (picked) carry = { typed: picked.typed, not: picked.id };
          picked = null;
          router.push(backHref);
        }}
      >
        <UserPlus aria-hidden className="size-4" /> {t("somebodyElse")}
      </Button>
    </div>
  );
}
