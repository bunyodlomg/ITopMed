import "server-only";
import { createTranslator } from "use-intl/core";
import type { CheckInAnswer } from "@/generated/prisma/client";
import { READING_LIMITS, parseReadingText, type Reading } from "@/lib/bp";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/config";
import { recordAudit } from "../audit";
import { withAppContext } from "../db";
import { saveTelegramReading } from "../emr/readings";
import { telegramTransport } from "../env";
import { logger } from "../logger";
import { CHECKIN_CALLBACK, MED_RESUME_CALLBACK, MED_STOP_CALLBACK } from "../notifications/notifications";
import { api, botCall, clinicBotState, handleTelegramStart, linkChatByPhone, miniAppUrl, type TgMarkup, type TgReplyKeyboard } from "../notifications/telegram";
import { normalizePhone } from "../patients/patients";
import { openPortalWithTelegram, saveTelegramContact } from "../portal/auth";
import { rateLimit } from "../security/rate-limit";
import { ownContact } from "./central-bot";
import en from "../../../messages/en.json";
import ru from "../../../messages/ru.json";
import uzCyrl from "../../../messages/uz-Cyrl.json";
import uzLatn from "../../../messages/uz-Latn.json";

/**
 * Everything a clinic's bot receives from patients:
 *  - "/start": a greeting; an unknown chat is asked to share its phone, a
 *    linked one gets the always-visible "Menu" / "Address and phone" keyboard
 *    and the menu (portal, booking, visits, results, medicines, home readings,
 *    payments, the clinic's address and phone);
 *  - "/menu", "/contact", "/help" and the two keyboard buttons;
 *  - "/start <code>" links the chat to the patient (portal deep link);
 *  - a shared OWN contact: the phone Telegram verified. Every active patient
 *    card of this clinic with that phone gets the chat linked and its portal
 *    opened (no activation code: the clinic's decision);
 *  - from a linked chat: home blood pressure and pulse as text ("135/85 72");
 *    other text gets a reminder that the bot does not answer questions, and
 *    where to call;
 *  - button presses: the answer to "how are you feeling?" after a visit,
 *    stopping / resuming medicine reminders, the clinic's address and phone.
 * The bot never echoes values or names anything clinical; who the sender is
 * comes only from the linked chat id, never from the message text.
 * Language: the patient's card, else Russian when the Telegram app is in
 * Russian, else the clinic's default.
 */

export interface TgUpdate {
  update_id: number;
  message?: {
    chat: { id: number; type?: string };
    from?: { id?: number; is_bot?: boolean; language_code?: string };
    date?: number;
    text?: string;
    contact?: { phone_number?: string; user_id?: number };
  };
  callback_query?: {
    id: string;
    from?: { id?: number; is_bot?: boolean; language_code?: string };
    data?: string;
    message?: { message_id: number; chat: { id: number; type?: string } };
  };
}

type BotState = NonNullable<Awaited<ReturnType<typeof clinicBotState>>>;

const CATALOGS = { "uz-Latn": uzLatn, "uz-Cyrl": uzCyrl, ru, en } as const;
/** Callback data of the "Address and phone" button (no ids: the same for everyone). */
export const CONTACTS_CALLBACK = "contacts";
/** Portal pages the menu opens through the Mini App (see NEXT_PAGES in telegram-mini-app.tsx). */
type MenuPage = "book" | "appointments" | "results" | "medicines";

/**
 * The chat's language: the patient's card, else Russian when the Telegram app is in Russian, else the
 * clinic's. An English Telegram app is not taken as a wish for English: many patients here use it so.
 */
export function chatLocale(patientLocale: string | null | undefined, clinicLocale: string, telegramLanguage?: string): Locale {
  if (isLocale(patientLocale)) return patientLocale;
  const tg = typeof telegramLanguage === "string" ? telegramLanguage.toLowerCase() : "";
  if (tg.startsWith("ru")) return "ru";
  return isLocale(clinicLocale) ? clinicLocale : DEFAULT_LOCALE;
}

function botT(locale: string | null | undefined, fallback: string, telegramLanguage?: string) {
  const l = chatLocale(locale, fallback, telegramLanguage);
  return createTranslator({ locale: l, messages: CATALOGS[l], namespace: "telegramBot" });
}

/**
 * A press of the always-visible keyboard arrives as its text, in whichever
 * language it was shown (older labels too: keyboards stay on patients' phones).
 */
