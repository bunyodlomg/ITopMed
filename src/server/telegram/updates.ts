import "server-only";
import { createTranslator } from "use-intl/core";
import type { CheckInAnswer } from "@/generated/prisma/client";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/config";
import { recordAudit } from "../audit";
import { withAppContext } from "../db";
import { telegramTransport } from "../env";
import { DIAGNOSTIC_FILE_MAX_BYTES } from "@/lib/diagnostics";
import { DomainError } from "../errors";
import { logger } from "../logger";
import { storePatientFile } from "../patients/files";
import { roundUp5 } from "@/lib/queue-eta";
import { CHECKIN_CALLBACK, MED_RESUME_CALLBACK, MED_STOP_CALLBACK, VISIT_CALLBACK } from "../notifications/notifications";
import { api, botCall, clinicBotState, downloadBotFile, handleTelegramStart, linkChatByPhone, miniAppUrl, telegramFailure, type TgMarkup, type TgReplyKeyboard } from "../notifications/telegram";
import { normalizePhone } from "../patients/patients";
import { openPortalWithTelegram, saveTelegramContact } from "../portal/auth";
import { rateLimit } from "../security/rate-limit";
import { ownContact } from "./central-bot";
import { cancelVisit, chatVisits, confirmVisit, setChatLanguage, type ChatVisit } from "./visits";
import en from "../../../messages/en.json";
import ru from "../../../messages/ru.json";
import uzCyrl from "../../../messages/uz-Cyrl.json";
import uzLatn from "../../../messages/uz-Latn.json";

/**
 * Everything a clinic's bot receives from patients:
 *  - "/start": a greeting; an unknown chat is asked to share its phone, a
 *    linked one gets the always-visible "Menu" / "Address and phone" keyboard
 *    and the menu (portal, booking, visits, results, medicines, the clinic's
 *    address and phone);
 *  - "/menu", "/contact", "/help" and the two keyboard buttons;
 *  - "/start <code>" links the chat to the patient (portal deep link);
 *  - a shared OWN contact: the phone Telegram verified. Every active patient
 *    card of this clinic with that phone gets the chat linked and its portal
 *    opened (no activation code: the clinic's decision);
 *  - text from a linked chat gets a reminder that the bot does not answer
 *    questions, and where to call (patients no longer send blood pressure here;
 *    the old "send blood pressure" button still on their phones brings the
 *    current keyboard);
 *  - a photo or PDF from a linked chat: kept in the patient's card for the doctor
 *    (a family sharing the chat is asked whose it is);
 *  - "My visits": the coming visits and, at the clinic, the place in the queue, with
 *    "I will come" / "I cannot come" (asks first); the same buttons come with the reminder;
 *  - the language of the messages, kept in the patient's card;
 *  - button presses: the answer to "how are you feeling?" after a visit,
 *    stopping / resuming medicine reminders, the clinic's address and phone.
 * The bot never echoes values or names anything clinical; who the sender is
 * comes only from the linked chat id, never from the message text.
 * Language: the patient's card, else Russian when the Telegram app is in
 * Russian, else the clinic's default.
 */

interface TgPhoto {
  file_id: string;
  file_size?: number;
  width?: number;
}
interface TgDocument {
  file_id: string;
  file_size?: number;
  file_name?: string;
}
interface TgFileMessage {
  caption?: string;
  photo?: TgPhoto[];
  document?: TgDocument;
}

/** "Whose result is it?": the file is the message the question answers to. */
const FILE_FOR_CALLBACK = /^pf:([0-9a-f-]{36})$/;

export interface TgUpdate {
  update_id: number;
  message?: {
    message_id?: number;
    chat: { id: number; type?: string };
    from?: { id?: number; is_bot?: boolean; language_code?: string };
    date?: number;
    text?: string;
    caption?: string;
    media_group_id?: string;
    photo?: TgPhoto[];
    document?: TgDocument;
    contact?: { phone_number?: string; user_id?: number };
  };
  callback_query?: {
    id: string;
    from?: { id?: number; is_bot?: boolean; language_code?: string };
    data?: string;
    message?: { message_id: number; chat: { id: number; type?: string }; reply_to_message?: TgFileMessage };
  };
}

