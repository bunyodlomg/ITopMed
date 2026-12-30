"use client";

import { useTranslations } from "next-intl";
import { CloudOff, Eye, EyeOff, Lock } from "lucide-react";
import { unstable_isUnrecognizedActionError as isUnrecognizedAction } from "next/navigation";
import { createContext, useActionState, useContext, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/lib/form-state";
import { SECRET_FIELD } from "@/lib/offline/codec";
import { fateOf, runOfflineAware, subscribe } from "@/lib/offline/outbox";
import { useOfflineOwner } from "../offline-context";
import { Alert, buttonClass, cx } from "./primitives";

type Action = (state: FormState, fd: FormData) => Promise<FormState>;

const Ctx = createContext<FormState>({});

/** Whether a Form className sets its own child layout. */
function ownLayout(className?: string) {
  return !!className && /(^|\s)(space-y-|flex|grid|inline-block|inline-flex|contents)/.test(className);
}

/**
 * Form bound to a server action: shows localized field errors inline and keeps
 * input. Outside a clinic workspace it also works without JavaScript. Inside
 * one (an OfflineOwner is set), a submission made while the internet is down
 * is saved encrypted on the device and sent automatically once it is back.
 */
export function Form({
  action,
  children,
  className,
  successMessage,
  id,
  alertClassName,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  successMessage?: string;
  /** For controls that drive the form from outside (e.g. the desk's steps). */
  id?: string;
  /** Extra classes for the result message, e.g. to give it a full row of a button bar. */
  alertClassName?: string;
}) {
  const owner = useOfflineOwner();
  const run = useMemo<Action>(() => {
    if (!owner) return action;
    return async (prev, fd) => {
      try {
        const r = await runOfflineAware(owner, () => action(prev, fd), fd);
        return r.queued ? { ok: true, queued: true, queuedId: r.id, message: "offline.savedOnDevice", nonce: Date.now() } : r.value;
      } catch (e) {
        // This screen is older than the program on the server: say so and keep what was typed.
        if (!isUnrecognizedAction(e)) throw e;
        const typed = [...fd.entries()].filter((f): f is [string, string] => typeof f[1] === "string" && !f[0].startsWith("$") && !SECRET_FIELD.test(f[0]));
        return { message: "offline.appUpdated", values: Object.fromEntries(typed), nonce: Date.now() };
      }
    };
  }, [owner, action]);
  const [state, formAction] = useActionState(run, {});
  const t = useTranslations();
  return (
    <Ctx.Provider value={state}>
      {/* A className with its own layout (space-y-*, flex, grid) replaces the default spacing:
          two space-y utilities in one list fight over CSS order (an inline Save button would drop 20px). */}
      <form id={id} action={formAction} className={ownLayout(className) ? className : cx("space-y-5", className)} noValidate>
        {state.queued ? (
          <QueuedNote key={state.nonce} id={state.queuedId} className={alertClassName} />
        ) : state.message ? (
          <Alert tone={state.ok ? "success" : "danger"} key={state.nonce} className={alertClassName}>
            {t(state.message as never, state.messageValues as never)}
          </Alert>
        ) : state.ok && successMessage ? (
          <Alert tone="success" key={state.nonce} className={alertClassName}>
            {t(successMessage as never)}
          </Alert>
        ) : null}
        {children}
      </form>
    </Ctx.Provider>
  );
}

/** A form kept on this device: the note follows the record until the server has it. */
function QueuedNote({ id, className }: { id?: string; className?: string }) {
  const t = useTranslations("offline");
  const [fate, setFate] = useState<Awaited<ReturnType<typeof fateOf>>>("pending");
  useEffect(() => {
    if (!id) return;
    let live = true;
    const look = () => void fateOf(id).then((f) => live && setFate(f)).catch(() => {});
    look();
    const off = subscribe(look);
    return () => {
      live = false;
      off();
    };
  }, [id]);
  if (fate === "gone") return null; // deleted by the user from the list of kept records
  if (fate === "accepted") return <Alert tone="success" className={className}>{t("nowSent")}</Alert>;
  if (fate === "rejected" || fate === "outdated") return <Alert tone="danger" className={className}>{t("notAccepted")}</Alert>;
  return (
    <Alert tone="accent" className={className}>
      <span className="flex items-start gap-2">
        <CloudOff aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{t(fate === "signin" ? "statusSignin" : "savedOnDevice")}</span>
      </span>
    </Alert>
  );
}

const inputClass =
  // White with a clear edge; the edge turns navy with a quiet halo on focus.
  "block w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 text-[0.9375rem] text-text placeholder:text-text-3 transition-[border-color,box-shadow] duration-150 hover:border-text-3 focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)] aria-[invalid=true]:border-danger";

interface FieldProps {
  name: string;
  label: string;
  hint?: string;
  /** Keep the hint for screen readers only (the placeholder already shows it), so dense forms stay short. */
  quietHint?: boolean;
  optionalLabel?: string;
  className?: string;
}

function useField(name: string) {
  const state = useContext(Ctx);
  const t = useTranslations();
  const err = state.fieldErrors?.[name];
  return { error: err ? t(err as never) : undefined, value: state.values?.[name] };
}

function FieldShell({ id, label, hint, quietHint, optionalLabel, error, children, className }: FieldProps & { id: string; error?: string; children: ReactNode }) {
  return (
    <div className={cx("space-y-1.5", className)}>
      <label htmlFor={id} className="block text-[0.8125rem] font-medium text-text">
        {label}
        {optionalLabel ? <span className="ml-1 font-normal text-text-3">({optionalLabel})</span> : null}
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : hint ? (
        <p id={`${id}-hint`} className={quietHint ? "sr-only" : "text-[0.78125rem] text-text-3"}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function TextField({
  type = "text",
  defaultValue,
  autoComplete,
  placeholder,
  inputMode,
  required,
  autoFocus,
  list,
  min,
  max,
  icon,
  ...field
}: FieldProps & {
  /** A small icon inside the field's left edge (sign-in). */
  icon?: ReactNode;
  /** id of a <datalist> with suggested values (the field stays free text). */
  list?: string;
  /** Plausible numeric range for a free-text number (checked by step wizards; the server re-checks). */
  min?: number;
  max?: number;
  type?: string;
  defaultValue?: string | null;
  autoComplete?: string;
  placeholder?: string;
  inputMode?: "text" | "email" | "numeric" | "decimal" | "tel";
  required?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const { error, value } = useField(field.name);
  const keep = type !== "password";
  return (
    <FieldShell {...field} id={id} error={error}>
      <FieldIcon icon={icon}>
      <input
        id={id}
        name={field.name}
        type={type}
        defaultValue={keep ? (value ?? defaultValue ?? undefined) : undefined}
        autoComplete={autoComplete}
        placeholder={placeholder}
        inputMode={inputMode}
        required={required}
        autoFocus={autoFocus}
        list={list}
        data-min={min}
        data-max={max}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : field.hint ? `${id}-hint` : undefined}
        className={cx(inputClass, icon ? "h-11 pl-10" : "h-11 sm:h-10")}
      />
      </FieldIcon>
    </FieldShell>
  );
}

function FieldIcon({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  if (!icon) return children;
  return (
    <div className="relative">
      <span aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-3 [&_svg]:size-4">
        {icon}
      </span>
      {children}
    </div>
  );
}

/** The sign-in password: a lock, a show / hide button, and a link at the end of the label row (after the field in Tab order). */
export function PasswordField({ labelEnd, autoComplete, required, ...field }: FieldProps & { labelEnd?: ReactNode; autoComplete?: string; required?: boolean }) {
  const id = useId();
  const t = useTranslations();
  const { error } = useField(field.name);
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <FieldShell {...field} id={id} error={error}>
        <div className="relative">
          <FieldIcon icon={<Lock />}>
            <input
              id={id}
              name={field.name}
              type={shown ? "text" : "password"}
              autoComplete={autoComplete}
              autoCapitalize="none"
              spellCheck={false}
              required={required}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${id}-error` : undefined}
              className={cx(inputClass, "h-11 pl-10 pr-11")}
            />
          </FieldIcon>
          <button
            type="button"
            onClick={() => setShown((v) => !v)}
            aria-pressed={shown}
            aria-label={t("common.showSecret")}
            title={t("common.showSecret")}
            className="absolute right-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-[6px] text-text-3 transition-colors hover:bg-chip hover:text-text"
          >
            {shown ? <Eye aria-hidden className="size-[1.125rem]" /> : <EyeOff aria-hidden className="size-[1.125rem]" />}
          </button>
        </div>
      </FieldShell>
      {labelEnd ? <div className="absolute right-0 top-0 text-[0.8125rem] leading-[1.25rem]">{labelEnd}</div> : null}
    </div>
  );
}

export function SelectField({ options, defaultValue, ...field }: FieldProps & { options: { value: string; label: string }[]; defaultValue?: string }) {
  const id = useId();
  const { error, value } = useField(field.name);
  return (
    <FieldShell {...field} id={id} error={error}>
      <select
        // React resets a form after its action; a select keeps its first default, so a returned
        // value (a server error) remounts it with that choice instead of losing it.
        key={value ?? defaultValue ?? ""}
        id={id}
        name={field.name}
        defaultValue={value ?? defaultValue}
        aria-invalid={error ? true : undefined}
        className={cx(inputClass, "inline-flex! h-11 items-center sm:h-10 appearance-none bg-[length:16px] bg-[right_12px_center] bg-no-repeat pr-10")}
        style={{ backgroundImage: "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill='none' viewBox='0 0 24 24' stroke='%2386868b' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")" }}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </FieldShell>
  );
}

export function CheckboxGroup({ name, label, hint, options }: { name: string; label: string; hint?: string; options: { value: string; label: string }[] }) {
  const { error } = useField(name);
  const id = useId();
  return (
    <fieldset aria-describedby={error ? `${id}-error` : undefined}>
      <legend className="text-[0.8125rem] font-medium">{label}</legend>
      {hint ? <p className="mt-0.5 text-[0.78125rem] text-text-3">{hint}</p> : null}
      <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <label key={o.value} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border border-border bg-surface-2 px-3 text-[0.875rem] has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
            <input type="checkbox" name={name} value={o.value} className="size-4 accent-[var(--accent)]" />
            {o.label}
          </label>
        ))}
      </div>
      {error ? (
        <p id={`${id}-error`} className="mt-1.5 text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

export function SubmitButton({ children, pendingLabel, variant = "primary", size = "md", className, full, disabled, title }: { children: ReactNode; pendingLabel?: string; variant?: "primary" | "secondary" | "danger"; /** md = the height of a field (44px), to sit next to inputs; sm for row actions. */ size?: "sm" | "md"; className?: string; full?: boolean; /** Nothing to do yet (e.g. an empty queue); `title` says why. */ disabled?: boolean; title?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending || disabled} title={title} aria-busy={pending} className={buttonClass(variant, size, cx(full && "w-full", disabled && "cursor-not-allowed opacity-50", className))}>
      {pending ? (
        <>
          <span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-r-transparent" />
          {pendingLabel ?? children}
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** Current form state (for components that render action results, e.g. duplicate review). */
export function useFormResult(): FormState {
  return useContext(Ctx);
}

export function TextAreaField({ rows = 4, defaultValue, placeholder, readOnly, ...field }: FieldProps & { rows?: number; defaultValue?: string | null; placeholder?: string; readOnly?: boolean }) {
  const id = useId();
  const { error, value } = useField(field.name);
  return (
    <FieldShell {...field} id={id} error={error}>
      <textarea
        id={id}
        name={field.name}
        rows={rows}
        defaultValue={value ?? defaultValue ?? undefined}
        placeholder={placeholder}
        readOnly={readOnly}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : field.hint ? `${id}-hint` : undefined}
        className={cx(inputClass, "min-h-24 resize-y py-2.5 leading-relaxed", readOnly && "bg-sunken")}
      />
    </FieldShell>
  );
}
