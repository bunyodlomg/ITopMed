-- Speed only: nothing about who may see what changes here (no policy, grant or trigger is touched).

-- Patient names are searched by itm_search_key(). Under row-level security PostgreSQL may not use the
-- trigram index for LIKE/similarity (those operators are not leakproof), so every search worked the key
-- out again for every patient of the clinic. Now the key is kept in the row, always up to date by itself.
-- Covered by the table's existing policies and grants (the portal's column grants do not include it).
ALTER TABLE "Patient" ADD COLUMN "searchKey" text
  GENERATED ALWAYS AS (itm_search_key("lastName" || ' ' || "firstName" || ' ' || coalesce("middleName", ''))) STORED;

-- Live screens ask "has anything changed?" every few seconds.
CREATE INDEX "Appointment_tenantId_updatedAt_idx" ON "Appointment"("tenantId", "updatedAt");
CREATE INDEX "Invoice_tenantId_updatedAt_idx" ON "Invoice"("tenantId", "updatedAt");
CREATE INDEX "Encounter_tenantId_createdAt_idx" ON "Encounter"("tenantId", "createdAt");

-- Reports of a period, the newest patients, a cashier's shift.
CREATE INDEX "Invoice_tenantId_issuedAt_idx" ON "Invoice"("tenantId", "issuedAt");
CREATE INDEX "InvoiceLine_tenantId_createdAt_idx" ON "InvoiceLine"("tenantId", "createdAt");
CREATE INDEX "Patient_tenantId_createdAt_idx" ON "Patient"("tenantId", "createdAt");
CREATE INDEX "Payment_cashShiftId_idx" ON "Payment"("cashShiftId");
CREATE INDEX "Refund_cashShiftId_idx" ON "Refund"("cashShiftId");

-- Partial indexes (Prisma does not model them; keep them when a generated migration wants to DROP them):
-- bills paid above their total, and the console's own actions among all clinics' audit events.
CREATE INDEX "Invoice_overpaid_idx" ON "Invoice"("tenantId", "updatedAt") WHERE "paidMinor" > "totalMinor";
CREATE INDEX "AuditEvent_console_idx" ON "AuditEvent"("seq") WHERE "actorType" IN ('PLATFORM_USER', 'SYSTEM');
