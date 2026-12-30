/**
 * Browser-side offline outbox (IndexedDB). Client components only.
 *
 * When a form is sent while the internet is down, the server-action request is
 * captured, encrypted with a non-extractable device key and kept here. When the
 * connection returns it is replayed with the same user's session and deleted
 * the moment the server accepts it. Records belong to one user in one clinic
 * (`owner`), so another person signing in on a shared device never sends them.
 */
import { classifyReplay, hasSecretField, isServerAway, REQUEST_ID_HEADER, RETRY_HEADER, SECRET_FIELD, newDeviceKey, OUTBOX_TTL_MS, packBody, pickHeaders, seal, unpackBody, unseal, type Envelope, type ReplayOutcome } from "./codec";

export type OutboxStatus = "pending" | "signin" | "outdated" | "rejected";

export interface OutboxItem {
  id: string;
  owner: string;
  createdAt: number;
  status: OutboxStatus;
  tries: number;
  message?: string;
  values?: Record<string, string | number>;
  iv: Uint8Array<ArrayBuffer>;
  data: ArrayBuffer;
}

const DB = "itm-offline";
const ITEMS = "outbox";
const KEYS = "keys";
const CHANNEL = "itm-outbox";

/** Offline saving needs Web Crypto + IndexedDB (HTTPS or localhost). */
export function offlineSupported(): boolean {
  return typeof window !== "undefined" && window.isSecureContext && !!globalThis.crypto?.subtle && typeof indexedDB !== "undefined";
}

let dbPromise: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    // Same layout and version as public/sw.js (whichever opens it first creates it).
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(ITEMS)) d.createObjectStore(ITEMS, { keyPath: "id" }).createIndex("owner", "owner");
      if (!d.objectStoreNames.contains(KEYS)) d.createObjectStore(KEYS);
      if (!d.objectStoreNames.contains("pages")) d.createObjectStore("pages", { keyPath: "url" }).createIndex("storedAt", "storedAt");
      if (!d.objectStoreNames.contains("meta")) d.createObjectStore("meta");
    };
    req.onsuccess = () => {
      const d = req.result;
      // A newer layout elsewhere (the service worker): step aside so it can upgrade.
      d.onversionchange = () => {
        d.close();
        dbPromise = null;
      };
      resolve(d);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return db().then(
    (d) =>
      new Promise<T | undefined>((resolve, reject) => {
        const t = d.transaction(store, mode);
        const req = run(t.objectStore(store));
        t.oncomplete = () => resolve(req ? req.result : undefined);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      }),
  );
}

let keyPromise: Promise<CryptoKey> | null = null;
function deviceKey(): Promise<CryptoKey> {
  keyPromise ??= (async () => {
    const existing = await tx<CryptoKey>(KEYS, "readonly", (s) => s.get("k"));
    if (existing) return existing;
    const key = await newDeviceKey();
    // add, not put: if the service worker created one meanwhile, keep that one.
    await tx(KEYS, "readwrite", (s) => s.add(key, "k")).catch(() => undefined);
    return (await tx<CryptoKey>(KEYS, "readonly", (s) => s.get("k"))) ?? key;
  })().catch((e) => {
    keyPromise = null;
    throw e;
  });
  return keyPromise;
}

// ───────────── change notifications (this tab + other tabs) ─────────────

const listeners = new Set<() => void>();
let channel: BroadcastChannel | null = null;
/** Records the server accepted (told apart from records the user deleted), also by another tab. */
const accepted = new Set<string>();
function notify(acceptedId?: string) {
  if (acceptedId) accepted.add(acceptedId);
  for (const l of listeners) l();
  channel?.postMessage(acceptedId ? { accepted: acceptedId } : "changed");
}
export function subscribe(listener: () => void): () => void {
  if (!channel && typeof BroadcastChannel !== "undefined") {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e: MessageEvent<unknown>) => {
      const id = (e.data as { accepted?: unknown } | null)?.accepted;
      if (typeof id === "string") accepted.add(id);
      listeners.forEach((l) => l());
    };
  }
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ───────────── records ─────────────