type BotState = NonNullable<Awaited<ReturnType<typeof clinicBotState>>>;

const CATALOGS = { "uz-Latn": uzLatn, "uz-Cyrl": uzCyrl, ru, en } as const;
/** Callback data of the "Address and phone" button (no ids: the same for everyone). */
export const CONTACTS_CALLBACK = "contacts";
/** "My visits" answered in the chat itself. */
export const VISITS_CALLBACK = "visits";
export const LANGUAGE_CALLBACK = "lang";
const LANGUAGES: [Locale, string][] = [["uz-Latn", "Oʻzbekcha"], ["uz-Cyrl", "Ўзбекча"], ["ru", "Русский"], ["en", "English"]];
/** Portal pages the menu opens through the Mini App (see NEXT_PAGES in telegram-mini-app.tsx). */
type MenuPage = "book" | "results" | "medicines";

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
 * "legacy" = a button that is gone (blood pressure): the chat gets the current keyboard.
 */
function keyboardButton(text: string): "menu" | "contacts" | "legacy" | null {
  for (const c of Object.values(CATALOGS)) {
    const b = c.telegramBot;
    if (text === b.kbMenu) return "menu";
    if (text === b.kbContacts || text === b.legacyButtons.contacts) return "contacts";
    if (text === b.legacyButtons.pressure) return "legacy";
  }
  return null;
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
        { command: "visits", description: b.cmdVisits },
        { command: "contact", description: b.cmdContact },
        { command: "language", description: b.cmdLanguage },
        { command: "help", description: b.cmdHelp },
        { command: "start", description: b.cmdStart },
      ],
      ...(language ? { language_code: language } : {}),
    });
  }
}

/**
 * The patient behind an active link of this chat (null = not linked); a family
 * on one phone shares the chat, and its latest active link speaks for it.
 */
async function linkedPatient(tenantId: string, chatId: bigint) {
  return withAppContext({ tenantId }, async (tx) => {
    const links = await tx.telegramLink.findMany({ where: { tenantId, chatId, revokedAt: null }, orderBy: { linkedAt: "desc" }, select: { id: true, patientId: true, medRemindersOff: true }, take: 20 });
    const patients = links.length ? await tx.patient.findMany({ where: { id: { in: links.map((l) => l.patientId) }, status: "ACTIVE" }, select: { id: true, preferredLocale: true } }) : [];
    const link = links.find((l) => patients.some((p) => p.id === l.patientId));
    if (!link) return null;
    const p = patients.find((x) => x.id === link.patientId)!;
    return { linkId: link.id, patientId: link.patientId, locale: p.preferredLocale, medRemindersOff: link.medRemindersOff };
  });
}

/** Everyone this chat speaks for (a family on one phone), oldest card first. */
async function chatPatients(tenantId: string, chatId: bigint) {
  return withAppContext({ tenantId }, async (tx) => {
    const links = await tx.telegramLink.findMany({ where: { tenantId, chatId, revokedAt: null }, select: { patientId: true }, take: 20 });
    return links.length ? tx.patient.findMany({ where: { id: { in: links.map((l) => l.patientId) }, status: "ACTIVE" }, orderBy: { createdAt: "asc" }, select: { id: true, firstName: true, birthDate: true } }) : [];
  });
}

/** The file of a message: a photo in its largest size that fits, or a document. */
function sentFile(m: TgFileMessage | undefined): { id: string; name: string } | null {
  if (m?.document) return { id: m.document.file_id, name: m.document.file_name ?? "file" };
  const photo = [...(m?.photo ?? [])].sort((a, b) => (b.width ?? 0) - (a.width ?? 0)).find((p) => (p.file_size ?? 0) <= DIAGNOSTIC_FILE_MAX_BYTES);
  return photo ? { id: photo.file_id, name: "photo.jpg" } : null;
}

