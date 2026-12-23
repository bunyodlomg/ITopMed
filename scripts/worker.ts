/**
 * Background worker: delivers due patient notifications for every active clinic
 * and, in the local app, keeps the folders of patient Excel files up to date.
 *   npm run worker            (loops every 20 s; Ctrl+C to stop)
 *   npm run worker -- --once  (one pass, e.g. from cron)
 *
 * Also, once at start: templates ITop Med ships, still exactly as shipped, take their newer
 * version (src/server/clinic/template-upgrades.ts).
 *
 * Each clinic's Telegram bot has its own loop (long polling), so patients get
 * an answer at once instead of at the next pass.
 *
 * Clinic ids come from the platform role (tenant list only); delivery runs as
 * the clinic role inside each clinic's tenant context, so RLS still applies.
 */
import "dotenv/config";
import { disconnectAll, platformDb } from "../src/server/db";
import { eachLimited } from "../src/lib/each-limited";
import { logger } from "../src/server/logger";
import { processDueNotifications, scheduleMedicationReminders } from "../src/server/notifications/notifications";
import { pollTelegram, runTelegramLoop } from "../src/server/telegram/updates";
import { isLocalInstall, syncPatientFiles } from "../src/server/clinic/data-mode";
import { generateMonthlyInvoices, suspendExpiredTrials, suspendOverdueClinics } from "../src/server/platform/billing";
import { upgradeShippedTemplates } from "../src/server/clinic/template-upgrades";

// Short enough that a patient connecting Telegram sees the confirmation quickly.
const INTERVAL_MS = 20_000;
// Local app: the folder of patient Excel files is refreshed this often (only changed patients).
const FILES_EVERY_MS = 120_000;
let filesAt = 0;
// ITop Med's own billing of clinics: monthly invoices and automatic suspension of overdue clinics.
const BILLING_EVERY_MS = 60 * 60_000;
let billingAt = 0;
// Medicine reminders for the next day are (re)queued this often (idempotent).
const MEDS_EVERY_MS = 5 * 60_000;
let medsAt = 0;
/** Clinics handled at the same time (well below the database pool). */
const CLINICS_AT_ONCE = 4;

/** Stops everything on Ctrl+C / SIGTERM (an open long poll is cut short too). */
const stopper = new AbortController();
/** One running bot loop per active clinic; a clinic that stops being active gets its loop stopped. */
const botLoops = new Map<string, { stop: AbortController; done: Promise<void> }>();

function keepBotLoops(tenantIds: string[]) {
  const active = new Set(tenantIds);
  for (const [id, loop] of botLoops) {
    if (!active.has(id)) {
      loop.stop.abort();
      botLoops.delete(id);
    }
  }
  for (const id of tenantIds) {
    if (botLoops.has(id)) continue;
    const stop = new AbortController();
    const done = runTelegramLoop(id, AbortSignal.any([stopper.signal, stop.signal])).catch((e) => {
      logger.error("worker.telegram_loop_failed", { tenantId: id, error: e instanceof Error ? e.name : "unknown" });
      botLoops.delete(id); // started again on the next pass
    });
    botLoops.set(id, { stop, done });
  }
}

async function pass(once: boolean) {
  const tenants = await platformDb().tenant.findMany({ where: { status: { in: ["TRIAL", "ACTIVE"] } }, select: { id: true } });
  if (!once) keepBotLoops(tenants.map((t) => t.id));
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  let linked = 0;
  const meds = Date.now() - medsAt >= MEDS_EVERY_MS;
  if (meds) medsAt = Date.now();
  // A few clinics side by side: one clinic whose messages go out slowly does not hold up the others.
  await eachLimited(tenants, CLINICS_AT_ONCE, async (t) => {
    try {
      if (once) linked += (await pollTelegram(t.id)) ?? 0;
      if (meds) await scheduleMedicationReminders(t.id);
      const r = await processDueNotifications(t.id);
      sent += r.sent;
      failed += r.failed;
      skipped += r.skipped;
    } catch (e) {
      logger.error("worker.tenant_failed", { tenantId: t.id, error: e instanceof Error ? e.name : "unknown" });
    }
  });
  if (isLocalInstall() && Date.now() - filesAt >= FILES_EVERY_MS) {
    filesAt = Date.now();
    const withFiles = await platformDb().clinicPolicy.findMany({ where: { patientFilesEnabled: true, tenantId: { in: tenants.map((t) => t.id) } }, select: { tenantId: true } });
    for (const { tenantId } of withFiles) {
      try {
        const r = await syncPatientFiles(tenantId);
        if (r.written) logger.info("worker.patient_files", { tenantId, written: r.written });
      } catch {
        // already logged by syncPatientFiles; retried next time
      }
    }
  }
  if (!isLocalInstall() && Date.now() - billingAt >= BILLING_EVERY_MS) {
    billingAt = Date.now();
    try {
      const invoices = await generateMonthlyInvoices();
      const suspended = (await suspendOverdueClinics()) + (await suspendExpiredTrials());
      if (invoices || suspended) logger.info("worker.billing", { invoices, suspended });
    } catch (e) {
      logger.error("worker.billing_failed", { error: e instanceof Error ? e.name : "unknown" });
    }
  }
  const swept = (await platformDb().$queryRaw<{ n: number }[]>`SELECT rate_limit_sweep() AS n`)[0]?.n ?? 0;
  logger.info("worker.pass", { tenants: tenants.length, sent, failed, skipped, telegramLinked: linked, rateLimitBucketsSwept: swept });
}

async function main() {
  const once = process.argv.includes("--once");
  let stopping = false;
  const stop = () => {
    stopping = true;
    stopper.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  // After an update of the server or the local app: shipped blanks still as shipped get their new version.
  await upgradeShippedTemplates().catch((e) => logger.error("worker.templates_upgrade_failed", { error: e instanceof Error ? e.name : "unknown" }));
  do {
    await pass(once);
    if (once) break;
    for (let waited = 0; waited < INTERVAL_MS && !stopping; waited += 1000) await new Promise((r) => setTimeout(r, 1000));
  } while (!stopping);
  stopper.abort();
  await Promise.allSettled([...botLoops.values()].map((l) => l.done));
  await disconnectAll();
}

main().catch((e) => {
  logger.error("worker.crashed", { error: e instanceof Error ? e.name : "unknown" });
  process.exit(1);
});
