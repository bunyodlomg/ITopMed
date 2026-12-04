import { ALargeSmall, ChevronRight, KeyRound, LogOut, Send, ShieldCheck } from "lucide-react";
import { getLocale } from "next-intl/server";
import { setLocaleAction, setTextSizeAction } from "@/app/actions/preferences";
import { currentTextSize } from "@/components/shell/app-shell";
import { LOCALES, LOCALE_NATIVE_NAMES } from "@/i18n/config";
import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";
import { Form, SelectField, TextField } from "@/components/ui/form";
import { PCard, PChip, PNote, PTitle, pButtonClass } from "@/components/patient/ui";
import { PSubmit } from "@/components/patient/submit";
import { SELF_SERVICE_PURPOSES, listMyConsents } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";
import { portalConsentAction, portalLogoutAction, portalPasswordAction, portalTelegramDisconnectAction, portalTelegramLinkAction } from "../../../../portal-actions";
import { TelegramConnect } from "@/components/telegram-connect";
import { myTelegram } from "@/server/notifications/telegram";

/** Patient form fields: the shared fields, sized for the patient app (56 px, 17 px type). */
const BIG_FIELDS = "space-y-4 [&_input]:h-14 [&_input]:text-[1.0625rem] [&_label]:text-[1rem] [&_select]:h-14 [&_select]:text-[1.0625rem]";

/** A card with an icon and a title; `fold` = closed until tapped (things rarely needed). */
function Section({ icon, title, hint, fold, children }: { icon: ReactNode; title: string; hint?: string; fold?: boolean; children: ReactNode }) {
  const head = (
    <span className="flex min-w-0 flex-1 items-center gap-3">
      <span className="grid size-11 shrink-0 place-items-center rounded-full bg-pa-brand-soft text-pa-brand [&>svg]:size-5">{icon}</span>
      <span className="min-w-0 text-[1.125rem] font-bold">{title}</span>
    </span>
  );
  const body = (
    <div className="space-y-4">
      {hint ? <p className="text-pretty text-[1rem] leading-snug text-pa-ink-2">{hint}</p> : null}
      {children}
    </div>
  );
  if (!fold) {
    return (
      <PCard className="space-y-4">
        <h2 className="flex">{head}</h2>
        {body}
      </PCard>
    );
  }
  return (
    <details className="group rounded-[24px] bg-pa-card shadow-[0_1px_2px_rgb(0_0_0/0.04)]">
      <summary className="flex min-h-[72px] cursor-pointer list-none items-center gap-3 px-5 [&::-webkit-details-marker]:hidden">
        {head}
        <ChevronRight aria-hidden className="size-5 shrink-0 text-pa-ink-3 transition-transform group-open:rotate-90" />
      </summary>
      <div className="px-5 pb-5">{body}</div>
    </details>
  );
}

