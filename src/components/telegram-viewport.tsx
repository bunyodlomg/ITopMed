"use client";

import { useEffect } from "react";
import { inTelegram, onTelegramEvent, postEvent, telegramOnPhone } from "@/lib/telegram-webview";

type Insets = { top?: number; bottom?: number };
/**
 * Until Telegram reports its insets: the phone's status bar plus Telegram's
 * "Close" / menu row (about 46 px) in full screen, so the page never starts under them.
 */
const FULLSCREEN_GUESS = "calc(env(safe-area-inset-top, 0px) + 50px)";
const px = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 400 ? v : 0);

/**
 * Inside a Telegram Mini App on a phone: opens full screen (easier to read for
 * older patients), keeps a downward swipe from closing the page while
 * scrolling, and leaves room for Telegram's own buttons at the top
 * (--tg-top / --tg-bottom in globals.css): a safe guess at once, the exact
 * values as soon as Telegram sends them. Does nothing in a normal browser.
 */
export function TelegramViewport() {
  useEffect(() => {
    if (!inTelegram()) return;
    const root = document.documentElement;
    root.dataset.telegram = "";
    const safe: Required<Insets> = { top: 0, bottom: 0 };
    const content: Required<Insets> = { top: 0, bottom: 0 };
    const apply = () => {
      root.style.setProperty("--tg-top", `${safe.top + content.top}px`);
      root.style.setProperty("--tg-bottom", `${safe.bottom + content.bottom}px`);
    };
    const off = onTelegramEvent((type, data) => {
      const d = (data ?? {}) as Insets & { is_fullscreen?: boolean };
      if (type === "safe_area_changed") Object.assign(safe, { top: px(d.top), bottom: px(d.bottom) });
      else if (type === "content_safe_area_changed") Object.assign(content, { top: px(d.top), bottom: px(d.bottom) });
      else if (type === "fullscreen_failed" || (type === "fullscreen_changed" && d.is_fullscreen === false)) {
        // Not full screen after all: Telegram's own header sits above the page; ask for the real insets again.
        postEvent("web_app_request_safe_area");
        postEvent("web_app_request_content_safe_area");
      } else return;
      apply();
    });
    postEvent("web_app_ready");
    postEvent("web_app_expand");
    // The patient app is always light: Telegram's own header, background and home bar
    // match it, so the status bar and the "Close" row are dark on light, not lost on black.
    if (document.querySelector(".patient-app")) {
      const pa = getComputedStyle(root);
      const bg = pa.getPropertyValue("--pa-bg").trim() || "#f3f6fb";
      const card = pa.getPropertyValue("--pa-card").trim() || "#ffffff";
      postEvent("web_app_set_header_color", { color: bg });
      postEvent("web_app_set_background_color", { color: bg });
      postEvent("web_app_set_bottom_bar_color", { color: card });
    }
    if (telegramOnPhone()) {
      root.style.setProperty("--tg-top", FULLSCREEN_GUESS);
      postEvent("web_app_request_fullscreen");
      postEvent("web_app_setup_swipe_behavior", { allow_vertical_swipe: false });
    }
    postEvent("web_app_request_safe_area");
    postEvent("web_app_request_content_safe_area");
    return off;
  }, []);
  return null;
}
