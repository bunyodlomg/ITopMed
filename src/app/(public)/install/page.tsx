import { CloudOff, MonitorSmartphone, Zap } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import QRCode from "qrcode";
import { InstallApp } from "@/components/install-app";
import { AuthLayout } from "@/components/shell/auth-layout";

/**
 * "Install ITop Med" — public on purpose: it shows only how to add the app to
 * a phone, tablet or computer (no clinic or patient data). The platform the
 * visitor uses is shown first; a QR code lets a computer hand the page to a phone.
 */
export const dynamic = "force-dynamic";

type Platform = "android" | "ios" | "desktop";

export default async function InstallPage() {
  const t = await getTranslations("install");
  const h = await headers();
  const ua = h.get("user-agent") ?? "";
  const platform: Platform = /iphone|ipad|ipod/i.test(ua) ? "ios" : /android/i.test(ua) ? "android" : "desktop";
  const host = (h.get("x-forwarded-host") ?? h.get("host") ?? "").split(",")[0]!.trim();
  const proto = (h.get("x-forwarded-proto") ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https")).split(",")[0]!.trim();
  const pageUrl = host ? `${proto}://${host}/install` : null;
  const qr = platform === "desktop" && pageUrl ? await QRCode.toString(pageUrl, { type: "svg", margin: 1, errorCorrectionLevel: "M" }) : null;

  const guides: Record<Platform, { title: string; steps: string[] }> = {
    android: { title: t("androidTitle"), steps: [t("android1"), t("android2"), t("android3")] },
    ios: { title: t("iosTitle"), steps: [t("ios1"), t("ios2"), t("ios3")] },
    desktop: { title: t("desktopTitle"), steps: [t("desktop1"), t("desktop2"), t("desktop3")] },
  };
  const order: Platform[] = [platform, ...(["android", "ios", "desktop"] as const).filter((p) => p !== platform)];

  return (
    <AuthLayout title={t("title")} subtitle={t("subtitle")} hideInstall>
      <div className="space-y-6">
        <InstallApp variant="page" />

        <ul className="grid gap-2.5">
          {[
            { icon: <Zap aria-hidden className="size-4" />, text: t("benefitFast") },
            { icon: <MonitorSmartphone aria-hidden className="size-4" />, text: t("benefitEverywhere") },
            { icon: <CloudOff aria-hidden className="size-4" />, text: t("benefitOffline") },
          ].map((b, i) => (
            <li key={i} className="flex items-start gap-3 text-[0.875rem] leading-snug text-text-2">
              <span className="grid size-8 shrink-0 place-items-center rounded-[8px] bg-accent-soft text-accent">{b.icon}</span>
              <span className="pt-1.5">{b.text}</span>
            </li>
          ))}
        </ul>

        <div className="space-y-2.5">
          {order.map((p, i) => (
            <details key={p} open={i === 0} className="group rounded-[12px] bg-surface-2 px-4 py-3">
              <summary className="flex min-h-8 cursor-pointer list-none items-center justify-between gap-3 text-[0.9375rem] font-semibold [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">{guides[p].title}</span>
                <span aria-hidden className="text-text-3 transition-transform group-open:rotate-90">›</span>
              </summary>
              <ol className="mt-3 space-y-2.5">
                {guides[p].steps.map((s, n) => (
                  <li key={n} className="flex items-start gap-3 text-[0.875rem] leading-relaxed">
                    <span aria-hidden className="grid size-6 shrink-0 place-items-center rounded-full bg-accent-solid text-[0.75rem] font-bold text-on-accent">
                      {n + 1}
                    </span>
                    <span className="min-w-0 text-pretty">{s}</span>
                  </li>
                ))}
              </ol>
            </details>
          ))}
        </div>

        {qr ? (
          <div className="flex items-center gap-4 rounded-[12px] bg-surface-2 p-4">
            {/* Generated locally from this page's own address (no external service). */}
            <div aria-hidden className="size-28 shrink-0 rounded-[8px] bg-white p-1.5 [&_svg]:size-full" dangerouslySetInnerHTML={{ __html: qr }} />
            <div className="min-w-0">
              <p className="text-[0.90625rem] font-semibold">{t("qrTitle")}</p>
              <p className="mt-1 text-pretty text-[0.8125rem] leading-relaxed text-text-2">{t("qrHint")}</p>
              <p className="mt-1.5 break-all font-mono text-[0.75rem] text-text-3">{pageUrl}</p>
            </div>
          </div>
        ) : null}

        <p className="text-center text-[0.8125rem] text-text-3">
          <Link href="/login" className="font-medium text-accent hover:underline">
            {t("toLogin")}
          </Link>
        </p>
      </div>
    </AuthLayout>
  );
}