export async function listItems(owner: string): Promise<OutboxItem[]> {
  const all = (await tx<OutboxItem[]>(ITEMS, "readonly", (s) => s.index("owner").getAll(owner))) ?? [];
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeItem(id: string, wasAccepted = false): Promise<void> {
  await tx(ITEMS, "readwrite", (s) => s.delete(id));
  notify(wasAccepted ? id : undefined);
}

/** What became of a kept record: still here (its status), accepted by the server, or deleted by the user. */
export async function fateOf(id: string): Promise<OutboxStatus | "accepted" | "gone"> {
  if (accepted.has(id)) return "accepted";
  const item = await tx<OutboxItem>(ITEMS, "readonly", (s) => s.get(id));
  return item ? item.status : accepted.has(id) ? "accepted" : "gone";
}

async function putItem(item: OutboxItem, quiet = false): Promise<void> {
  await tx(ITEMS, "readwrite", (s) => s.put(item));
  if (!quiet) notify();
}

export async function readItem(item: OutboxItem): Promise<Envelope> {
  return unseal(await deviceKey(), item.iv, item.data);
}

/** Removes records older than the time limit (any owner): data must not stay on a device forever. */
export async function purgeExpired(now = Date.now()): Promise<number> {
  const all = (await tx<OutboxItem[]>(ITEMS, "readonly", (s) => s.getAll())) ?? [];
  const old = all.filter((i) => now - i.createdAt > OUTBOX_TTL_MS);
  for (const i of old) await tx(ITEMS, "readwrite", (s) => s.delete(i.id));
  if (old.length) notify();
  return old.length;
}

// ───────────── capturing requests that could not be sent ─────────────

interface Failed {
  input: RequestInfo | URL;
  init: RequestInit;
}
const tickets = new Set<{ failed: Failed | null }>();
let patched = false;

/** Marks the connection as down for the status pill (a send failed; the status asks the server before saying so). */
const downListeners = new Set<() => void>();
export function onConnectionLost(l: () => void): () => void {
  downListeners.add(l);
  return () => downListeners.delete(l);
}

function isActionRequest(init: RequestInit | undefined): boolean {
  if (!init || (init.method ?? "GET").toUpperCase() !== "POST") return false;
  return "next-action" in pickHeaders(init.headers);
}

/** Pauses before a form that got no answer is sent again. Only after the last try is it kept on the device. */
export const RESEND_AFTER_MS = [1500, 2500];

/**
 * Sends a form's request; a dropped connection or a restarting server (502-504) is tried again.
 * Every try carries the same id, so the server never does the same thing twice even when only its
 * answer was lost. Throws TypeError, like fetch, when the server stayed away. Exported for tests.
 */
export async function sendPatiently(send: (init: RequestInit) => Promise<Response>, init: RequestInit, pauses: readonly number[] = RESEND_AFTER_MS): Promise<Response> {
  for (let n = 0; ; n++) {
    let failure: unknown;
    try {
      const res = await send(n === 0 ? init : { ...init, headers: { ...pickAll(init.headers), [RETRY_HEADER]: crypto.randomUUID() } });
      if (!isServerAway(res.status)) return res;
      failure = new TypeError("server away");
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      failure = e;
    }
    if (n >= pauses.length) throw failure;
    await new Promise((r) => setTimeout(r, pauses[n]));
  }
}

function pickAll(h: HeadersInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(h).entries());
}

/**
 * Wraps window.fetch once: a server action that fails at the network level
 * while a form is waiting for it is tried again, then remembered for that form.
 * Nothing else changes (other requests pass straight through).
 */
function installFetchHook() {
  if (patched || typeof window === "undefined") return;
  patched = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const watched = tickets.size > 0 && isActionRequest(init);
    if (!watched) return original(input, init);
    const named: RequestInit = { ...init, headers: { ...pickAll(init!.headers), [REQUEST_ID_HEADER]: crypto.randomUUID() } };
    try {
      // Always really tried: navigator.onLine is wrong behind some VPNs and on a clinic network without
      // internet (the clinic's own server answers there). Truly offline, the browser fails it at once.
      return await sendPatiently((i) => original(input, i), named);
    } catch (e) {
      if (e instanceof TypeError) {
        for (const t of tickets) t.failed = { input, init: named };
        downListeners.forEach((l) => l());
      }
      throw e;
    }
  };
}

/**
 * The fields the user filled in, under the labels the form shows ("Familiya",
 * not "lastName"; a select's option text, not its value). Hidden fields skipped.
 */
function describe(fd: FormData): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const [k, v] of fd.entries()) {
    if (typeof v !== "string" || !v.trim() || k.startsWith("$") || SECRET_FIELD.test(k)) continue;
    const els = [...document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`form [name="${CSS.escape(k)}"]`)];
    const el = els.find((e) => (e instanceof HTMLInputElement && (e.type === "checkbox" || e.type === "radio") ? e.value === v : true)) ?? els[0];
    if (!el || (el instanceof HTMLInputElement && el.type === "hidden")) continue;
    const label = (el.labels?.[0]?.textContent ?? el.closest("fieldset")?.querySelector("legend")?.textContent ?? el.getAttribute("aria-label") ?? k).replace(/\s+/g, " ").trim();
    let value = v;
    if (el instanceof HTMLSelectElement) value = [...el.options].find((o) => o.value === v)?.textContent?.trim() || v;
    else if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) value = el.closest("label")?.textContent?.trim() || v;
    out.push({ name: label, value });
  }
  return out;
}

