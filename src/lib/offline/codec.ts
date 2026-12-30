/**
 * Offline outbox codec: how a server-action request that could not reach the
 * server is packed, encrypted, and how the server's answer to its replay is
 * judged. Pure functions (Web Crypto only) so they run in the browser and in
 * Vitest alike.
 *
 * PRIVACY: an envelope may hold what a user typed (clinical content), so it is
 * only ever stored encrypted (AES-GCM, non-extractable device key) and deleted
 * as soon as the server has accepted it. Passwords are never queued.
 */

export type Part = { t: "s"; v: string } | { t: "f"; name: string; type: string; data: string };

export type PackedBody = { kind: "none" } | { kind: "text"; text: string } | { kind: "form"; parts: [string, Part][] };

export interface Envelope {
  v: 1;
  /** Page the form was on (same origin, path + query). */
  url: string;
  /** Only the headers Next.js needs to route the action. */
  headers: Record<string, string>;
  /** Page title when it was saved, to show the user what is waiting. */
  label: string;
  body: PackedBody;
  /** What the user typed, as the form labelled it (shown in the "saved on this device" list). */
  shown?: { name: string; value: string }[];
}

/** One id per submission, the same on every try: the server recognises what it has already done (src/server/auth/already-done.ts). */
export const REQUEST_ID_HEADER = "x-itm-request-id";
/** Present on a repeated try; a new value each time. */
export const RETRY_HEADER = "x-itm-retry";

/** The server (or the proxy in front of it) is not there just now, e.g. while it restarts: the same as no answer. */
export const isServerAway = (status: number) => status === 502 || status === 503 || status === 504;

/** Headers kept for the replay (all others are dropped). */
const KEEP_HEADERS = new Set([REQUEST_ID_HEADER, "accept", "next-action", "next-router-state-tree", "next-url", "x-deployment-id", "content-type"]);

/** Largest request kept on a device (files included). */
export const MAX_ENVELOPE_BYTES = 8 * 1024 * 1024;

/** How long a saved record may wait before it is removed from the device. */
export const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Fields that must never be written to a device, even encrypted. */
export const SECRET_FIELD = /password|^pass$|parol|token|secret|^otp$|^pin$|^code$|_code$/i;

export function pickHeaders(h: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!h) return out;
  const entries: [string, string][] = h instanceof Headers ? [...h.entries()] : Array.isArray(h) ? (h as [string, string][]) : Object.entries(h as Record<string, string>);
  for (const [k, v] of entries) if (KEEP_HEADERS.has(k.toLowerCase()) && typeof v === "string") out[k.toLowerCase()] = v;
  return out;
}

/** Field name as the user's form named it (React prefixes action arguments, e.g. "1_name"). */
export function fieldName(key: string): string {
  return key.replace(/^_?\d+_/, "");
}

/** True when a body carries a password-like field: such requests are never queued. */
export function hasSecretField(body: unknown): boolean {
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    for (const k of body.keys()) if (SECRET_FIELD.test(fieldName(k))) return true;
  }
  return false;
}

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Packs a fetch body (what Next.js sends: a string or FormData) into plain data. Null = cannot be kept. */
export async function packBody(body: unknown): Promise<PackedBody | null> {
  if (body == null) return { kind: "none" };
  if (typeof body === "string") return { kind: "text", text: body };
  if (typeof FormData !== "undefined" && body instanceof FormData) {
    const parts: [string, Part][] = [];
    for (const [k, v] of body.entries()) {
      if (typeof v === "string") parts.push([k, { t: "s", v }]);
      else parts.push([k, { t: "f", name: v.name, type: v.type, data: toBase64(await v.arrayBuffer()) }]);
    }
    return { kind: "form", parts };
  }
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return { kind: "text", text: body.toString() };
  return null;
}

export function unpackBody(b: PackedBody): string | FormData | undefined {
  if (b.kind === "none") return undefined;
  if (b.kind === "text") return b.text;
  const fd = new FormData();
  for (const [k, p] of b.parts) {
    if (p.t === "s") fd.append(k, p.v);
    else fd.append(k, new Blob([fromBase64(p.data)], { type: p.type }), p.name);
  }
  return fd;
}

