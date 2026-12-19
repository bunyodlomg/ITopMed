"use client";

import { X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { replacementOptionsAction } from "@/app/desk-actions";
import type { FormState } from "@/lib/form-state";
import { formatMoneyText } from "@/lib/money";
import { Form, SelectField, SubmitButton, useFormResult } from "./ui/form";
import { buttonClass, cx } from "./ui/primitives";

/**
 * The small × beside a service the patient came for: one question, then the
 * service leaves the bill and today's work everywhere at once. The same control
 * in the doctor's queue, on the visit, at the desk and at the cashier. Another service can be
 * given instead: the difference in price then shows at the cashier. `fields`
 * say what to take off (a bill line, or the patient's service today).
 */
export function CancelService({
  action,
  slug,
  name,
  amount,
  refund,
  fields,
  className,
}: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  name: string;
  /** Its price, as shown (formatted on the server). */
  amount?: string;
  /** Money to hand back to the patient, when it is already paid. */
  refund?: string;
  fields: Record<string, string>;
  className?: string;
}) {
  const t = useTranslations("cancelService");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t("button", { name })}
        title={t("title")}
        className={cx("grid size-8 shrink-0 place-items-center rounded-[6px] text-text-3 hover:bg-danger-soft hover:text-danger", className)}
      >
        <X aria-hidden className="size-4" />
      </button>
      {open ? <Question {...{ action, slug, name, amount, refund, fields }} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function Question({ action, slug, name, amount, refund, fields, onClose }: Omit<Parameters<typeof CancelService>[0], "className"> & { onClose: () => void }) {
  const t = useTranslations("cancelService");
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [instead, setInstead] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto w-[min(440px,calc(100vw-1.5rem))] max-w-none rounded-[12px] bg-surface p-0 text-left text-text shadow-pop backdrop:bg-black/40"
    >
      <Form action={action} className="space-y-4 p-5 sm:p-6">
        <input type="hidden" name="$slug" value={slug} />
        {Object.entries(fields).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
        <h2 id={titleId} className="text-[1.125rem] font-semibold tracking-[-0.02em]">
          {t("title")}
        </h2>
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-[10px] bg-surface-2 px-4 py-3 text-[0.9375rem] font-semibold">
          <span className="min-w-0 break-words">{name}</span>
          {amount ? <span className="tabular-nums">{amount}</span> : null}
        </p>
        <p className="text-pretty text-[0.875rem] font-normal text-text-2">{t("text")}</p>
        <Instead slug={slug} onPick={setInstead} />
        {refund && !instead ? <p className="text-[0.9375rem] font-semibold text-warning">{t("refund", { amount: refund })}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className={buttonClass("secondary", "md")}>
            {t("keep")}
          </button>
          <SubmitButton variant={instead ? "primary" : "danger"}>{instead ? t("replace") : t("confirm")}</SubmitButton>
        </div>
        <CloseWhenDone onDone={onClose} />
      </Form>
    </dialog>
  );
}

/** "Give another service instead": the clinic's services, loaded when the question opens. */
function Instead({ slug, onPick }: { slug: string; onPick: (picked: boolean) => void }) {
  const t = useTranslations("cancelService");
  const locale = useLocale();
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  useEffect(() => {
    let on = true;
    replacementOptionsAction(slug)
      .then((rows) => {
        if (on) setOptions(rows.map((s) => ({ value: s.id, label: `${s.name} · ${formatMoneyText(BigInt(s.priceMinor), s.currency, locale)}` })));
      })
      // Offline or refused: the service can still simply be taken off.
      .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [slug, locale]);
  if (!options.length) return null;
  return (
    <div onChange={(e) => onPick((e.target as unknown as HTMLSelectElement).value !== "")}>
      <SelectField name="replaceWith" label={t("instead")} hint={t("insteadHint")} defaultValue="" options={[{ value: "", label: t("insteadNone") }, ...options]} />
    </div>
  );
}

/** Closes after the server took it off; saved for later (no internet) keeps its message in view. */
function CloseWhenDone({ onDone }: { onDone: () => void }) {
  const r = useFormResult();
  const done = Boolean(r.ok && !r.queued);
  useEffect(() => {
    if (done) onDone();
  }, [done, onDone]);
  return null;
}
