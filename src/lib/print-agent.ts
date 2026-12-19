/**
 * Talks to "ITop Med Printer" (print-agent/Agent.cs), the small Windows program on THIS computer that
 * prints without the browser's print window: receipts on a roll printer (Xprinter), papers on A4.
 * The paper goes from the page straight to 127.0.0.1; it never passes through our server.
 * Browser code only. Where the program is not connected, the browser's own print window is used.
 */
import { PRINT_AGENT_ORIGIN } from "./print-agent-address";

/** The newest agent version this site knows; an older one is offered an update. */
export const PRINT_AGENT_VERSION = 3;
const FLAG = "itm-print-agent";

export interface AgentStatus {
  app: string;
  version: number;
  allowed: boolean;
  printers?: { name: string; offline: boolean }[];
  receiptPrinter?: string;
  receiptPaper?: string;
  cut?: boolean;
  sheetPrinter?: string;
}
export type AgentSettings = { receiptPrinter: string; receiptPaper: string; cut: boolean; sheetPrinter: string };
export type PaperKind = "receipt" | "sheet";
/** `unreachable`: nothing was sent; `unknown`: sent, but no answer (it may or may not have printed). */
export type PrintResult = { ok: true; printer: string; offline: boolean } | { ok: false; error: string; detail?: string };

/** Error codes with their own explanation (messages: printers.error.*); any other one reads "failed". */
export const PRINT_ERRORS = ["unreachable", "not_allowed", "unknown", "no_receipt_printer", "no_sheet_printer", "printer_missing", "no_browser", "no_pdf", "layout", "too_big"] as const;
/** Message key (under "printers") for an error code of the printer program. */
export function printErrorKey(code: string) {
  const known = PRINT_ERRORS.find((e) => e === code);
  return `error.${known ?? "failed"}` as const;
}

/** The program's technical code (where it stopped and the Windows error number) after the explanation, for support. */
export function withDetail(text: string, detail?: string): string {
  return detail ? `${text} [${detail}]` : text;
}

/** Whether this browser was connected to the program on the Printers page. */
export function agentConnected(): boolean {
  try {
    return localStorage.getItem(FLAG) === "1";
  } catch {
    return false;
  }
}
export function rememberAgent(on: boolean) {
  try {
    if (on) localStorage.setItem(FLAG, "1");
    else localStorage.removeItem(FLAG);
  } catch {
    // Storage switched off: the browser's print window stays in use.
  }
}

async function call<T>(path: string, ms: number, body?: unknown): Promise<T> {
  const res = await fetch(`${PRINT_AGENT_ORIGIN}${path}`, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(ms),
  });
  return (await res.json()) as T;
}

/** The program's state, or null when it does not answer. `ms` is long on the Printers page: the browser may be asking the user for permission. */
export async function agentStatus(ms = 3000): Promise<AgentStatus | null> {
  try {
    const s = await call<AgentStatus>("/status", ms);
    return s.app === "itopmed-printer" ? s : null;
  } catch {
    return null;
  }
}

/** Asks the person at the computer (a Windows window) to allow this site. */
export async function pairAgent(): Promise<AgentStatus | null> {
  try {
    return await call<AgentStatus>("/pair", 120_000, {});
  } catch {
    return null;
  }
}

export async function saveAgentSettings(s: AgentSettings): Promise<AgentStatus | { error: string; detail?: string }> {
  try {
    return await call<AgentStatus | { error: string; detail?: string }>("/settings", 10_000, s);
  } catch {
    return { error: "unreachable" };
  }
}

export async function sendToAgent(kind: PaperKind, html: string): Promise<PrintResult> {
  const status = await agentStatus();
  if (!status) return { ok: false, error: "unreachable" };
  if (!status.allowed) return { ok: false, error: "not_allowed" };
  try {
    return await call<PrintResult>("/print", 120_000, { kind, html });
  } catch {
    return { ok: false, error: "unknown" };
  }
}

// ───────────── The page as one self-contained document ─────────────

async function dataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result as string);
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

let siteCss: Promise<string> | null = null;
/** The site's style sheets with their fonts inside (the program has no network access while laying out). */
async function loadSiteCss(): Promise<string> {
  const links = [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((l) => l.href);
  const sheets = await Promise.all(
    links.map(async (href) => {
      const res = await fetch(href);
      if (!res.ok) throw new Error("style sheet not loaded");
      let css = await res.text();
      const urls = [...new Set([...css.matchAll(/url\((["']?)(?!data:|#)([^"')]+)\1\)/g)].map((m) => m[2]!))];
      const inlined = await Promise.all(urls.map(async (u) => [u, await dataUrl(new URL(u, href).href)] as const));
      for (const [u, data] of inlined) css = css.replaceAll(u, data ?? "data:,");
      return css;
    }),
  );
  return [...sheets, ...[...document.head.querySelectorAll("style")].map((s) => s.textContent ?? "")].join("\n");
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const attributes = (el: Element) => [...el.attributes].map((a) => ` ${a.name}="${esc(a.value)}"`).join("");

/**
 * The page as it would be printed: what is on screen right now (with the doctor's last-minute
 * changes), without the parts that never print, its styles, fonts and pictures inside.
 */
export async function pageSnapshot(): Promise<{ kind: PaperKind; html: string }> {
  // PrintFit measures the paper before every print.
  window.dispatchEvent(new Event("beforeprint"));
  const paper = document.querySelector<HTMLElement>("style[data-paper]")?.dataset.paper;
  const body = document.body.cloneNode(true) as HTMLElement;
  const root = attributes(document.documentElement);
  body.querySelectorAll('script, noscript, template, iframe, link, aside, details, next-route-announcer, nextjs-portal, [data-chrome], [class~="print:hidden"]').forEach((n) => n.remove());
  await Promise.all(
    [...body.querySelectorAll("img")].map(async (img) => {
      const src = img.getAttribute("src");
      img.removeAttribute("srcset");
      img.removeAttribute("loading");
      if (!src || src.startsWith("data:")) return;
      const data = await dataUrl(new URL(src, document.baseURI).href);
      if (data) img.setAttribute("src", data);
      else img.remove();
    }),
  );
  siteCss ??= loadSiteCss();
  const css = await siteCss.catch((e) => {
    siteCss = null;
    throw e;
  });
  return { kind: paper === "80" || paper === "58" ? "receipt" : "sheet", html: `<html${root}><head><style>${css}</style></head>${body.outerHTML}</html>` };
}