/** What the user typed, for the "not sent" list (no hidden/internal fields, no files). */
export function visibleFields(env: Pick<Envelope, "body" | "shown">): { name: string; value: string }[] {
  if (env.shown) return env.shown;
  const b = env.body;
  if (b.kind !== "form") return [];
  return b.parts
    .filter(([k, p]) => p.t === "s" && !k.includes("$") && !/^\d+$/.test(k) && p.v.trim() !== "" && !SECRET_FIELD.test(fieldName(k)))
    .map(([k, p]) => ({ name: fieldName(k), value: (p as { v: string }).v }));
}

export async function newDeviceKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, env: Envelope): Promise<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = new TextEncoder().encode(JSON.stringify(env));
  if (plain.byteLength > MAX_ENVELOPE_BYTES) throw new RangeError("envelope too large");
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return { iv, data };
}

export async function unseal(key: CryptoKey, iv: Uint8Array<ArrayBuffer>, data: ArrayBuffer): Promise<Envelope> {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  const env = JSON.parse(new TextDecoder().decode(plain)) as Envelope;
  if (env.v !== 1) throw new Error("unknown envelope version");
  return env;
}

export type ReplayOutcome =
  /** The server accepted it: delete the local copy. */
  | { kind: "done" }
  /** Server/network trouble: keep it and try again later. */
  | { kind: "retry" }
  /** The session ended: keep it until the same user signs in again. */
  | { kind: "signin" }
  /** The app was updated and this form no longer exists: the user must enter it again. */
  | { kind: "outdated" }
  /** The server answered with an error (validation, rules): the user must look at it. */
  | { kind: "rejected"; message: string; values?: Record<string, string | number> };

const LOGIN_PATH = /^(https?:\/\/[^/]+)?\/(admin\/)?login(\/|\?|$)/;

/**
 * Reads the action result out of a React Flight response: row 0 names the
 * result row ("a":"$@<id>"), that row is the FormState JSON.
 */
export function actionResult(text: string): Record<string, unknown> | null {
  const rows = new Map<string, string>();
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0 && i <= 8 && /^[0-9a-f]+$/.test(line.slice(0, i))) rows.set(line.slice(0, i), line.slice(i + 1));
  }
  try {
    const head = JSON.parse(rows.get("0") ?? "null") as { a?: unknown } | null;
    const ref = typeof head?.a === "string" ? /^\$@([0-9a-f]+)$/.exec(head.a)?.[1] : undefined;
    if (!ref) return null;
    const row = rows.get(ref);
    if (!row) return null;
    const value = JSON.parse(row) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Judges the server's answer to a replayed action. */
export function classifyReplay(res: { status: number; headers: { get(name: string): string | null }; text: string }): ReplayOutcome {
  if (res.headers.get("x-nextjs-action-not-found") === "1") return { kind: "outdated" };
  const redirect = res.headers.get("x-action-redirect");
  if (redirect) return LOGIN_PATH.test(redirect.split(";")[0]!) ? { kind: "signin" } : { kind: "done" };
  if (res.status === 401 || res.status === 403) return { kind: "signin" };
  if (res.status === 404) return { kind: "outdated" };
  if (res.status >= 500 || res.status === 408 || res.status === 429 || res.status === 0) return { kind: "retry" };
  if (res.status < 200 || res.status >= 300) return { kind: "rejected", message: "errors.generic" };
  const state = actionResult(res.text);
  if (!state) return { kind: "done" }; // void action
  if (state.ok === true) return { kind: "done" };
  if (typeof state.message === "string") {
    const values = state.messageValues && typeof state.messageValues === "object" ? (state.messageValues as Record<string, string | number>) : undefined;
    return { kind: "rejected", message: state.message, ...(values ? { values } : {}) };
  }
  if (state.fieldErrors && typeof state.fieldErrors === "object") return { kind: "rejected", message: "offline.checkForm" };
  return { kind: "done" };
}
