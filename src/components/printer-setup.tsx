"use client";

import { Download, Printer, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { PRINT_AGENT_VERSION, agentConnected, agentStatus, pairAgent, printErrorKey, rememberAgent, saveAgentSettings, sendToAgent, withDetail, type AgentSettings, type AgentStatus, type PaperKind } from "@/lib/print-agent";
import { Alert, Badge, Button, Card, CardBody, CardHeader, buttonClass } from "./ui/primitives";

const field = "block w-full min-w-0 rounded-[var(--radius-control)] border border-border-strong bg-surface-2 px-3 py-2.5 text-[0.9375rem] text-text focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/** Printers page: connect this computer's "ITop Med Printer" program, choose its printers, print a test. */
export function PrinterSetup({ clinic, downloadUrl }: { clinic: string; downloadUrl: string }) {
  const t = useTranslations("printers");
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [form, setForm] = useState<AgentSettings | null>(null);
  const [busy, setBusy] = useState<"connect" | "save" | PaperKind | null>(null);
  const [note, setNote] = useState<{ tone: "success" | "warning" | "danger"; text: string } | null>(null);

  const show = (s: AgentStatus) => {
    setStatus(s);
    setForm({ receiptPrinter: s.receiptPrinter ?? "", receiptPaper: s.receiptPaper ?? "80", cut: s.cut ?? true, sheetPrinter: s.sheetPrinter ?? "" });
  };
  // Already connected earlier: show the printers at once. Otherwise nothing is asked until the button is pressed.
  useEffect(() => {
    if (!agentConnected()) return;
    let gone = false;
    void agentStatus(10_000).then((s) => {
      if (gone) return;
      if (s?.allowed) show(s);
      else setNote({ tone: "warning", text: t("notRunning") });
    });
    return () => {
      gone = true;
    };
  }, [t]);

  const connect = async () => {
    setBusy("connect");
    setNote(null);
    // Long: the browser (and then Windows) may be asking the user for permission.
    let s = await agentStatus(60_000);
    if (s && !s.allowed) s = await pairAgent();
    if (s?.allowed) {
      rememberAgent(true);
      show(s);
      setNote({ tone: "success", text: t("connected") });
    } else setNote({ tone: "danger", text: t(s ? "refused" : "notFound") });
    setBusy(null);
  };

  const save = async (): Promise<boolean> => {
    if (!form) return false;
    const r = await saveAgentSettings(form);
    if ("error" in r) {
      setNote({ tone: "danger", text: withDetail(t(printErrorKey(r.error)), r.detail) });
      return false;
    }
    show(r);
    return true;
  };

  const printSample = async (kind: PaperKind) => {
    setBusy(kind);
    setNote(null);
    if (await save()) {
      const row = (a: string, b: string) => `<p style="display:flex;justify-content:space-between;margin:4px 0"><span>${a}</span><b>${b}</b></p>`;
      const page = kind === "sheet" ? "<style>@page{size:A4;margin:11mm 13mm 12mm}</style>" : "";
      const r = await sendToAgent(
        kind,
        `<html>${page}<body><main style="font:13px Arial,sans-serif"><h1 style="font-size:18px;text-align:center;margin:4px 0">${esc(clinic)}</h1><p style="text-align:center;margin:4px 0">${esc(t("testTitle"))}</p><hr style="border:0;border-top:1px dashed #000">${row("O‘zbekcha", "g‘o‘sht, shifokor")}${row("Ўзбекча", "қабул, ғўза, ҳақ")}${row("Русский", "приём, объём")}${row("12 345 000", "≈ 14:35 ✓")}<hr style="border:0;border-top:1px dashed #000"><p style="text-align:center;margin:4px 0">${esc(t("testNote"))}</p></main></body></html>`,
      );
      setNote(r.ok ? (r.offline ? { tone: "warning", text: t("sentOffline", { printer: r.printer }) } : { tone: "success", text: t("sent", { printer: r.printer }) }) : { tone: "danger", text: withDetail(t(printErrorKey(r.error)), r.detail) });
    }
    setBusy(null);
  };

  const printers = status?.printers ?? [];
  const select = (key: "receiptPrinter" | "sheetPrinter", label: string, hint: string) => (
    <label className="block min-w-0 space-y-1.5">
      <span className="block text-[0.8125rem] font-medium">{label}</span>
      <select className={field} value={form?.[key] ?? ""} onChange={(e) => setForm((f) => f && { ...f, [key]: e.target.value })}>
        <option value="">{t("none")}</option>
        {form?.[key] && !printers.some((p) => p.name === form[key]) ? <option value={form[key]}>{form[key]}</option> : null}
        {printers.map((p) => (
          <option key={p.name} value={p.name}>
            {p.offline ? t("offlineOption", { printer: p.name }) : p.name}
          </option>
        ))}
      </select>
      <span className="block text-[0.78125rem] text-text-3">{hint}</span>
    </label>
  );

  return (
    <div className="space-y-6">
      <div aria-live="polite">{note ? <Alert tone={note.tone}>{note.text}</Alert> : null}</div>
      {form && status ? (
        <Card>
          <CardHeader title={t("choose")} description={t("chooseHint")} action={<Badge tone="success">{t("on")}</Badge>} />
          <CardBody className="space-y-5">
            {status.version < PRINT_AGENT_VERSION ? (
              <Alert tone="warning">
                {t("update")}{" "}
                <a href={downloadUrl} className="font-medium underline">
                  {t("download")}
                </a>
              </Alert>
            ) : null}
            <div className="grid gap-5 sm:grid-cols-2">
              {select("receiptPrinter", t("receiptPrinter"), t("receiptPrinterHint"))}
              <label className="block min-w-0 space-y-1.5">
                <span className="block text-[0.8125rem] font-medium">{t("receiptPaper")}</span>
                <select className={field} value={form.receiptPaper} onChange={(e) => setForm({ ...form, receiptPaper: e.target.value })}>
                  <option value="80">{t("paper80")}</option>
                  <option value="58">{t("paper58")}</option>
                  <option value="a4">{t("paperA4")}</option>
                </select>
              </label>
              {select("sheetPrinter", t("sheetPrinter"), t("sheetPrinterHint"))}
              {form.receiptPaper !== "a4" ? (
                <label className="flex items-center gap-2 text-[0.875rem] sm:pt-6">
                  <input type="checkbox" checked={form.cut} onChange={(e) => setForm({ ...form, cut: e.target.checked })} className="size-4 accent-[var(--accent)]" />
                  <span>{t("cut")}</span>
                </label>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy("save");
                  setNote(null);
                  if (await save()) setNote({ tone: "success", text: t("saved") });
                  setBusy(null);
                }}
              >
                {t("save")}
              </Button>
              <Button type="button" variant="secondary" disabled={busy !== null || !form.receiptPrinter} onClick={() => printSample("receipt")}>
                <Printer aria-hidden className="size-4" />
                {busy === "receipt" ? t("sending") : t("testReceipt")}
              </Button>
              <Button type="button" variant="secondary" disabled={busy !== null || !form.sheetPrinter} onClick={() => printSample("sheet")}>
                <Printer aria-hidden className="size-4" />
                {busy === "sheet" ? t("sending") : t("testSheet")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  rememberAgent(false);
                  setStatus(null);
                  setForm(null);
                  setNote({ tone: "success", text: t("disconnected") });
                }}
              >
                {t("disconnect")}
              </Button>
            </div>
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardHeader title={t("connectTitle")} description={t("connectHint")} />
          <CardBody className="space-y-5">
            <ol className="list-decimal space-y-2 pl-5 text-[0.9375rem]">
              <li>{t("step1")}</li>
              <li>{t("step2")}</li>
              <li>{t("step3")}</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <a href={downloadUrl} className={buttonClass("secondary")}>
                <Download aria-hidden className="size-4" />
                {t("download")}
              </a>
              <Button type="button" disabled={busy !== null} onClick={connect}>
                <RefreshCw aria-hidden className="size-4" />
                {t(busy === "connect" ? "connecting" : "connect")}
              </Button>
            </div>
            <p className="text-[0.8125rem] text-text-2">{t("windowsOnly")}</p>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
