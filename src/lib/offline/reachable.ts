/**
 * Does the clinic's server answer? Asked of the server itself, because
 * navigator.onLine only says whether the computer has some network: it is
 * wrong behind VPNs and on a clinic network without internet.
 */
export async function serverReachable(): Promise<boolean> {
  try {
    const res = await fetch("/api/health", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}
