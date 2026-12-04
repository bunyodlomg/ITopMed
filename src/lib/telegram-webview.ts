/**
 * Talking to the Telegram app around a Mini App without loading Telegram's
 * script (https://core.telegram.org/api/web-events): events go out through the
 * mobile/desktop proxy or, in Telegram Web, a postMessage to the parent frame;
 * answers come back through window.Telegram.WebView.receiveEvent or, in some
 * apps (iOS), window.TelegramGameProxy.receiveEvent / TelegramGameProxy_receiveEvent
 * (the same three hooks Telegram's own script installs), or a "message" event
 * (Telegram Web). Browser-only.
 */

/** Signed launch data of this Mini App session (kept for page reloads inside Telegram). */
export const TG_INIT_KEY = "itm_tg_init";
/** The Telegram app's platform ("android", "ios", "tdesktop", "weba", …) for this session. */
export const TG_PLATFORM_KEY = "itm_tg_platform";

type Proxy = { postEvent: (type: string, data: string) => void };
type WebView = { receiveEvent?: (type: string, data: unknown) => void };
type Receive = (type: string, data: unknown) => void;
type TgWindow = Window & {
  TelegramWebviewProxy?: Proxy;
  Telegram?: { WebView?: WebView };
  TelegramGameProxy?: { receiveEvent?: Receive };
  TelegramGameProxy_receiveEvent?: Receive;
};

export function postEvent(eventType: string, eventData: Record<string, unknown> = {}) {
  const w = window as TgWindow;
  if (w.TelegramWebviewProxy) w.TelegramWebviewProxy.postEvent(eventType, JSON.stringify(eventData));
  else if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType, eventData }), "https://web.telegram.org");
}

function readSession(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** True inside a Telegram Mini App session (opened from a bot button, also after moving to other pages). */
export function inTelegram(): boolean {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  if (hash.get("tgWebAppData")) {
    try {
      const platform = hash.get("tgWebAppPlatform");
      if (platform) sessionStorage.setItem(TG_PLATFORM_KEY, platform);
    } catch {
      /* storage blocked: this page still works */
    }
    return true;
  }
  return Boolean(readSession(TG_INIT_KEY));
}

/** Phones and tablets: full screen there; on a computer it would cover the whole monitor. */
export function telegramOnPhone(): boolean {
  const p = new URLSearchParams(window.location.hash.slice(1)).get("tgWebAppPlatform") ?? readSession(TG_PLATFORM_KEY) ?? "";
  return /^(android|ios)/.test(p);
}

/** Calls `handler` for every event the Telegram app sends to this page. Returns the unsubscribe function. */
export function onTelegramEvent(handler: (type: string, data: unknown) => void): () => void {
  const w = window as TgWindow;
  w.Telegram ??= {};
  w.Telegram.WebView ??= {};
  w.TelegramGameProxy ??= {};
  const view = w.Telegram.WebView;
  const game = w.TelegramGameProxy;
  const previous = { view: view.receiveEvent, game: game.receiveEvent, global: w.TelegramGameProxy_receiveEvent };
  // Telegram's data may come as an object or as a JSON string, depending on the app.
  const parse = (data: unknown) => {
    if (typeof data !== "string") return data;
    try {
      return JSON.parse(data) as unknown;
    } catch {
      return data;
    }
  };
  const chain = (prev?: Receive): Receive => (type, data) => {
    handler(type, parse(data));
    prev?.(type, data);
  };
  const receive = { view: chain(previous.view), game: chain(previous.game), global: chain(previous.global) };
  view.receiveEvent = receive.view;
  game.receiveEvent = receive.game;
  w.TelegramGameProxy_receiveEvent = receive.global;
  const fromWeb = (e: MessageEvent) => {
    if (e.origin !== "https://web.telegram.org" || typeof e.data !== "string") return;
    try {
      const m = JSON.parse(e.data) as { eventType?: unknown; eventData?: unknown };
      if (typeof m.eventType === "string") handler(m.eventType, m.eventData);
    } catch {
      /* not a Telegram event */
    }
  };
  window.addEventListener("message", fromWeb);
  return () => {
    if (view.receiveEvent === receive.view) view.receiveEvent = previous.view;
    if (game.receiveEvent === receive.game) game.receiveEvent = previous.game;
    if (w.TelegramGameProxy_receiveEvent === receive.global) w.TelegramGameProxy_receiveEvent = previous.global;
    window.removeEventListener("message", fromWeb);
  };
}
