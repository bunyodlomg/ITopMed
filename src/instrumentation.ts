/** Runs once when the server starts (every installation: website, Windows app, development). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") (await import("./server/gentle-flush")).installGentleFlush();
}
