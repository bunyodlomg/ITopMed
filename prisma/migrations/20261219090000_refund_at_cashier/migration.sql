-- A doctor takes off (or replaces) a service that is already paid: the bill then holds more money than
-- it costs, and the difference waits for the cashier, who hands it back. Papers handed to the patient
-- are remembered: the money of a printed service is not returned.

-- Money moved between two bills of one patient (a replaced service): never cash in or out.
ALTER TYPE "RefundReason" ADD VALUE IF NOT EXISTS 'MOVED_TO_BILL';
ALTER TABLE "Payment" ADD COLUMN "movedFromId" UUID;

ALTER TABLE "InvoiceLineCancellation" ADD COLUMN "appointmentId" UUID;
ALTER TABLE "InvoiceLineCancellation" ADD COLUMN "replacedBy" TEXT;

-- Paid more than the total is possible only on a settled bill, after a service left it.
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_totals_chk";
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_totals_chk" CHECK (
  "subtotalMinor" >= 0 AND "discountMinor" >= 0 AND "discountMinor" <= "subtotalMinor"
  AND "totalMinor" = "subtotalMinor" - "discountMinor"
  AND "paidMinor" >= 0 AND ("paidMinor" <= "totalMinor" OR status = 'PAID'));

CREATE OR REPLACE FUNCTION invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE sub bigint; disc bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invoices cannot be deleted; void them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'Void invoices are final' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Nobody may pay in more than the bill costs: the surplus only ever comes from the total going down.
  IF NEW."paidMinor" > NEW."totalMinor" AND NEW."paidMinor" > OLD."paidMinor" THEN
    RAISE EXCEPTION 'A bill cannot be overpaid' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NEW."patientId" <> OLD."patientId" OR NEW.currency <> OLD.currency OR NEW.number IS DISTINCT FROM OLD.number THEN
      RAISE EXCEPTION 'Issued invoice amounts are final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."totalMinor" <> OLD."totalMinor" OR NEW."subtotalMinor" <> OLD."subtotalMinor" OR NEW."discountMinor" <> OLD."discountMinor" THEN
      -- No line left: the bill costs nothing (each line was recorded as cancelled before it was deleted).
      SELECT COALESCE(sum("unitPriceMinor" * quantity), 0), COALESCE(sum("discountMinor"), 0) INTO sub, disc FROM "InvoiceLine" WHERE "invoiceId" = OLD.id;
      IF NEW."totalMinor" > OLD."totalMinor" OR NEW."subtotalMinor" <> sub OR NEW."discountMinor" <> disc THEN
        RAISE EXCEPTION 'Issued invoice amounts are final' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $fn$;

-- Papers handed over (printed or sent): which paper, when, by whom. Ids and times only.
CREATE TABLE "PaperHandover" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" UUID NOT NULL,
    "serviceId" UUID,
    "resultAt" TIMESTAMP(3) NOT NULL,
    "printedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "printedById" UUID NOT NULL,
    CONSTRAINT "PaperHandover_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaperHandover_kind_chk" CHECK ("kind" IN ('visit', 'study', 'lab'))
);
CREATE UNIQUE INDEX "PaperHandover_tenantId_kind_refId_key" ON "PaperHandover"("tenantId", "kind", "refId");
CREATE INDEX "PaperHandover_tenantId_patientId_idx" ON "PaperHandover"("tenantId", "patientId");
ALTER TABLE "PaperHandover" ADD CONSTRAINT "PaperHandover_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaperHandover" ADD CONSTRAINT "PaperHandover_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Clinic role: reads and adds, never changes or deletes. Platform and portal roles: nothing.
REVOKE ALL ON "PaperHandover" FROM PUBLIC;
GRANT SELECT, INSERT ON "PaperHandover" TO itopmed_app;
ALTER TABLE "PaperHandover" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PaperHandover" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
