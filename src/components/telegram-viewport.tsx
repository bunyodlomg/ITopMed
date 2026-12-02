"use client";

import { useEffect } from "react";
import { inTelegram, onTelegramEvent, postEvent, telegramOnPhone } from "@/lib/telegram-webview";

type Insets = { top?: number; bottom?: number };
const px = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 400 ? v : 0);

/**
 * Inside a Telegram Mini App on a phone: opens full screen (easier to read for
 * older patients), keeps a downward swipe from closing the page while
 * scrolling, and leaves room for Telegram's own buttons at the top
 * (--tg-top / --tg-bottom in globals.css). Does nothing in a normal browser.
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
      const d = (data ?? {}) as Insets;
      if (type === "safe_area_changed") Object.assign(safe, { top: px(d.top), bottom: px(d.bottom) });
      else if (type === "content_safe_area_changed") Object.assign(content, { top: px(d.top), bottom: px(d.bottom) });
      else return;
      apply();
    });
    postEvent("web_app_ready");
    postEvent("web_app_expand");
    if (telegramOnPhone()) {
      postEvent("web_app_request_fullscreen");
      postEvent("web_app_setup_swipe_behavior", { allow_vertical_swipe: false });
    }
    postEvent("web_app_request_safe_area");
    postEvent("web_app_request_content_safe_area");
    return off;
  }, []);
  return null;
}
