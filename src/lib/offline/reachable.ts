/**
 * Does the clinic's server answer? Asked of the server itself, because
 * navigator.onLine only says whether the computer has some network: it is
 * wrong behind VPNs and on a clinic network without internet.
 */
export async function serverReachable(): Promise<boolean> {
  return (await serverState()) === "up";
}

/** "busy" = the connection is fine (something answered), but the server is restarting or not ready. */
export type ServerState = "up" | "busy" | "down";

export async function serverState(): Promise<ServerState> {
  try {
    const res = await fetch("/api/health", { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10_000) });
    return res.ok ? "up" : "busy";
  } catch {
    return "down";
  }
}

/** Pauses between questions before the server is called unreachable (a phone waking up needs a moment). */
const ASK_AGAIN_MS = [1500, 3000];

/** Asked up to three times: one missed answer is not yet "no connection". */
export async function settledServerState(): Promise<ServerState> {
  let state = await serverState();
  for (const ms of ASK_AGAIN_MS) {
    if (state === "up") break;
    await new Promise((r) => setTimeout(r, ms));
    state = await serverState();
  }
  return state;
}
