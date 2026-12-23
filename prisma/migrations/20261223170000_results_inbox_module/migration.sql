-- Make the optional "results_inbox" module available to every existing plan, so a
-- clinic can turn the doctor's "ready results" box (on the Today screen) on or off
-- itself. Additive only: no table, grant, policy or data is changed.
UPDATE "Plan" SET modules = array_append(modules, 'results_inbox'), "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE NOT ('results_inbox' = ANY (modules));
