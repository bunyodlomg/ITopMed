-- A free return period of its own for any service (ECG, echo, ultrasound…).
-- NULL = as before: consultations follow the clinic's rule, everything else is always paid. 0 = always paid.
ALTER TABLE "Service" ADD COLUMN "followUpDays" INTEGER;
ALTER TABLE "Service" ADD CONSTRAINT "Service_followUpDays_chk" CHECK ("followUpDays" IS NULL OR "followUpDays" BETWEEN 0 AND 90);

-- Relief for a patient who cannot pay: the bill is voided and issued again with the lower price.
-- The guards of issued bills stay exactly as they are.
ALTER TYPE "DiscountKind" ADD VALUE IF NOT EXISTS 'RELIEF';
ALTER TYPE "VoidReason" ADD VALUE IF NOT EXISTS 'REISSUED';
