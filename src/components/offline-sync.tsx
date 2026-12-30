"use client";

import { CheckCircle2, CloudOff, CloudUpload, RotateCw, Trash2, TriangleAlert, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { visibleFields, type Envelope } from "@/lib/offline/codec";
import { flush, listItems, offlineSupported, onConnectionLost, purgeExpired, readItem, removeItem, retryItem, subscribe, type OutboxItem } from "@/lib/offline/outbox";
import { serverState, settledServerState } from "@/lib/offline/reachable";
import { OfflineOwner } from "./offline-context";
import { buttonClass, cx } from "./ui/primitives";

/** How often the server is probed while offline or while records wait. */
const PROBE_MS = 5_000;

/** When the page was saved, if the service worker served it from the device (no server, or a very slow one). */
function savedCopyTime(): number | null {
  const v = Number(document.querySelector("meta[name=\"itm-cached-at\"]")?.getAttribute("content"));
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Bundles this page really loaded (the language's texts are loaded by code, so the HTML does not name them). */
function loadedAssets(): string[] {
  const paths = performance.getEntriesByType("resource").flatMap((e) => (e.name.startsWith(`${location.origin}/_next/static/`) ? [new URL(e.name).pathname] : []));
  return [...new Set(paths)];
}

/**
 * Offline work for a clinic workspace: gives forms below it an owner (so a
 * submission made without internet is kept on the device), sends what was
 * kept as soon as the server answers again, deletes each record once it is
 * accepted, tells the service worker who is signed in (so it may keep and
 * show this user's pages offline, and fetch the main screens in advance),
 * and shows a small status pill while anything is pending.
 */
export function OfflineScope({ owner, warm, children }: { owner: string; /** Main screens to keep ready offline. */ warm: string[]; children: ReactNode }) {
  return (
    <OfflineOwner.Provider value={owner}>
      {children}
      <OfflineStatus owner={owner} warm={warm} />
    </OfflineOwner.Provider>
  );
}

function OfflineStatus({ owner, warm }: { owner: string; warm: string[] }) {
  const t = useTranslations("offline");
  const locale = useLocale();
  const router = useRouter();
  const [online, setOnline] = useState(true);
  const [cachedAt, setCachedAt] = useState<number | null>(null);
  /** The saved copy is shown only because the server is slow: not "no connection". */
  const [slow, setSlow] = useState(false);
  /** The connection is fine, the server is restarting. */
  const [busy, setBusy] = useState(false);
  const checking = useRef(false);
  const [supported, setSupported] = useState(true);
  const [items, setItems] = useState<OutboxItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [sent, setSent] = useState(0);
  const [open, setOpen] = useState(false);
  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reload = useCallback(async () => {
    if (!offlineSupported()) return;
    try {
      setItems(await listItems(owner));
    } catch {
      /* storage unavailable (private mode): nothing saved */
    }
  }, [owner]);

  const sync = useCallback(async () => {
    if (!offlineSupported()) return;
    const waiting = (await listItems(owner).catch(() => [])).filter((i) => i.status === "pending" || i.status === "signin");
    if (!waiting.length) return;
    setSyncing(true);
    try {
      const r = await flush(owner);
      if (r.sent > 0) {
        setSent((n) => n + r.sent);
        if (sentTimer.current) clearTimeout(sentTimer.current);
        sentTimer.current = setTimeout(() => setSent(0), 6000);
        router.refresh(); // show what the server now has
      }
      if (r.stalled) {
        const state = await settledServerState();
        setOnline(state === "up");
        setBusy(state === "busy");
      }
    } finally {
      setSyncing(false);
      void reload();
    }
  }, [owner, reload, router]);

  // Start-up: what is waiting, expired records, first send attempt.
  useEffect(() => {
    // Client-only facts, read after hydration on purpose.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSupported(offlineSupported());
    const saved = savedCopyTime();
    setCachedAt(saved);
    // A saved copy: the server was slow or missed two tries (a phone just waking up). "Updating" until
    // the server has been asked properly below; only then is it called "no connection".
    setSlow(saved !== null);
    setOnline(saved === null);
    if (!offlineSupported()) return;
    void purgeExpired()
      .catch(() => 0)
      .then(reload)
      .then(sync);
    return subscribe(() => void reload());
  }, [reload, sync]);

  // Connection changes: browser events, a failed form send, returning to the app.
  useEffect(() => {
    let live = true;
    // The server decides, not navigator.onLine: that is wrong behind VPNs, while Wi-Fi switches, and
    // on a clinic network without internet. "No connection" is said only after three missed answers.
    const verify = async () => {
      if (checking.current) return;
      checking.current = true;
      try {
        const state = await settledServerState();
        const up = state === "up";
        if (!live) return;
        setBusy(state === "busy");
        setOnline(up);
        if (up) void sync();
        else setSlow(false);
      } finally {
        checking.current = false;
      }
    };
    const goOnline = () => void verify();
    const goOffline = () => void verify();
    const onVisible = () => {
      if (document.visibilityState === "visible") void verify();
    };
    if (savedCopyTime() !== null || !navigator.onLine) void verify();
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    document.addEventListener("visibilitychange", onVisible);
    const off = onConnectionLost(goOffline);
    return () => {
      live = false;
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
      document.removeEventListener("visibilitychange", onVisible);
      off();
    };
  }, [sync]);

  const pending = items.filter((i) => i.status === "pending" || i.status === "signin").length;
  const attention = items.length - pending;

  // While offline or while records wait: probe the server, send when it answers.
  useEffect(() => {
    if (online && pending === 0) return;
    const id = setInterval(async () => {
      // One question at a time; one missed answer while online is not yet "no connection".
      if (checking.current) return;
      checking.current = true;
      const state = await serverState().finally(() => (checking.current = false));
      setBusy(state === "busy");
      if (state === "up") {
        setOnline(true);
        void sync();
      }
    }, PROBE_MS);
    return () => clearInterval(id);
  }, [online, pending, sync]);

  useEffect(() => () => void (sentTimer.current && clearTimeout(sentTimer.current)), []);

  // A page fresh from the server proves the session: tell the service worker who may open saved
  // pages - at once: the line may drop in the next second - and let it fetch the main screens in the
  // background after this page has settled.
  const warmKey = warm.join("|");
  useEffect(() => {
    if (savedCopyTime() !== null || !("serviceWorker" in navigator)) return;
    const tell = (more: object) => void navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: "owner", owner, ...more })).catch(() => {});
    tell({});
    const id = setTimeout(() => tell({ assets: loadedAssets(), warm: warmKey.split("|").filter(Boolean) }), 5000);
    return () => clearTimeout(id);
  }, [owner, warmKey]);

  // Back online on a saved copy: show the live data.
  useEffect(() => {
    if (!online || cachedAt === null) return;
    document.querySelectorAll('meta[name="itm-cached-at"], meta[name="itm-slow"]').forEach((m) => m.remove());
    if ("serviceWorker" in navigator) navigator.serviceWorker.controller?.postMessage({ type: "online" });
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one step after the connection returns
    setCachedAt(null);
    setSlow(false);
    router.refresh();
  }, [online, cachedAt, router]);

  let pill: ReactNode = null;
  if (!online && slow && cachedAt !== null) {
    pill = (
      <Pill tone="accent" icon={<span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-r-transparent" />}>
        <span className="font-semibold">{t("slow")}</span>
        <span className="text-[0.78125rem] opacity-90">{t("asOf", { time: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(cachedAt) })}</span>
      </Pill>
    );
  } else if (!online) {
    pill = (
      <Pill tone="warning" icon={<CloudOff aria-hidden className="size-4" />} onClick={items.length ? () => setOpen(true) : undefined}>
        <span className="font-semibold">{t(busy ? "serverBusy" : "offline")}</span>
        <span className="text-[0.78125rem] opacity-90">
          {[
            cachedAt !== null ? t("asOf", { time: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(cachedAt) }) : null,
            !supported ? t("cannotSave") : pending ? t("savedCount", { count: pending }) : cachedAt === null ? t("keepWorking") : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </Pill>
    );
  } else if (syncing) {
    pill = (
      <Pill tone="accent" icon={<span aria-hidden className="size-4 animate-spin rounded-full border-2 border-current border-r-transparent" />}>
        <span className="font-semibold">{t("sending", { count: pending })}</span>
      </Pill>
    );
  } else if (attention > 0) {
    pill = (
      <Pill tone="danger" icon={<TriangleAlert aria-hidden className="size-4" />} onClick={() => setOpen(true)}>
        <span className="font-semibold">{t("attention", { count: attention })}</span>
        <span className="text-[0.78125rem] underline underline-offset-2">{t("review")}</span>
      </Pill>
    );
  } else if (pending > 0) {
    pill = (
      <Pill tone="accent" icon={<CloudUpload aria-hidden className="size-4" />} onClick={() => setOpen(true)}>
        <span className="font-semibold">{t("waiting", { count: pending })}</span>
      </Pill>
    );
  } else if (sent > 0) {
    pill = (
      <Pill tone="success" icon={<CheckCircle2 aria-hidden className="size-4" />}>
        <span className="font-semibold">{t("sent", { count: sent })}</span>
      </Pill>
    );
  }

  return (
    <>
      {/* Room under the page so the pill never covers its last button (phones: above the tab bar). */}
      {pill ? <div aria-hidden className="h-20 lg:h-16" /> : null}
      <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-40 flex justify-center px-3 lg:bottom-6 print:hidden">
        {pill}
      </div>
      {open ? <OutboxPanel items={items} online={online} syncing={syncing} onClose={() => setOpen(false)} onSync={sync} /> : null}
    </>
  );
}

const PILL_TONES = {
  warning: "bg-warning-soft text-warning ring-warning/25",
  accent: "bg-accent-soft text-accent ring-accent/25",
  danger: "bg-danger-soft text-danger ring-danger/25",
  success: "bg-success-soft text-success ring-success/25",
} as const;

function Pill({ tone, icon, onClick, children }: { tone: keyof typeof PILL_TONES; icon: ReactNode; onClick?: () => void; children: ReactNode }) {
  const cls = cx(
    "animate-rise pointer-events-auto flex min-h-11 max-w-full items-center gap-2.5 rounded-[8px] px-4 py-2 text-left text-[0.84375rem] leading-tight shadow-raise ring-1 backdrop-blur",
    PILL_TONES[tone],
  );
  const body = (
    <>
      <span className="shrink-0">{icon}</span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">{children}</span>
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className={cx(cls, "hover:opacity-95 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]")}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function OutboxPanel({ items, online, syncing, onClose, onSync }: { items: OutboxItem[]; online: boolean; syncing: boolean; onClose: () => void; onSync: () => Promise<void> }) {
  const t = useTranslations("offline");
  const tc = useTranslations("common");
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);

  const waiting = items.some((i) => i.status === "pending" || i.status === "signin");

  return (
    <dialog
      ref={ref}
      aria-labelledby="outbox-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="m-auto w-[min(560px,calc(100vw-1.5rem))] max-w-none rounded-[12px] bg-surface p-0 text-text shadow-card backdrop:bg-black/40"
    >
      <div className="flex max-h-[min(80dvh,720px)] flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 id="outbox-title" className="text-[1.125rem] font-bold tracking-[-0.01em]">
              {t("panelTitle")}
            </h2>
            <p className="mt-1 text-pretty text-[0.8125rem] leading-relaxed text-text-2">{t("panelHint")}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={tc("close")} className="grid size-11 shrink-0 place-items-center rounded-[8px] bg-tile text-text-2 hover:text-text">
            <X aria-hidden className="size-5" />
          </button>
        </div>
        <div tabIndex={0} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]">
          {items.length === 0 ? <p className="py-6 text-center text-[0.875rem] text-text-2">{t("empty")}</p> : items.map((item) => <OutboxRow key={item.id} item={item} />)}
        </div>
        {waiting ? (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
            {!online ? <p className="mr-auto text-[0.8125rem] text-text-2">{t("willSend")}</p> : null}
            <button type="button" disabled={syncing} aria-busy={syncing} onClick={() => void onSync()} className={buttonClass("primary", "md")}>
              <CloudUpload aria-hidden className="size-4" />
              {t("sendNow")}
            </button>
          </div>
        ) : null}
      </div>
    </dialog>
  );
}

function OutboxRow({ item }: { item: OutboxItem }) {
  const t = useTranslations();
  const locale = useLocale();
  const [env, setEnv] = useState<Envelope | null>(null);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    let live = true;
    readItem(item)
      .then((e) => live && setEnv(e))
      .catch(() => live && setEnv(null));
    return () => {
      live = false;
    };
  }, [item]);

  const fields = env ? visibleFields(env) : [];
  const when = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(item.createdAt);
  const status =
    item.status === "pending"
      ? t("offline.statusPending")
      : item.status === "signin"
        ? t("offline.statusSignin")
        : item.status === "outdated"
          ? t("offline.outdated")
          : t((item.message ?? "errors.generic") as never, item.values as never);
  const bad = item.status === "outdated" || item.status === "rejected";

  return (
    <article className="rounded-[12px] bg-surface-2 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-[0.90625rem] font-semibold">{env?.label || t("offline.untitled")}</p>
          <p className="text-[0.78125rem] text-text-3">{t("offline.savedAt", { time: when })}</p>
        </div>
      </div>
      <p className={cx("mt-2 text-[0.8125rem] leading-snug", bad ? "text-danger" : "text-text-2")}>{status}</p>
      {fields.length ? (
        <details className="mt-2">
          <summary className="cursor-pointer text-[0.8125rem] font-medium text-accent">{t("offline.fields")}</summary>
          <dl className="mt-2 space-y-1.5 text-[0.8125rem]">
            {fields.slice(0, 40).map((f, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-2">
                <dt className="truncate text-text-3">{f.name}</dt>
                <dd className="whitespace-pre-wrap break-words">{f.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {bad ? (
          <button type="button" onClick={() => void retryItem(item)} className={buttonClass("secondary", "sm")}>
            <RotateCw aria-hidden className="size-4" />
            {t("offline.retry")}
          </button>
        ) : null}
        {confirming ? (
          <button type="button" onClick={() => void removeItem(item.id)} className={buttonClass("danger", "sm")}>
            <Trash2 aria-hidden className="size-4" />
            {t("offline.confirmDiscard")}
          </button>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} className={buttonClass("secondary", "sm")}>
            <Trash2 aria-hidden className="size-4" />
            {t("offline.discard")}
          </button>
        )}
      </div>
    </article>
  );
}