/** Keeps what the patient sent in their card. The bot answers with the fact only, never with the content. */
async function keepPatientFile(tenantId: string, token: string, chatId: bigint, patientId: string, m: TgFileMessage): Promise<"saved" | "wrongType" | "failed" | "tooMany"> {
  const file = sentFile(m);
  if (!file) return "failed";
  if (!(await rateLimit(`tgfile:${tenantId}:${chatId}`, 40, 60 * 60_000))) return "tooMany";
  const bytes = await downloadBotFile(token, file.id, DIAGNOSTIC_FILE_MAX_BYTES);
  if (!bytes) return "failed";
  try {
    await withAppContext({ tenantId }, async (tx) => {
      // Asked again inside the transaction: the link may have been taken off meanwhile.
      const link = await tx.telegramLink.findFirst({ where: { tenantId, chatId, patientId, revokedAt: null }, select: { id: true } });
      if (!link) throw new DomainError("errors.notFound");
      const r = await storePatientFile(tx, { tenantId, patientId, kind: "LAB", title: m.caption ?? "", name: file.name, bytes, source: "TELEGRAM", uploadedById: null });
      if (!r.duplicate) await recordAudit(tx, { tenantId, actorType: "SYSTEM", action: "patient.file_received", entityType: "Patient", entityId: patientId, metadata: { fileId: r.id, mime: r.mime, sizeBytes: bytes.length } });
    });
    return "saved";
  } catch (e) {
    if (e instanceof DomainError) return e.code === "errors.fileType" ? "wrongType" : e.code === "errors.tooManyFiles" ? "tooMany" : "failed";
    throw e;
  }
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
  const app = (page?: MenuPage) => ({ url: page ? `${miniAppUrl(state.slug)}?next=${page}` : miniAppUrl(state.slug) });
  /**
   * The menu of a linked chat, one wide button per row (older patients read the
   * whole label and hit it easily): the pages used most, the clinic's phone;
   * everything else is in the account (last row).
   */
  const menu = (t: T): TgMarkup => ({
    inline_keyboard: [
      [{ text: t("menuBook"), web_app: app("book") }],
      [{ text: t("menuAppointments"), callback_data: VISITS_CALLBACK }],
      [{ text: t("menuResults"), web_app: app("results") }],
      [{ text: t("menuMedicines"), web_app: app("medicines") }],
      [{ text: t("menuContacts"), callback_data: CONTACTS_CALLBACK }],
      [{ text: t("menuPortal"), web_app: app() }],
      [{ text: t("menuLanguage"), callback_data: LANGUAGE_CALLBACK }],
    ],
  });
  /** Always under the message field of a linked chat: the menu and the clinic's phone, no scrolling needed. */
  const keyboard = (t: T): TgReplyKeyboard => ({
    keyboard: [[{ text: t("kbMenu") }, { text: t("kbContacts") }]],
    resize_keyboard: true,
    is_persistent: true,
  });
  const askPhone = (t: T): TgReplyKeyboard => ({ keyboard: [[{ text: t("sharePhone"), request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
  /** A greeting that (re)sets the bottom keyboard, then the menu. */
  const greetLinked = async (chatId: number, t: T, intro: string) => {
    await send(chatId, intro, keyboard(t));
    await send(chatId, t("chooseSection"), menu(t));
  };
  const contactsText = async (t: T) => {
    const rows = await clinicContacts(tenantId);
    if (!rows.length) return t("contactsNone");
    const blocks = rows.map((b) => [b.name ? `🏥 ${b.name}` : null, b.address ? `📍 ${b.address}` : null, b.phone ? `📞 ${b.phone}` : null].filter(Boolean).join("\n"));
    return [t("contactsTitle", { clinic: state.name }), ...blocks].join("\n\n");
  };

  const localeOf = (who: { locale: string | null } | null, lang?: string) => chatLocale(who?.locale, state.locale, lang);
  /** One message per visit, so each carries its own buttons. */
  const sendVisits = async (chatId: number, t: T, locale: Locale) => {
    const { timeZone, visits } = await chatVisits(tenantId, BigInt(chatId));
    if (!visits.length) return void (await send(chatId, t("visitsNone"), { inline_keyboard: [[{ text: t("menuBook"), web_app: app("book") }]] }));
    const clock = (d: Date) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(d);
    const line = (v: ChatVisit) => {
      if (v.status === "IN_PROGRESS" || (v.status === "CHECKED_IN" && v.called)) return t("visitNow");
      if (v.status === "CHECKED_IN") return v.eta ? (v.eta.ahead ? t("visitQueue", { number: v.queueNumber ?? "—", ahead: v.eta.ahead, time: clock(roundUp5(v.eta.at)) }) : t("visitNext")) : t("visitWaiting");
      return v.confirmed ? t("visitConfirmed") : null;
    };
    for (const v of visits) {
      const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone }).format(v.startsAt);
      const text = [v.who ? `👤 ${v.who}` : null, `🗓 ${t("visitAt", { date, time: clock(v.startsAt) })}`, `🏥 ${v.branch}`, line(v)].filter(Boolean).join("\n");
      const rows: TgMarkup["inline_keyboard"] = [];
      if (v.status === "BOOKED" && !v.confirmed) rows.push([{ text: t("visitCome"), callback_data: `vc:${v.id}` }]);
      if (v.canCancel) rows.push([{ text: t("visitCannot"), callback_data: `vx:${v.id}` }]);
      if (v.status === "CHECKED_IN") rows.push([{ text: t("visitRefresh"), callback_data: VISITS_CALLBACK }]);
      await send(chatId, text, rows.length ? { inline_keyboard: rows } : undefined);
    }
  };
  const languages: TgMarkup = { inline_keyboard: LANGUAGES.map(([l, name]) => [{ text: name, callback_data: `lang:${l}` }]) };

  const fileReply = { saved: "fileSaved", wrongType: "fileWrongType", failed: "fileFailed", tooMany: "fileTooMany" } as const;

  const cb = u.callback_query;
  if (cb) {
    const chat = cb.message?.chat;
    if (!chat || chat.type !== "private" || cb.from?.is_bot) return false;
    const chatId = BigInt(chat.id);
    const who = await linkedPatient(tenantId, chatId);
    const t = botT(who?.locale, state.locale, cb.from?.language_code);
    const data = cb.data ?? "";
    const ci = CHECKIN_CALLBACK.exec(data);
    const visit = VISIT_CALLBACK.exec(data);
    /** The buttons of an answered question go, so it cannot be answered twice. */
    const dropButtons = async () => {
      if (cb.message) await botCall(state.token, "editMessageReplyMarkup", { chat_id: chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
    };
    const forWhom = FILE_FOR_CALLBACK.exec(data)?.[1];
    let toast = "";
    if (data === CONTACTS_CALLBACK) {
      await send(chat.id, await contactsText(t));
    } else if (data === VISITS_CALLBACK && who) {
      await sendVisits(chat.id, t, localeOf(who, cb.from?.language_code));
    } else if (data === LANGUAGE_CALLBACK && who) {
      await send(chat.id, t("languageAsk"), languages);
    } else if (data.startsWith("lang:") && who) {
      const l = await setChatLanguage(tenantId, chatId, data.slice(5));
      if (l) {
        await dropButtons();
        const nt = botT(l, state.locale);
        await greetLinked(chat.id, nt, `✅ ${nt("languageSet")}`);
      }
    } else if (visit && who) {
      const [, what, id] = visit as unknown as [string, string, string];
      if (what === "vc") {
        const r = await confirmVisit(tenantId, chatId, id);
        await dropButtons();
        await send(chat.id, t(r === "saved" ? "visitThanks" : "visitGone"));
      } else if (what === "vx") {
        // One stray tap cancels nothing.
        await send(chat.id, t("visitCancelAsk"), { inline_keyboard: [[{ text: t("visitCancelYes"), callback_data: `vy:${id}` }], [{ text: t("visitCome"), callback_data: `vc:${id}` }]] });
      } else {
        const r = await cancelVisit(tenantId, chatId, id);
        await dropButtons();
        if (r === "cancelled") await send(chat.id, t("visitCancelled"), { inline_keyboard: [[{ text: t("menuBook"), web_app: app("book") }]] });
        else if (r === "tooLate") await send(chat.id, `${t("visitTooLate")}\n\n${await contactsText(t)}`);
        else await send(chat.id, t("visitGone"));
      }
    } else if (forWhom && who) {
      const asked = cb.message?.reply_to_message;
      const r = asked ? await keepPatientFile(tenantId, state.token, chatId, forWhom, asked) : "failed";
      if (cb.message && r === "saved") await botCall(state.token, "editMessageReplyMarkup", { chat_id: chat.id, message_id: cb.message.message_id, reply_markup: { inline_keyboard: [] } });
      await send(chat.id, t(fileReply[r]));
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
    if (ok) await greetLinked(msg.chat.id, t, `✅ ${t("linked")}`);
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
    await greetLinked(msg.chat.id, t, `✅ ${t("phoneLinked", { clinic: state.name, count: linkedCount })}`);
    return true;
  }

  const command = /^\/(start|menu|help|contact|visits|language)(?:@\w+)?$/i.exec(text)?.[1]?.toLowerCase() ?? keyboardButton(text);
  if (command) {
    const who = await linkedPatient(tenantId, BigInt(msg.chat.id));
    const t = botT(who?.locale, state.locale, lang);
    if (command === "contact" || command === "contacts") {
      await send(msg.chat.id, await contactsText(t));
    } else if (!who) {
      await send(msg.chat.id, t("welcome", { clinic: state.name }), askPhone(t));
    } else if (command === "start" || command === "legacy") {
      await greetLinked(msg.chat.id, t, t("welcomeBack", { clinic: state.name }));
    } else if (command === "visits") {
      await sendVisits(msg.chat.id, t, localeOf(who, lang));
    } else if (command === "language") {
      await send(msg.chat.id, t("languageAsk"), languages);
    } else if (command === "help") {
      await send(msg.chat.id, t("help"), menu(t));
    } else {
      await send(msg.chat.id, t("chooseSection"), menu(t));
    }
    return false;
  }

  const who = await linkedPatient(tenantId, BigInt(msg.chat.id));
  if ((msg.photo?.length || msg.document) && who) {
    const t = botT(who.locale, state.locale, lang);
    const family = await chatPatients(tenantId, BigInt(msg.chat.id));
    if (family.length > 1 && msg.message_id) {
      // A family shares the chat: a result must never land in the wrong card, so the sender says whose it is.
      await botCall(state.token, "sendMessage", {
        chat_id: msg.chat.id,
        text: t("fileWhose"),
        reply_parameters: { message_id: msg.message_id },
        reply_markup: { inline_keyboard: family.slice(0, 10).map((p) => [{ text: `${p.firstName} (${p.birthDate.getUTCFullYear()})`, callback_data: `pf:${p.id}` }]) },
      });
      return false;
    }
    const r = await keepPatientFile(tenantId, state.token, BigInt(msg.chat.id), family[0]?.id ?? who.patientId, msg);
    // An album is several messages: one answer is enough.
    if (r !== "saved" || !msg.media_group_id || (await rateLimit(`tgalbum:${tenantId}:${msg.media_group_id}`, 1, 10 * 60_000))) await send(msg.chat.id, t(fileReply[r]));
    return false;
  }
  // Free text: the bot does not answer questions; it says where to call.
  if (!text && !msg.photo?.length && !msg.document) return false;
  if (!who) {
    // An unknown chat writing anything: how to start (at most twice in a few minutes).
    if (await rateLimit(`tgstart:${tenantId}:${msg.chat.id}`, 2, 10 * 60_000)) {
      const t = botT(null, state.locale, lang);
      await send(msg.chat.id, t("welcome", { clinic: state.name }), askPhone(t));
    }
    return false;
  }
  // At most a few times in ten minutes, so a chatty patient is not flooded.
  if (await rateLimit(`tghint:${who.linkId}`, 3, 10 * 60_000)) {
    const t = botT(who.locale, state.locale, lang);
    await send(msg.chat.id, t("notUnderstood"), menu(t));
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
  } catch (e) {
    // 401: the bot's token was revoked - connect the bot again in the console with a new one.
    if (!opts.signal?.aborted) logger.warn("telegram.poll_failed", { tenantId, reason: telegramFailure(e) });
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
