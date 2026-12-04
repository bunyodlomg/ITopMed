"use client";

import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import type { FormState } from "@/lib/form-state";
import { Form } from "../ui/form";
import { PSubmit } from "./submit";
import { pButtonClass } from "./ui";

/**
 * Cancelling a visit takes two taps: the first asks "cancel the visit on <day> at
 * <time>?", the second cancels. One stray tap must not lose a patient their place.
 * The server action also refuses a cancel that did not come through the question.
 */
export function CancelVisit({ action, slug, appointmentId, when }: { action: (s: FormState, fd: FormData) => Promise<FormState>; slug: string; appointmentId: string; when: string }) {
  const t = useTranslations("portal.appointments");
  const [asking, setAsking] = useState(false);
  const question = useRef<HTMLParagraphElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  useEffect(() => {
    if (asking) question.current?.focus();
    else if (wasAsking.current) opener.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <button ref={opener} type="button" onClick={() => setAsking(true)} className={pButtonClass("quiet")}>
        {t("cancel")}
      </button>
    );
  }
  return (
    <div className="space-y-3 rounded-[18px] bg-danger-soft p-4">
      <p ref={question} tabIndex={-1} className="text-pretty text-[1.0625rem] font-semibold text-danger outline-none">
        {t("cancelConfirm", { when })}
      </p>
      <Form action={action} className="space-y-3">
        <input type="hidden" name="$slug" value={slug} />
        <input type="hidden" name="appointmentId" value={appointmentId} />
        <input type="hidden" name="confirm" value="yes" />
        <PSubmit variant="danger">{t("cancelYes")}</PSubmit>
        <button type="button" onClick={() => setAsking(false)} className={pButtonClass("soft")}>
          {t("cancelNo")}
        </button>
      </Form>
    </div>
  );
}