function keyboardButton(text: string): "menu" | "contacts" | "pressure" | null {
  for (const c of Object.values(CATALOGS)) {
    const b = c.telegramBot;
    if (text === b.kbMenu) return "menu";
    if (text === b.kbContacts || text === b.legacyButtons.contacts) return "contacts";
    if (text === b.kbPressure) return "pressure";
  }
  return null;
}

/** Callback data of "I don't know my pulse" in the step-by-step blood pressure. */
export const BP_SKIP_PULSE_CALLBACK = "bp:nopulse";
/** Callback data of the menu's "Send blood pressure". */
export const BP_START_CALLBACK = "bp:start";

/**
 * Step-by-step blood pressure for patients who find "135/85 72" hard to type:
 * the bot asks for the upper value, then the lower, then the pulse, one number
 * per message. Kept in this process for 10 minutes (one worker reads each bot,
 * so a restart only means asking again); never stored anywhere else.
 */
type BpDraft = { step: "upper" | "lower" | "pulse"; upper?: number; lower?: number; at: number };
const BP_TTL_MS = 10 * 60_000;
const bpDrafts = new Map<string, BpDraft>();
const bpKey = (tenantId: string, chatId: number | bigint) => `${tenantId}:${chatId}`;

function bpDraft(key: string): BpDraft | null {
  const d = bpDrafts.get(key);
  if (!d) return null;
  if (Date.now() - d.at > BP_TTL_MS) {
    bpDrafts.delete(key);
    return null;
  }
  return d;
}

function setBpDraft(key: string, d: Omit<BpDraft, "at">) {
  if (bpDrafts.size > 5_000) {
    for (const [k, v] of bpDrafts) if (Date.now() - v.at > BP_TTL_MS) bpDrafts.delete(k);
  }
  bpDrafts.set(key, { ...d, at: Date.now() });
}

/** One whole number in a message ("130", " 80 ", "72 ta"), or null. */
function singleNumber(text: string): number | null {
  const m = /^\D*?(\d{2,3})\D*$/.exec(text);
  return m ? Number(m[1]) : null;
}

/**
 * The clinic's address and phone (public information, shown to anyone who asks):
 * one block per branch that has them; a clinic with one branch, or whose branches
 * have none, falls back to the address and phone of its settings.
 */
export async function clinicContacts(tenantId: string): Promise<{ name: string | null; address: string | null; phone: string | null }[]> {
  const { tenant, branches } = await withAppContext({ tenantId }, async (tx) => ({
    tenant: await tx.tenant.findUnique({ where: { id: tenantId }, select: { address: true, contactPhone: true } }),
    branches: await tx.branch.findMany({ where: { tenantId, archivedAt: null }, orderBy: [{ isMain: "desc" }, { name: "asc" }], select: { name: true, address: true, phone: true }, take: 10 }),
  }));
  const clean = (v: string | null | undefined) => v?.trim() || null;
  const withData = branches.map((b) => ({ name: b.name, address: clean(b.address), phone: clean(b.phone) })).filter((b) => b.address || b.phone);
  if (branches.length > 1 && withData.length) return withData;
  const one = { name: null, address: withData[0]?.address ?? clean(tenant?.address), phone: withData[0]?.phone ?? clean(tenant?.contactPhone) };
  return one.address || one.phone ? [one] : [];
}

/**
 * Bot commands in Telegram's "/" menu, in each language Telegram can tell
 * apart (Uzbek Cyrillic shares "uz" with Latin). Never throws.
 */
export async function configureBotCommands(token: string): Promise<void> {
  const sets: [string | null, Locale][] = [[null, DEFAULT_LOCALE], ["uz", "uz-Latn"], ["ru", "ru"], ["en", "en"]];
  for (const [language, l] of sets) {
    const b = CATALOGS[l].telegramBot;
    await botCall(token, "setMyCommands", {
      commands: [
        { command: "menu", description: b.cmdMenu },
        { command: "contact", description: b.cmdContact },
        { command: "help", description: b.cmdHelp },
        { command: "start", description: b.cmdStart },
      ],
      ...(language ? { language_code: language } : {}),
    });
  }
}

/**
 * The patient behind an active link of this chat (null = not linked).
 * `shared` = the chat serves several patients (a family on one phone): then a
 * typed reading cannot be attributed and is refused.
 */
