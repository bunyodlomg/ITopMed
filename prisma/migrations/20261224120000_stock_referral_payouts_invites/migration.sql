-- Medicine for an inpatient taken from the clinic's stock, stock moved between branches, a patient sent
-- from one doctor to another, what each staff member was paid, invitations from the call-back lists.
-- Only nullable columns, one switch and enum values are added. Tables keep their policies, triggers and
-- grants: "InpatientOrder", "InpatientDose" and "Expense" give INSERT on the whole table to itopmed_app
-- (UPDATE stays limited to the columns named before), "Appointment" and "NotificationSettings" also UPDATE.
-- The patient portal reads "Appointment" by named columns and does not get the new one.

ALTER TYPE "StockReason" ADD VALUE IF NOT EXISTS 'TRANSFER';
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'RECALL_INVITE';

-- The order may name a stock item: "itemQuantity" units leave the stay's branch when a dose is given.
ALTER TABLE "InpatientOrder" ADD COLUMN "itemId" UUID, ADD COLUMN "itemQuantity" INTEGER;
ALTER TABLE "InpatientOrder" ADD CONSTRAINT "InpatientOrder_item_chk" CHECK (("itemId" IS NULL) = ("itemQuantity" IS NULL) AND ("itemQuantity" IS NULL OR "itemQuantity" BETWEEN 1 AND 1000));
ALTER TABLE "InpatientOrder" ADD CONSTRAINT "InpatientOrder_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "InventoryItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- How many units this dose took from stock; NULL = none.
ALTER TABLE "InpatientDose" ADD COLUMN "stockTaken" INTEGER;
ALTER TABLE "InpatientDose" ADD CONSTRAINT "InpatientDose_stock_chk" CHECK ("stockTaken" IS NULL OR ("stockTaken" > 0 AND "status" = 'GIVEN'));

-- The visit whose doctor sent the patient here (like "returnOfEncounterId": no foreign key, the visit may be deleted).
ALTER TABLE "Appointment" ADD COLUMN "referredFromEncounterId" UUID;
CREATE INDEX "Appointment_referredFromEncounterId_idx" ON "Appointment"("referredFromEncounterId") WHERE "referredFromEncounterId" IS NOT NULL;

-- A salary paid to one person, and the month it is for (always the first day of that month).
ALTER TABLE "Expense" ADD COLUMN "staffMembershipId" UUID, ADD COLUMN "salaryMonth" DATE;
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_salary_chk" CHECK (
  ("staffMembershipId" IS NULL OR ("category" = 'SALARY' AND "salaryMonth" IS NOT NULL))
  AND ("salaryMonth" IS NULL OR extract(day FROM "salaryMonth") = 1));
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_staffMembershipId_fkey" FOREIGN KEY ("staffMembershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Expense_tenantId_salaryMonth_idx" ON "Expense"("tenantId", "salaryMonth");
CREATE INDEX "Expense_staffMembershipId_idx" ON "Expense"("staffMembershipId");

-- Invitations are sent only when a person presses the button; the clinic can switch them off.
ALTER TABLE "NotificationSettings" ADD COLUMN "recallInvites" BOOLEAN NOT NULL DEFAULT true;
