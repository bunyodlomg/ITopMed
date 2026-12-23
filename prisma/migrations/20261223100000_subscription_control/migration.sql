-- The SuperAdmin's control of subscriptions:
--   * Subscription."graceUntil": a clinic reactivated by a person is not suspended
--     automatically again before this moment (the hourly job used to stop it at once);
--   * BillingSettings."stopExpiredTrials": whether a finished trial stops the clinic.
--     Off by default: no running clinic is stopped by this migration.
-- Columns only: the tables' existing grants and policies cover them.
ALTER TABLE "Subscription" ADD COLUMN "graceUntil" TIMESTAMP(3);
ALTER TABLE "BillingSettings" ADD COLUMN "stopExpiredTrials" BOOLEAN NOT NULL DEFAULT false;

-- Same function as before; the announced stop date now respects the grace period.
CREATE OR REPLACE FUNCTION app_billing_status()
RETURNS TABLE ("debtMinor" bigint, currency text, "overdueSince" date, "suspendOn" date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $fn$
  WITH t AS (SELECT app_current_tenant() AS id),
  inv AS (SELECT i.* FROM "ClinicInvoice" i, t WHERE i."tenantId" = t.id AND i."voidedAt" IS NULL),
  paid AS (SELECT coalesce(sum(p."amountMinor"), 0) AS s FROM "ClinicPayment" p, t WHERE p."tenantId" = t.id AND p."voidedAt" IS NULL),
  -- Oldest invoice not covered by payments (payments settle the oldest first).
  run AS (SELECT i.*, sum(i."amountMinor") OVER (ORDER BY i."periodStart") AS cum FROM inv i),
  open AS (SELECT r.* FROM run r, paid WHERE r.cum > paid.s ORDER BY r."periodStart" LIMIT 1)
  SELECT greatest((SELECT coalesce(sum("amountMinor"), 0) FROM inv) - (SELECT s FROM paid), 0)::bigint,
         coalesce((SELECT currency FROM inv LIMIT 1), 'UZS'),
         (SELECT "dueDate" FROM open WHERE "dueDate" < (now() AT TIME ZONE 'UTC')::date),
         (SELECT greatest(("dueDate" + (SELECT "suspendAfterDays" FROM "BillingSettings" WHERE id = 1))::date,
                          (SELECT s."graceUntil"::date FROM "Subscription" s, t WHERE s."tenantId" = t.id)) FROM open)
$fn$;