/** Saves a captured request and returns its id; null when it cannot or must not be kept. */
async function save(failed: Failed, who: string, fd: FormData): Promise<string | null> {
  if (hasSecretField(failed.init.body)) return null;
  const body = await packBody(failed.init.body);
  if (!body) return null;
  const raw = failed.input instanceof Request ? failed.input.url : String(failed.input);
  const url = new URL(raw || location.href, location.href);
  if (url.origin !== location.origin) return null;
  const heading = document.querySelector("main h1")?.textContent?.replace(/\s+/g, " ").trim();
  const env: Envelope = { v: 1, url: url.pathname + url.search, headers: pickHeaders(failed.init.headers), label: heading || document.title, body, shown: describe(fd) };
  const { iv, data } = await seal(await deviceKey(), env);
  const id = crypto.randomUUID();
  await putItem({ id, owner: who, createdAt: Date.now(), status: "pending", tries: 0, iv, data });
  return id;
}

/**
 * Runs a form's server action; if it fails because the network is down, the
 * request is stored on the device for `who` and `{ queued: true }` is returned
 * instead of throwing.
 */
export async function runOfflineAware<T>(who: string, run: () => Promise<T>, body: FormData): Promise<{ queued: true; id: string } | { queued: false; value: T }> {
  if (!offlineSupported() || hasSecretField(body)) return { queued: false, value: await run() };
  installFetchHook();
  const ticket = { failed: null as Failed | null };
  tickets.add(ticket);
  try {
    return { queued: false, value: await run() };
  } catch (e) {
    if (ticket.failed) {
      try {
        const id = await save(ticket.failed, who, body);
        if (id) return { queued: true, id };
      } catch {
        /* storage full / blocked: fall through to the normal error */
      }
    }
    throw e;
  } finally {
    tickets.delete(ticket);
  }
}

// ───────────── sending saved records ─────────────

export interface FlushResult {
  sent: number;
  failed: number;
  /** Still offline (or the server is down): try again later. */
  stalled: boolean;
}

async function replay(item: OutboxItem): Promise<ReplayOutcome> {
  const env = await readItem(item);
  const res = await fetch(env.url, {
    method: "POST",
    headers: { ...env.headers, [RETRY_HEADER]: crypto.randomUUID() },
    body: unpackBody(env.body),
    credentials: "same-origin",
    cache: "no-store",
  });
  const text = await res.text();
  return classifyReplay({ status: res.status, headers: res.headers, text });
}

async function flushNow(who: string): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, failed: 0, stalled: false };
  for (const item of await listItems(who)) {
    if (item.status !== "pending" && item.status !== "signin") continue;
    let outcome: ReplayOutcome;
    try {
      outcome = await replay(item);
    } catch (e) {
      if (e instanceof TypeError) {
        result.stalled = true; // network still down
        break;
      }
      // Unreadable record (key lost, corrupted): it can never be sent.
      outcome = { kind: "outdated" };
    }
    if (outcome.kind === "done") {
      await removeItem(item.id, true);
      result.sent++;
    } else if (outcome.kind === "retry") {
      const tries = item.tries + 1;
      await putItem({ ...item, tries, ...(tries >= 5 ? { status: "rejected" as const, message: "errors.generic" } : {}) });
      result.stalled = tries < 5;
      if (tries >= 5) result.failed++;
      break;
    } else if (outcome.kind === "signin") {
      await putItem({ ...item, status: "signin" });
      result.stalled = true;
      break; // the whole session is gone; the rest would fail the same way
    } else {
      await putItem({ ...item, status: outcome.kind, message: outcome.kind === "rejected" ? outcome.message : "offline.outdated", values: outcome.kind === "rejected" ? outcome.values : undefined });
      result.failed++;
    }
  }
  return result;
}

let running: Promise<FlushResult> | null = null;
/** Sends this user's saved records in order. One run at a time, across tabs. */
export function flush(who: string): Promise<FlushResult> {
  running ??= (async () => {
    try {
      const locks = (navigator as Navigator & { locks?: LockManager }).locks;
      if (locks) return (await locks.request(CHANNEL, { ifAvailable: true }, async (lock) => (lock ? flushNow(who) : { sent: 0, failed: 0, stalled: false }))) as FlushResult;
      return await flushNow(who);
    } finally {
      running = null;
    }
  })();
  return running;
}

/** Puts a record that needs a second try back in line (after a new sign-in, for example). */
export async function retryItem(item: OutboxItem): Promise<void> {
  await putItem({ ...item, status: "pending", tries: 0, message: undefined, values: undefined });
}
