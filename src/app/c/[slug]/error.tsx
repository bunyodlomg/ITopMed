"use client";

import { CloudOff, RotateCw, TriangleAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { startTransition, useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/primitives";

/**
 * Clinic workspace error screen. The most common cause in the field is a lost
 * connection (a button pressed while offline), so it says so plainly and
 * retries by itself once the connection is back. No error details are shown
 * or logged here (they could contain record content).
 */
export default function ClinicError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const t = useTranslations("offline");
  const router = useRouter();
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only fact
    setOffline(!navigator.onLine);
    const back = () => {
      setOffline(false);
      retry();
    };
    const lost = () => setOffline(true);
    window.addEventListener("online", back);
    window.addEventListener("offline", lost);
    return () => {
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
      <div aria-hidden className="hatch-track mb-5 grid size-24 place-items-center rounded-full">
        <div className="grid size-14 place-items-center rounded-[18px] bg-surface text-text-2 shadow-raise">
          {offline ? <CloudOff className="size-6" /> : <TriangleAlert className="size-6" />}
        </div>
      </div>
      <h1 className="text-balance text-[1.25rem] font-bold tracking-[-0.01em]">{offline ? t("offline") : t("errorTitle")}</h1>
      <p className="mt-2 text-pretty text-[0.90625rem] leading-relaxed text-text-2">{offline ? t("errorOffline") : t("errorGeneric")}</p>
      <button type="button" onClick={retry} className={buttonClass("primary", "md", "mt-6")}>
        <RotateCw aria-hidden className="size-4" />
        {t("tryAgain")}
      </button>
    </div>
  );
}