async function linkedPatient(tenantId: string, chatId: bigint) {
  return withAppContext({ tenantId }, async (tx) => {
    const links = await tx.telegramLink.findMany({ where: { tenantId, chatId, revokedAt: null }, orderBy: { linkedAt: "desc" }, select: { id: true, patientId: true, medRemindersOff: true }, take: 20 });
    const patients = links.length ? await tx.patient.findMany({ where: { id: { in: links.map((l) => l.patientId) }, status: "ACTIVE" }, select: { id: true, preferredLocale: true } }) : [];
    const link = links.find((l) => patients.some((p) => p.id === l.patientId));
    if (!link) return null;
    const p = patients.find((x) => x.id === link.patientId)!;
    return { linkId: link.id, patientId: link.patientId, locale: p.preferredLocale, medRemindersOff: link.medRemindersOff, shared: patients.length > 1 };
  });
}

const ANSWERS: Record<string, CheckInAnswer> = { B: "BETTER", S: "SAME", W: "WORSE" };

/** "How are you feeling?" answered: only from the patient's own linked chat, only once. */
export async function answerCheckIn(tenantId: string, checkInId: string, chatId: bigint, answer: CheckInAnswer): Promise<"saved" | "already" | "invalid"> {
  return withAppContext({ tenantId }, async (tx) => {
    const c = await tx.visitCheckIn.findFirst({ where: { id: checkInId, tenantId }, select: { id: true, patientId: true, answer: true } });
    if (!c) return "invalid";
    const link = await tx.telegramLink.findFirst({ where: { tenantId, patientId: c.patientId, chatId, revokedAt: null }, select: { id: true } });
    if (!link) return "invalid";
    if (c.answer) return "already";
    const r = await tx.visitCheckIn.updateMany({ where: { id: c.id, answer: null }, data: { answer, answeredAt: new Date() } });
    if (r.count !== 1) return "already";
    await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: "checkin.answered", entityType: "VisitCheckIn", entityId: c.id });
    return "saved";
  });
}

/** The patient stops (or resumes) medicine reminders in this chat; pending ones are dropped. */
export async function setMedicationReminders(tenantId: string, chatId: bigint, on: boolean): Promise<boolean> {
  return withAppContext({ tenantId }, async (tx) => {
    // Every patient this chat serves (a family on one phone shares the chat).
    const links = await tx.telegramLink.findMany({ where: { tenantId, chatId, revokedAt: null }, select: { id: true, patientId: true }, take: 20 });
    if (!links.length) return false;
    await tx.telegramLink.updateMany({ where: { id: { in: links.map((l) => l.id) } }, data: { medRemindersOff: !on } });
    if (!on) {
      await tx.notification.updateMany({ where: { tenantId, patientId: { in: links.map((l) => l.patientId) }, kind: "MEDICATION_REMINDER", status: "PENDING" }, data: { status: "SKIPPED", lastError: "opted_out" } });
    }
    for (const link of links) {
      await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: on ? "telegram.med_reminders_resumed" : "telegram.med_reminders_stopped", entityType: "TelegramLink", entityId: link.id });
    }
    return true;
  });
}

/**
 * Handles one update of the clinic's bot. Returns true when a chat got linked.
 * Replies go through botCall (the dev-outbox transport writes them to files).
 */
