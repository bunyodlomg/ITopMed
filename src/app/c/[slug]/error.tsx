"use client";

import { ArrowLeft, CloudOff, RotateCw, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { startTransition, useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/primitives";
import { settledServerState } from "@/lib/offline/reachable";

/**
 * Clinic workspace error screen. The most common cause in the field is a lost
 * connection (a button pressed while offline), so it says so plainly and
 * retries by itself once the connection is back. No error details are shown
 * or logged here (they could contain record content); only the server's reference code (digest)
 * is shown, so staff can tell the administrator which failure it was (it is in the server log).
 */
export default function ClinicError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("offline");
  const router = useRouter();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let live = true;
    // The server is asked: navigator.onLine is wrong behind VPNs and on a clinic network without internet.
    const ask = () => void settledServerState().then((s) => live && setOffline(s !== "up"));
    ask();
    const back = () => {
      setOffline(false);
      retry();
    };
    const lost = ask;
    window.addEventListener("online", back);
    window.addEventListener("offline", lost);
    return () => {
      live = false;
      window.removeEventListener("online", back);
      window.removeEventListener("offline", lost);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center">
      <div aria-hidden className="hatch-track mb-5 grid size-24 place-items-center rounded-[8px]">
        <div className="grid size-14 place-items-center rounded-[12px] bg-surface text-text-2 shadow-raise">
          {offline ? <CloudOff className="size-6" /> : <TriangleAlert className="size-6" />}
        </div>
      </div>
      <h1 className="text-balance text-[1.25rem] font-bold tracking-[-0.01em]">{offline ? t("offline") : t("errorTitle")}</h1>
      <p className="mt-2 text-pretty text-[0.90625rem] leading-relaxed text-text-2">{offline ? t("errorOffline") : t("errorGeneric")}</p>
      {!offline && error.digest ? (
        <p className="mt-3 text-[0.8125rem] text-text-3">
          {t("errorCode")}: <code className="font-mono text-text-2">{error.digest}</code>
        </p>
      ) : null}
      {!offline ? <p className="mt-1 text-pretty text-[0.8125rem] text-text-3">{t("errorHint")}</p> : null}
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        <button type="button" onClick={() => history.back()} className={buttonClass("secondary", "md")}>
          <ArrowLeft aria-hidden className="size-4" />
          {t("goBack")}
        </button>
        <button type="button" onClick={retry} className={buttonClass("primary", "md")}>
          <RotateCw aria-hidden className="size-4" />
          {t("tryAgain")}
        </button>
      </div>
    </div>
  );
}
