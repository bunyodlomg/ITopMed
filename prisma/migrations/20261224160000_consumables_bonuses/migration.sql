-- 1. What a service uses up (gel, film, syringe…): taken from stock by itself when the visit is finished.
-- 2. Bonuses and fines of a staff member for a month, beside their share and what was paid.
-- Two new tables; nothing existing is changed.

CREATE TABLE "ServiceConsumable" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "serviceId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ServiceConsumable_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ServiceConsumable_quantity_chk" CHECK ("quantity" BETWEEN 1 AND 1000)
);
CREATE UNIQUE INDEX "ServiceConsumable_serviceId_itemId_key" ON "ServiceConsumable"("serviceId", "itemId");
CREATE INDEX "ServiceConsumable_tenantId_idx" ON "ServiceConsumable"("tenantId");
CREATE INDEX "ServiceConsumable_itemId_idx" ON "ServiceConsumable"("itemId");
ALTER TABLE "ServiceConsumable" ADD CONSTRAINT "ServiceConsumable_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ServiceConsumable" ADD CONSTRAINT "ServiceConsumable_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ServiceConsumable" ADD CONSTRAINT "ServiceConsumable_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "StaffAdjustmentKind" AS ENUM ('BONUS', 'FINE');
CREATE TABLE "StaffAdjustment" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "month" DATE NOT NULL,
    "kind" "StaffAdjustmentKind" NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedById" UUID,
    CONSTRAINT "StaffAdjustment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "StaffAdjustment_chk" CHECK ("amountMinor" > 0 AND extract(day FROM "month") = 1 AND char_length("reason") BETWEEN 1 AND 300)
);
CREATE INDEX "StaffAdjustment_tenantId_month_idx" ON "StaffAdjustment"("tenantId", "month");
CREATE INDEX "StaffAdjustment_membershipId_idx" ON "StaffAdjustment"("membershipId");
ALTER TABLE "StaffAdjustment" ADD CONSTRAINT "StaffAdjustment_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StaffAdjustment" ADD CONSTRAINT "StaffAdjustment_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Clinic role only: neither the platform nor the patient portal reads these tables.
REVOKE ALL ON "ServiceConsumable", "StaffAdjustment" FROM PUBLIC;
GRANT SELECT, INSERT, DELETE ON "ServiceConsumable" TO itopmed_app;
GRANT UPDATE ("quantity") ON "ServiceConsumable" TO itopmed_app;
GRANT SELECT, INSERT ON "StaffAdjustment" TO itopmed_app;
-- What was written stays; a mistake is cancelled, not erased.
GRANT UPDATE ("voidedAt", "voidedById") ON "StaffAdjustment" TO itopmed_app;

ALTER TABLE "ServiceConsumable" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ServiceConsumable" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "StaffAdjustment" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "StaffAdjustment" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