export async function handleBotUpdate(tenantId: string, u: TgUpdate, state: BotState): Promise<boolean> {
  const send = (chatId: number, text: string, markup?: TgMarkup | TgReplyKeyboard | { remove_keyboard: true }) =>
    botCall(state.token, "sendMessage", { chat_id: chatId, text, ...(markup ? { reply_markup: markup } : {}) });
  type T = ReturnType<typeof botT>;
  type Who = NonNullable<Awaited<ReturnType<typeof linkedPatient>>>;
  const app = (page?: MenuPage) => ({ url: page ? `${miniAppUrl(state.slug)}?next=${page}` : miniAppUrl(state.slug) });
  /**
   * The menu of a linked chat, one wide button per row (older patients read the
   * whole label and hit it easily): the pages used most, blood pressure step by
   * step, the clinic's phone; everything else is in the account (last row).
   */
  const menu = (t: T): TgMarkup => ({
    inline_keyboard: [
      [{ text: t("menuBook"), web_app: app("book") }],
      [{ text: t("menuAppointments"), web_app: app("appointments") }],
      [{ text: t("menuResults"), web_app: app("results") }],
      [{ text: t("menuMedicines"), web_app: app("medicines") }],
      [{ text: t("menuReadings"), callback_data: BP_START_CALLBACK }],
      [{ text: t("menuContacts"), callback_data: CONTACTS_CALLBACK }],
      [{ text: t("menuPortal"), web_app: app() }],
    ],
  });
  /** Always under the message field of a linked chat: the three things a patient does here, no scrolling needed. */
  const keyboard = (t: T, shared: boolean): TgReplyKeyboard => ({
    keyboard: [...(shared ? [] : [[{ text: t("kbPressure") }]]), [{ text: t("kbMenu") }, { text: t("kbContacts") }]],
    resize_keyboard: true,
    is_persistent: true,
    ...(shared ? {} : { input_field_placeholder: t("inputHint") }),
  });
  const askPhone = (t: T): TgReplyKeyboard => ({ keyboard: [[{ text: t("sharePhone"), request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
  /** A greeting that (re)sets the bottom keyboard, then the menu. */
  const greetLinked = async (chatId: number, t: T, intro: string, shared: boolean) => {
    await send(chatId, intro, keyboard(t, shared));
    await send(chatId, t("chooseSection"), menu(t));
  };
  const contactsText = async (t: T) => {
    const rows = await clinicContacts(tenantId);
    if (!rows.length) return t("contactsNone");
    const blocks = rows.map((b) => [b.name ? `🏥 ${b.name}` : null, b.address ? `📍 ${b.address}` : null, b.phone ? `📞 ${b.phone}` : null].filter(Boolean).join("\n"));
    return [t("contactsTitle", { clinic: state.name }), ...blocks].join("\n\n");
  };
  /** "Send blood pressure": asks for the upper value (a family chat uses the account, where the person is chosen). */
  const startBp = async (chatId: number, t: T, who: Who) => {
    if (who.shared) return send(chatId, t("readingFamily"), menu(t));
    setBpDraft(bpKey(tenantId, chatId), { step: "upper" });
    return send(chatId, t("bpAskUpper"));
  };
  const saveReading = async (chatId: number, t: T, who: Who, reading: Reading, sentAt: Date) => {
    bpDrafts.delete(bpKey(tenantId, chatId));
    const measuredAt = sentAt > new Date() || Date.now() - sentAt.getTime() > 7 * 86_400_000 ? new Date() : sentAt;
    const r = await saveTelegramReading(tenantId, who.patientId, reading, measuredAt);
    await send(chatId, r === "saved" ? `✅ ${t("readingSaved")}` : t("readingLimited"));
  };

  const cb = u.callback_query;
  if (cb) {
    const chat = cb.message?.chat;
    if (!chat || chat.type !== "private" || cb.from?.is_bot) return false;
    const chatId = BigInt(chat.id);
    const who = await linkedPatient(tenantId, chatId);
    const t = botT(who?.locale, state.locale, cb.from?.language_code);
    const data = cb.data ?? "";
    const ci = CHECKIN_CALLBACK.exec(data);
    let toast = "";
    if (data === CONTACTS_CALLBACK) {
      await send(chat.id, await contactsText(t));
    } else if (data === BP_START_CALLBACK && who) {
      await startBp(chat.id, t, who);
    } else if (data === BP_SKIP_PULSE_CALLBACK && who) {
      const d = bpDraft(bpKey(tenantId, chat.id));
      if (cb.message) await botCall(state.token, "editMessageReplyMarkup", { chat_id: chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
      if (d?.step === "pulse" && d.upper && d.lower) await saveReading(chat.id, t, who, { systolic: d.upper, diastolic: d.lower, pulse: null }, new Date());
    } else if (ci && who) {
      const r = await answerCheckIn(tenantId, ci[1]!, chatId, ANSWERS[ci[2]!]!);
      toast = r === "saved" ? t("checkInThanks") : r === "already" ? t("checkInAlready") : "";
      if (r !== "invalid" && cb.message) await botCall(state.token, "editMessageReplyMarkup", { chat_id: chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
      if (r === "saved") await send(chat.id, t("checkInThanks"));
    } else if ((data === MED_STOP_CALLBACK || data === MED_RESUME_CALLBACK) && who) {
      const on = data === MED_RESUME_CALLBACK;
      if (await setMedicationReminders(tenantId, chatId, on)) {
        toast = on ? t("remindersResumed") : t("remindersStopped");
        await send(chat.id, toast, on ? undefined : { inline_keyboard: [[{ text: t("resume"), callback_data: MED_RESUME_CALLBACK }]] });
      }
    }
    await botCall(state.token, "answerCallbackQuery", { callback_query_id: cb.id, ...(toast ? { text: toast } : {}) });
    return false;
  }

  const msg = u.message;
  if (!msg || msg.chat.type !== "private" || msg.from?.is_bot) return false;
  const lang = msg.from?.language_code;
  const text = msg.text?.trim() ?? "";
  const start = /^\/start\s+([a-z2-7]+)$/.exec(text);
  if (start) {
    const ok = await handleTelegramStart(tenantId, start[1]!, BigInt(msg.chat.id));
    const who = ok ? await linkedPatient(tenantId, BigInt(msg.chat.id)) : null;
    const t = botT(who?.locale, state.locale, lang);
    if (ok) await greetLinked(msg.chat.id, t, `✅ ${t("linked")}\n\n${t("readingHelp")}`, false);
    else await send(msg.chat.id, t("linkExpired"));
    return ok;
  }
  if (msg.contact) {
    // Shared from the chat keyboard or asked for by the Mini App: only the sender's OWN contact counts.
    const own = ownContact(u);
    const phone = own ? normalizePhone(own.phone) : null;
    const saved = own && phone ? await saveTelegramContact(own.tgId, own.phone) : false;
    if (!own || !phone || !saved) {
      const t = botT(null, state.locale, lang);
      await send(msg.chat.id, t("phoneNotOwn"), askPhone(t));
      return false;
    }
    const linkedCount = await linkChatByPhone(tenantId, phone, BigInt(msg.chat.id));
    await openPortalWithTelegram(own.tgId, tenantId);
    const who = linkedCount ? await linkedPatient(tenantId, BigInt(msg.chat.id)) : null;
    const t = botT(who?.locale, state.locale, lang);
    if (!linkedCount) {
      await send(msg.chat.id, t("phoneUnknown", { clinic: state.name }), { remove_keyboard: true });
      return false;
    }
    await greetLinked(msg.chat.id, t, `✅ ${t("phoneLinked", { clinic: state.name, count: linkedCount })}`, Boolean(who?.shared));
    return true;
  }

  const command = /^\/(start|menu|help|contact)(?:@\w+)?$/i.exec(text)?.[1]?.toLowerCase() ?? keyboardButton(text);
  if (command) {
    // Any button or command ends a half-typed blood pressure.
    bpDrafts.delete(bpKey(tenantId, msg.chat.id));
    const who = await linkedPatient(tenantId, BigInt(msg.chat.id));
    const t = botT(who?.locale, state.locale, lang);
    if (command === "contact" || command === "contacts") {
      await send(msg.chat.id, await contactsText(t));
    } else if (!who) {
      await send(msg.chat.id, t("welcome", { clinic: state.name }), askPhone(t));
    } else if (command === "pressure") {
      await startBp(msg.chat.id, t, who);
    } else if (command === "start") {
      await greetLinked(msg.chat.id, t, `${t("welcomeBack", { clinic: state.name })}\n\n${t(who.shared ? "readingFamily" : "readingHelp")}`, who.shared);
    } else if (command === "help") {
      await send(msg.chat.id, t("help"), menu(t));
    } else {
      await send(msg.chat.id, t("chooseSection"), menu(t));
    }
    return false;
  }

  // Free text from a linked chat: a home blood pressure reading (whole or step by step), or a hint.
  const who = await linkedPatient(tenantId, BigInt(msg.chat.id));
  if (!text) return false;
  if (!who) {
    // An unknown chat writing anything: how to start (at most twice in a few minutes).
    if (await rateLimit(`tgstart:${tenantId}:${msg.chat.id}`, 2, 10 * 60_000)) {
      const t = botT(null, state.locale, lang);
      await send(msg.chat.id, t("welcome", { clinic: state.name }), askPhone(t));
    }
    return false;
  }
  const t = botT(who.locale, state.locale, lang);
  if (who.shared) {
    // Several patients share this chat: a typed reading could land on the wrong card.
    if (await rateLimit(`tghint:${who.linkId}`, 3, 10 * 60_000)) await send(msg.chat.id, t("readingFamily"), menu(t));
    return false;
  }
  const sentAt = msg.date ? new Date(msg.date * 1000) : new Date();
  const reading = parseReadingText(text);
  if (reading) {
    await saveReading(msg.chat.id, t, who, reading, sentAt);
    return false;
  }
  const key = bpKey(tenantId, msg.chat.id);
  const draft = bpDraft(key);
  if (draft) {
    const n = singleNumber(text);
    const [limits, example] = draft.step === "upper" ? [READING_LIMITS.systolic, 130] : draft.step === "lower" ? [READING_LIMITS.diastolic, 80] : [READING_LIMITS.pulse, 72];
    if (n === null || n < limits[0] || n > limits[1]) {
      setBpDraft(key, draft);
      await send(msg.chat.id, t("bpNumberOnly", { example }));
    } else if (draft.step === "upper") {
      setBpDraft(key, { step: "lower", upper: n });
      await send(msg.chat.id, t("bpAskLower"));
    } else if (draft.step === "lower") {
      if (n >= draft.upper!) {
        setBpDraft(key, { step: "upper" });
        await send(msg.chat.id, `${t("bpLowerHigher")}\n\n${t("bpAskUpper")}`);
      } else {
        setBpDraft(key, { step: "pulse", upper: draft.upper, lower: n });
        await send(msg.chat.id, t("bpAskPulse"), { inline_keyboard: [[{ text: t("bpSkipPulse"), callback_data: BP_SKIP_PULSE_CALLBACK }]] });
      }
    } else {
      await saveReading(msg.chat.id, t, who, { systolic: draft.upper!, diastolic: draft.lower!, pulse: n }, sentAt);
    }
    return false;
  }
  // A hint at most every few minutes, so a chatty patient is not flooded. Digits = a
  // mistyped reading (show how to send it); words = a question the bot cannot answer.
  if (await rateLimit(`tghint:${who.linkId}`, 3, 10 * 60_000)) {
    if (/\d/.test(text)) await send(msg.chat.id, t("readingHelp"));
    else await send(msg.chat.id, t("notUnderstood"), menu(t));
  }
  return false;
}

/** Bots whose command list this process has set (once per start, so existing bots get the new commands). */
const commandsSet = new Set<string>();

/**
 * Reads new updates of the clinic's bot (API transport) and handles each.
 * Safe every pass: the offset moves past what was handled. With `waitSeconds`,
 * Telegram holds the request open until a message arrives (long polling), so a
 * patient's tap is answered at once. Returns how many chats got linked, or null
 * when there is no bot to read (none connected, local-only, or Telegram failed).
 */
export async function pollTelegram(tenantId: string, opts: { waitSeconds?: number; signal?: AbortSignal } = {}): Promise<number | null> {
  if (telegramTransport() !== "api") return null;
  const state = await clinicBotState(tenantId);
  if (!state) return null;
  if (!commandsSet.has(tenantId)) {
    commandsSet.add(tenantId);
    await configureBotCommands(state.token);
  }
  const wait = Math.max(0, Math.min(50, opts.waitSeconds ?? 0));
  let updates: TgUpdate[];
  try {
    updates = await api(state.token, "getUpdates", { offset: Number(state.offset), timeout: wait, allowed_updates: ["message", "callback_query"] }, { timeoutMs: (wait + 10) * 1000, signal: opts.signal });
  } catch {
    if (!opts.signal?.aborted) logger.warn("telegram.poll_failed", {});
    return null;
  }
  let linked = 0;
  for (const u of updates) {
    try {
      if (await handleBotUpdate(tenantId, u, state)) linked++;
    } catch (e) {
      logger.warn("telegram.update_failed", { error: e instanceof Error ? e.name : "unknown" });
    }
  }
  if (updates.length) {
    const next = BigInt(updates[updates.length - 1]!.update_id + 1);
    await withAppContext({ tenantId }, (tx) => tx.telegramBot.updateMany({ where: { tenantId }, data: { updateOffset: next } }));
  }
  return linked;
}

/** Waits `ms`, or less when the signal is aborted. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
  });
}

/**
 * Keeps one clinic's bot answering without delay (the worker runs one per
 * clinic): long polls back to back; with no bot to read it looks again every
 * 30 s, so a bot connected in the console starts answering within that time.
 */
export async function runTelegramLoop(tenantId: string, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const r = await pollTelegram(tenantId, { waitSeconds: 25, signal }).catch(() => null);
    if (r === null) await pause(30_000, signal);
  }
}