/** The patient's account: Telegram first (what most come here for), then password and consents folded away. */
export default async function PortalAccountPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, format, consents, telegram] = await Promise.all([getTranslations(), getFormatter(), listMyConsents(p), myTelegram(p)]);
  const active = consents.filter((c) => !c.withdrawnAt);
  const missing = SELF_SERVICE_PURPOSES.filter((pp) => !active.some((c) => c.purpose === pp));
  const tz = p.tenant.timezone;
  const date = (d: Date) => format.dateTime(d, { day: "numeric", month: "long", year: "numeric", timeZone: tz });
  const [locale, textSize] = await Promise.all([getLocale(), currentTextSize()]);
  // Big two-state buttons (one tap, no dropdown): the current choice is filled.
  const choice = (on: boolean) =>
    `flex min-h-14 items-center justify-center rounded-[16px] px-3 text-center text-[1.0625rem] font-semibold transition-colors ${on ? "bg-pa-brand-solid text-white" : "bg-pa-brand-soft text-pa-brand hover:bg-pa-brand-soft/70"}`;
  return (
    <>
      <PTitle back={{ href: `/p/${p.tenant.slug}`, label: t("patientApp.back") }} title={t("portal.account.title")} subtitle={[p.patient.lastName, p.patient.firstName].join(" ")} />

      <Section icon={<ALargeSmall aria-hidden />} title={t("patientApp.display.title")} hint={t("patientApp.display.hint")}>
        <form action={setTextSizeAction} className="space-y-2">
          <p className="text-[1rem] font-semibold">{t("common.textSize")}</p>
          <div className="grid grid-cols-3 gap-2">
            {(["normal", "large", "xl"] as const).map((s) => (
              <button key={s} name="text" value={s} aria-pressed={textSize === s} className={choice(textSize === s)}>
                <span className={s === "normal" ? "text-[1rem]" : s === "large" ? "text-[1.1875rem]" : "text-[1.375rem]"}>Aa</span>
                <span className="sr-only"> {t(`common.text${s === "normal" ? "Normal" : s === "large" ? "Large" : "Xl"}`)}</span>
              </button>
            ))}
          </div>
        </form>
        <form action={setLocaleAction} className="space-y-2">
          <p className="text-[1rem] font-semibold">{t("common.language")}</p>
          <div className="grid grid-cols-2 gap-2">
            {LOCALES.map((l) => (
              <button key={l} name="locale" value={l} lang={l} aria-pressed={locale === l} className={choice(locale === l)}>
                {LOCALE_NATIVE_NAMES[l]}
              </button>
            ))}
          </div>
        </form>
      </Section>

      {telegram.bot ? (
        <Section icon={<Send aria-hidden />} title={t("portal.telegram.title")} hint={t("portal.telegram.hint", { bot: telegram.bot })}>
          {telegram.linked ? (
            <>
              <PChip tone="success">{t("portal.telegram.linked", { date: date(telegram.linked.linkedAt) })}</PChip>
              <Form action={portalTelegramDisconnectAction} className="space-y-3">
                <input type="hidden" name="$slug" value={p.tenant.slug} />
                <PSubmit variant="quiet">{t("portal.telegram.disconnect")}</PSubmit>
              </Form>
            </>
          ) : (
            <TelegramConnect action={portalTelegramLinkAction} slug={p.tenant.slug} />
          )}
        </Section>
      ) : null}

      <Section fold icon={<KeyRound aria-hidden />} title={t("portal.account.changePassword")} hint={t("portal.account.passwordHint")}>
        <Form action={portalPasswordAction} className={BIG_FIELDS}>
          <input type="hidden" name="$slug" value={p.tenant.slug} />
          <TextField name="currentPassword" type="password" label={t("portal.account.currentPassword")} autoComplete="current-password" required />
          <TextField name="password" type="password" label={t("invite.password")} hint={t("invite.passwordHint")} autoComplete="new-password" required />
          <TextField name="confirmPassword" type="password" label={t("invite.confirmPassword")} autoComplete="new-password" required />
          <PSubmit>{t("portal.account.changePassword")}</PSubmit>
        </Form>
      </Section>

      <Section fold icon={<ShieldCheck aria-hidden />} title={t("portal.account.consents")} hint={t("portal.account.consentsHint")}>
        <ul className="divide-y divide-pa-line">
          {consents.map((c) => (
            <li key={c.id} className="space-y-2 py-3 first:pt-0">
              <p className="break-words text-[1.0625rem] font-semibold">{t(`consentPurpose.${c.purpose}`)}</p>
              <p className="text-[0.9375rem] text-pa-ink-2">
                {t(`consentMethod.${c.method}`)} · {date(c.grantedAt)}
                {c.withdrawnAt ? ` · ${t("portal.account.withdrawnOn", { date: date(c.withdrawnAt) })}` : ""}
              </p>
              {!c.withdrawnAt && c.purpose !== "PATIENT_PORTAL" ? (
                <Form action={portalConsentAction} className="space-y-2">
                  <input type="hidden" name="$slug" value={p.tenant.slug} />
                  <input type="hidden" name="consentId" value={c.id} />
                  <input type="hidden" name="op" value="withdraw" />
                  <PSubmit variant="quiet">{t("portal.account.withdraw")}</PSubmit>
                </Form>
              ) : null}
            </li>
          ))}
        </ul>
        {missing.length > 0 ? (
          <Form action={portalConsentAction} className={BIG_FIELDS}>
            <input type="hidden" name="$slug" value={p.tenant.slug} />
            <SelectField name="purpose" label={t("portal.account.grant")} options={missing.map((pp) => ({ value: pp, label: t(`consentPurpose.${pp}`) }))} />
            <PSubmit variant="soft">{t("portal.account.grantSubmit")}</PSubmit>
          </Form>
        ) : null}
      </Section>

      <PNote>{t("portal.account.contactClinic")}</PNote>
      <form action={portalLogoutAction.bind(null, p.tenant.slug)}>
        <button className={pButtonClass("quiet")}>
          <LogOut aria-hidden className="size-5" />
          {t("patientApp.signOut")}
        </button>
      </form>
    </>
  );
}
