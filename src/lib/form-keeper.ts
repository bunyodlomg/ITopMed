/**
 * Keeps half-typed forms of one page for this browser tab: the doctor can leave a visit's step
 * page for another section and come back to what was typed. Text, number, date/time fields,
 * text areas and selects are kept (never passwords, files, hidden or checkbox fields); a form's
 * copy is dropped when it is sent. sessionStorage only: it dies with the tab, and nothing leaves
 * the device.
 */
const KEPT = new Set(["text", "search", "number", "date", "time", "datetime-local", "tel", "textarea", "select-one"]);

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function fieldsOf(form: HTMLFormElement): Field[] {
  return [...form.elements].filter((e): e is Field => {
    if (!(e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e instanceof HTMLSelectElement)) return false;
    return Boolean(e.name) && KEPT.has(e.type) && !e.disabled && !(e instanceof HTMLSelectElement ? false : e.readOnly);
  });
}

/** A form is known by the names of its fields (stable across reloads, unlike its position). */
export function formIdentity(form: HTMLFormElement): string {
  return [...new Set(fieldsOf(form).map((f) => f.name))].sort().join(",");
}

function setValue(el: Field, value: string) {
  // React keeps its own copy of a controlled field's value: set it through the native setter
  // and announce it, so React sees the change.
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

export const KEPT_FORMS_PREFIX = "itm-visit-forms:";

/** Drops every kept form of this tab (the sign-in screens call it). */
export function forgetKeptForms() {
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(KEPT_FORMS_PREFIX)) sessionStorage.removeItem(k);
  } catch {}
}

export function keepForms(root: HTMLElement, key: string): () => void {
  const read = (): Record<string, Record<string, string>> => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? "{}") as Record<string, Record<string, string>>;
    } catch {
      return {};
    }
  };
  const write = (all: Record<string, Record<string, string>>) => {
    try {
      if (Object.keys(all).length) sessionStorage.setItem(key, JSON.stringify(all));
      else sessionStorage.removeItem(key);
    } catch {}
  };

  // Put back what was typed, only into fields that are still at their starting value.
  const saved = read();
  for (const form of root.querySelectorAll("form")) {
    const kept = saved[formIdentity(form)];
    if (!kept) continue;
    for (const f of fieldsOf(form)) {
      const v = kept[f.name];
      if (v !== undefined && v !== f.value && (f instanceof HTMLSelectElement ? f.selectedIndex === 0 || f.value === "" : f.defaultValue === f.value)) setValue(f, v);
    }
  }

  const onInput = (e: Event) => {
    const el = e.target;
    if (!(el instanceof HTMLElement)) return;
    const form = el.closest("form");
    if (!form || !root.contains(form)) return;
    const changed: Record<string, string> = {};
    for (const f of fieldsOf(form)) {
      const start = f instanceof HTMLSelectElement ? "" : f.defaultValue;
      if (f.value !== start && f.value.trim()) changed[f.name] = f.value;
    }
    const all = read();
    const id = formIdentity(form);
    if (Object.keys(changed).length) all[id] = changed;
    else delete all[id];
    write(all);
  };
  const onSubmit = (e: Event) => {
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const all = read();
    delete all[formIdentity(form)];
    write(all);
  };
  root.addEventListener("input", onInput);
  root.addEventListener("change", onInput);
  root.addEventListener("submit", onSubmit);
  return () => {
    root.removeEventListener("input", onInput);
    root.removeEventListener("change", onInput);
    root.removeEventListener("submit", onSubmit);
  };
}
