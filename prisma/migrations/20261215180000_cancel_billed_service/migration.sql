-- One service taken off an issued bill ("not needed", "not done"): the patient owes nothing for it,
-- the rest of the bill (numbers, prices, discounts, payments) stays as it is. Every line taken off
-- is kept here: what it was, its price, who took it off and when. Money and service names only.
CREATE TABLE "InvoiceLineCancellation" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "lineId" UUID NOT NULL,
    "serviceId" UUID,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "refundedMinor" BIGINT NOT NULL DEFAULT 0,
    "cancelledById" UUID NOT NULL,
    "cancelledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InvoiceLineCancellation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InvoiceLineCancellation_amounts_chk" CHECK ("quantity" >= 1 AND "totalMinor" >= 0 AND "refundedMinor" >= 0 AND "refundedMinor" <= "totalMinor")
);
CREATE UNIQUE INDEX "InvoiceLineCancellation_lineId_key" ON "InvoiceLineCancellation"("lineId");
CREATE INDEX "InvoiceLineCancellation_tenantId_invoiceId_idx" ON "InvoiceLineCancellation"("tenantId", "invoiceId");
ALTER TABLE "InvoiceLineCancellation" ADD CONSTRAINT "InvoiceLineCancellation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- CASCADE: bills are never deleted except by the purge functions, which take the whole patient.
ALTER TABLE "InvoiceLineCancellation" ADD CONSTRAINT "InvoiceLineCancellation_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Clinic role: reads and adds, never changes or deletes. Platform and portal roles: nothing.
REVOKE ALL ON "InvoiceLineCancellation" FROM PUBLIC;
GRANT SELECT, INSERT ON "InvoiceLineCancellation" TO itopmed_app;
ALTER TABLE "InvoiceLineCancellation" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "InvoiceLineCancellation" TO itopmed_app
  USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());

-- Lines of an issued bill still cannot be added or changed; one may be deleted only when its
-- cancellation was recorded first (same transaction), with the same amount.
CREATE OR REPLACE FUNCTION invoice_line_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE st "InvoiceStatus";
BEGIN
  SELECT status INTO st FROM "Invoice" WHERE id = COALESCE(NEW."invoiceId", OLD."invoiceId");
  IF st IS DISTINCT FROM 'DRAFT' THEN
    IF TG_OP = 'DELETE' AND st IN ('ISSUED', 'PARTIALLY_PAID', 'PAID') AND EXISTS (
      SELECT 1 FROM "InvoiceLineCancellation" c
      WHERE c."lineId" = OLD.id AND c."invoiceId" = OLD."invoiceId" AND c."totalMinor" = OLD."totalMinor") THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Invoice lines can only change while the invoice is a draft' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $fn$;

-- Amounts of an issued bill are final, except that they follow its lines down after a cancellation.
CREATE OR REPLACE FUNCTION invoice_guard() RETURNS trigger LANGUAGE plpgsql AS $fn$
DECLARE sub bigint; disc bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Invoices cannot be deleted; void them instead' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'Void invoices are final' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status <> 'DRAFT' THEN
    IF NEW."patientId" <> OLD."patientId" OR NEW.currency <> OLD.currency OR NEW.number IS DISTINCT FROM OLD.number THEN
      RAISE EXCEPTION 'Issued invoice amounts are final' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."totalMinor" <> OLD."totalMinor" OR NEW."subtotalMinor" <> OLD."subtotalMinor" OR NEW."discountMinor" <> OLD."discountMinor" THEN
      SELECT sum("unitPriceMinor" * quantity), sum("discountMinor") INTO sub, disc FROM "InvoiceLine" WHERE "invoiceId" = OLD.id;
      IF sub IS NULL OR NEW."totalMinor" > OLD."totalMinor" OR NEW."subtotalMinor" <> sub OR NEW."discountMinor" <> disc THEN
        RAISE EXCEPTION 'Issued invoice amounts are final' USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END $fn$;

-- A lab test taken off the bill leaves its order too, but only while nothing was collected yet.
GRANT DELETE ON "LabOrderItem" TO itopmed_app;
CREATE POLICY delete_before_collection ON "LabOrderItem" AS RESTRICTIVE FOR DELETE TO itopmed_app
  USING (EXISTS (SELECT 1 FROM "LabOrder" o WHERE o.id = "orderId" AND o.status = 'ORDERED'));
