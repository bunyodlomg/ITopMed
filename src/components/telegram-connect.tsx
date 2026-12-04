"use client";

import { Send } from "lucide-react";
import { useTranslations } from "next-intl";
import type { FormState } from "@/lib/form-state";
import { PSubmit } from "./patient/submit";
import { pButtonClass } from "./patient/ui";
import { Form, useFormResult } from "./ui/form";

function OpenLink() {
  const state = useFormResult();
  const t = useTranslations("portal.telegram");
  const link = typeof state.data?.link === "string" ? state.data.link : null;
  if (!state.ok || !link) return null;
  return (
    <div className="space-y-3 rounded-[18px] bg-pa-brand-soft p-4">
      <a href={link} target="_blank" rel="noopener noreferrer" className={pButtonClass("primary")}>
        <Send aria-hidden className="size-5" />
        {t("open")}
      </a>
      <p className="text-pretty text-[16px] text-pa-ink-2">{t("afterOpen")}</p>
    </div>
  );
}

/** Patient connects their Telegram: a one-time link (valid 15 minutes) to the clinic's bot. Patient app styling. */
export function TelegramConnect({ action, slug }: { action: (s: FormState, fd: FormData) => Promise<FormState>; slug: string }) {
  const t = useTranslations("portal.telegram");
  return (
    <Form action={action} className="space-y-3">
      <input type="hidden" name="$slug" value={slug} />
      <OpenLink />
      <PSubmit variant="soft">{t("connect")}</PSubmit>
    </Form>
  );
}
