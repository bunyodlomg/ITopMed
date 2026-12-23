-- Inpatient care (optional module "inpatient", off until a clinic turns it on), payment plans for a
-- patient's debt, patients' feedback. New tables only; nothing existing is changed except two new
-- permissions added to the standard roles and the module added to the plans that include every module.
-- Everything about a patient hangs on "Patient" with ON DELETE CASCADE, so app_delete_patient() and
-- app_purge_patients() (which delete the patient) take these rows along without being changed.

CREATE TYPE "BedState" AS ENUM ('READY', 'CLEANING', 'REPAIR');
CREATE TYPE "DischargeOutcome" AS ENUM ('RECOVERED', 'IMPROVED', 'UNCHANGED', 'TRANSFERRED', 'DIED');
CREATE TYPE "DoseStatus" AS ENUM ('GIVEN', 'REFUSED');

-- A ward: its bed-day price is an ordinary service of the price list (NULL = stays are not billed).
CREATE TABLE "Ward" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "serviceId" UUID,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Ward_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Ward_name_chk" CHECK (char_length("name") BETWEEN 1 AND 80)
);
CREATE TABLE "Bed" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "wardId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "state" "BedState" NOT NULL DEFAULT 'READY',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Bed_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Bed_name_chk" CHECK (char_length("name") BETWEEN 1 AND 40)
);
CREATE TABLE "Admission" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "doctorProfileId" UUID,
    "reason" TEXT,
    "admittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "admittedById" UUID NOT NULL,
    "dischargedAt" TIMESTAMP(3),
    "dischargedById" UUID,
    "outcome" "DischargeOutcome",
    "summary" TEXT,
    CONSTRAINT "Admission_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Admission_chk" CHECK (("dischargedAt" IS NULL) = ("outcome" IS NULL) AND ("reason" IS NULL OR char_length("reason") <= 1000) AND ("summary" IS NULL OR char_length("summary") <= 4000))
);
-- Which bed, from when to when; "billedDays" = days already put on a bill.
CREATE TABLE "BedStay" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "bedId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "billedDays" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "BedStay_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "BedStay_chk" CHECK ("billedDays" >= 0 AND ("endedAt" IS NULL OR "endedAt" >= "startedAt"))
);
CREATE TABLE "InpatientRound" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "temperature" DECIMAL(3,1),
    "systolic" INTEGER,
    "diastolic" INTEGER,
    "pulse" INTEGER,
    "text" TEXT,
    "plan" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InpatientRound_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InpatientRound_chk" CHECK (
      ("temperature" IS NULL OR "temperature" BETWEEN 30 AND 45) AND ("systolic" IS NULL OR "systolic" BETWEEN 40 AND 300)
      AND ("diastolic" IS NULL OR "diastolic" BETWEEN 20 AND 200) AND ("pulse" IS NULL OR "pulse" BETWEEN 20 AND 300)
      AND ("text" IS NULL OR char_length("text") <= 4000) AND ("plan" IS NULL OR char_length("plan") <= 2000)
      AND num_nonnulls("temperature", "systolic", "diastolic", "pulse", "text", "plan") > 0)
);
-- "times" = HH:MM of every day; empty = as needed.
CREATE TABLE "InpatientOrder" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "admissionId" UUID NOT NULL,
    "medicine" TEXT NOT NULL,
    "dose" TEXT NOT NULL,
    "note" TEXT,
    "times" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "startsOn" DATE NOT NULL,
    "endsOn" DATE,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stoppedAt" TIMESTAMP(3),
    "stoppedById" UUID,
    CONSTRAINT "InpatientOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InpatientOrder_chk" CHECK (char_length("medicine") BETWEEN 2 AND 160 AND char_length("dose") BETWEEN 1 AND 100
      AND ("note" IS NULL OR char_length("note") <= 300) AND cardinality("times") <= 12 AND ("endsOn" IS NULL OR "endsOn" >= "startsOn"))
);
-- What the nurse gave (or the patient refused). Never edited.
CREATE TABLE "InpatientDose" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "dueOn" DATE NOT NULL,
    "dueTime" TEXT,
    "status" "DoseStatus" NOT NULL,
    "recordedById" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InpatientDose_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "InpatientDose_time_chk" CHECK ("dueTime" IS NULL OR "dueTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);

-- A debt agreed to be paid in parts. What is paid is read from the bills themselves ("invoiceIds").
CREATE TABLE "PaymentPlan" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID NOT NULL,
    "invoiceIds" UUID[] NOT NULL,
    "totalMinor" BIGINT NOT NULL,
    "currency" TEXT NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedById" UUID,
    CONSTRAINT "PaymentPlan_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaymentPlan_chk" CHECK ("totalMinor" > 0 AND cardinality("invoiceIds") > 0)
);
CREATE TABLE "PaymentPlanPart" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "dueOn" DATE NOT NULL,
    "amountMinor" BIGINT NOT NULL,
    CONSTRAINT "PaymentPlanPart_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PaymentPlanPart_chk" CHECK ("amountMinor" > 0 AND "seq" BETWEEN 1 AND 25)
);

CREATE TABLE "PatientFeedback" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "patientId" UUID,
    "rating" INTEGER NOT NULL,
    "text" TEXT,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answer" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" UUID,
    CONSTRAINT "PatientFeedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PatientFeedback_chk" CHECK ("rating" BETWEEN 1 AND 5 AND ("text" IS NULL OR char_length("text") <= 2000) AND ("answer" IS NULL OR char_length("answer") <= 2000))
);

ALTER TABLE "Ward" ADD CONSTRAINT "Ward_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Bed" ADD CONSTRAINT "Bed_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BedStay" ADD CONSTRAINT "BedStay_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InpatientRound" ADD CONSTRAINT "InpatientRound_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InpatientOrder" ADD CONSTRAINT "InpatientOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InpatientDose" ADD CONSTRAINT "InpatientDose_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentPlanPart" ADD CONSTRAINT "PaymentPlanPart_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PatientFeedback" ADD CONSTRAINT "PatientFeedback_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Ward" ADD CONSTRAINT "Ward_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Ward" ADD CONSTRAINT "Ward_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Bed" ADD CONSTRAINT "Bed_wardId_fkey" FOREIGN KEY ("wardId") REFERENCES "Ward"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Admission" ADD CONSTRAINT "Admission_doctorProfileId_fkey" FOREIGN KEY ("doctorProfileId") REFERENCES "DoctorProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "BedStay" ADD CONSTRAINT "BedStay_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "BedStay" ADD CONSTRAINT "BedStay_bedId_fkey" FOREIGN KEY ("bedId") REFERENCES "Bed"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InpatientRound" ADD CONSTRAINT "InpatientRound_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InpatientOrder" ADD CONSTRAINT "InpatientOrder_admissionId_fkey" FOREIGN KEY ("admissionId") REFERENCES "Admission"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InpatientDose" ADD CONSTRAINT "InpatientDose_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "InpatientOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentPlan" ADD CONSTRAINT "PaymentPlan_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PaymentPlanPart" ADD CONSTRAINT "PaymentPlanPart_planId_fkey" FOREIGN KEY ("planId") REFERENCES "PaymentPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PatientFeedback" ADD CONSTRAINT "PatientFeedback_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "Ward_tenantId_idx" ON "Ward"("tenantId");
CREATE INDEX "Bed_tenantId_idx" ON "Bed"("tenantId");
CREATE INDEX "Bed_wardId_idx" ON "Bed"("wardId");
CREATE INDEX "Admission_tenantId_admittedAt_idx" ON "Admission"("tenantId", "admittedAt");
CREATE INDEX "Admission_patientId_idx" ON "Admission"("patientId");
CREATE INDEX "BedStay_tenantId_idx" ON "BedStay"("tenantId");
CREATE INDEX "BedStay_admissionId_idx" ON "BedStay"("admissionId");
CREATE INDEX "InpatientRound_admissionId_createdAt_idx" ON "InpatientRound"("admissionId", "createdAt");
CREATE INDEX "InpatientOrder_admissionId_idx" ON "InpatientOrder"("admissionId");
CREATE INDEX "InpatientDose_orderId_dueOn_idx" ON "InpatientDose"("orderId", "dueOn");
CREATE INDEX "PaymentPlan_tenantId_createdAt_idx" ON "PaymentPlan"("tenantId", "createdAt");
CREATE INDEX "PaymentPlan_patientId_idx" ON "PaymentPlan"("patientId");
CREATE UNIQUE INDEX "PaymentPlanPart_planId_seq_key" ON "PaymentPlanPart"("planId", "seq");
CREATE INDEX "PatientFeedback_tenantId_createdAt_idx" ON "PatientFeedback"("tenantId", "createdAt");
CREATE INDEX "PatientFeedback_patientId_idx" ON "PatientFeedback"("patientId");

-- Hand-written rules (Prisma does not model them; never let a generated migration drop them):
-- one patient per bed, one bed per patient, one open stay in the clinic, one record per planned dose.
CREATE UNIQUE INDEX "Bed_active_uq" ON "Bed"("wardId", lower("name")) WHERE "archivedAt" IS NULL;
CREATE UNIQUE INDEX "Admission_open_uq" ON "Admission"("tenantId", "patientId") WHERE "dischargedAt" IS NULL;
CREATE UNIQUE INDEX "BedStay_bed_uq" ON "BedStay"("bedId") WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX "BedStay_admission_uq" ON "BedStay"("admissionId") WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX "InpatientDose_due_uq" ON "InpatientDose"("orderId", "dueOn", "dueTime") WHERE "dueTime" IS NOT NULL;
CREATE UNIQUE INDEX "PaymentPlan_open_uq" ON "PaymentPlan"("tenantId", "patientId") WHERE "closedAt" IS NULL;

-- Clinic role only: neither the platform nor the patient portal reads these tables.
REVOKE ALL ON "Ward", "Bed", "Admission", "BedStay", "InpatientRound", "InpatientOrder", "InpatientDose", "PaymentPlan", "PaymentPlanPart", "PatientFeedback" FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON "Ward", "Bed", "Admission", "BedStay" TO itopmed_app;
GRANT SELECT, INSERT ON "InpatientRound", "InpatientOrder", "InpatientDose", "PaymentPlan", "PaymentPlanPart", "PatientFeedback" TO itopmed_app;
-- What was written stays as written; only these columns change later.
GRANT UPDATE ("stoppedAt", "stoppedById") ON "InpatientOrder" TO itopmed_app;
GRANT UPDATE ("closedAt", "closedById") ON "PaymentPlan" TO itopmed_app;
GRANT UPDATE ("answer", "closedAt", "closedById") ON "PatientFeedback" TO itopmed_app;

ALTER TABLE "Ward" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Ward" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "Bed" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Bed" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "Admission" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Admission" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "BedStay" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "BedStay" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "InpatientRound" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "InpatientRound" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "InpatientOrder" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "InpatientOrder" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "InpatientDose" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "InpatientDose" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "PaymentPlan" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PaymentPlan" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "PaymentPlanPart" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PaymentPlanPart" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());
ALTER TABLE "PatientFeedback" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "PatientFeedback" TO itopmed_app USING ("tenantId" = app_current_tenant()) WITH CHECK ("tenantId" = app_current_tenant());

-- The two new permissions for the standard roles of existing clinics (they do nothing while the module is off).
INSERT INTO "RolePermission" ("tenantId", "roleId", permission)
SELECT r."tenantId", r.id, v.permission
FROM "Role" r
JOIN (VALUES ('clinic_owner', 'inpatient.manage'), ('clinic_admin', 'inpatient.manage'), ('nurse', 'inpatient.manage'), ('nurse', 'inpatient.care'),
             ('doctor', 'inpatient.manage'), ('doctor', 'inpatient.care'), ('head_doctor', 'inpatient.manage'), ('head_doctor', 'inpatient.care')) AS v(key, permission)
  ON v.key = r.key AND r."isSystem"
ON CONFLICT DO NOTHING;

-- Offered in the plans with inventory (Professional and Enterprise); each clinic switches it on itself.
UPDATE "Plan" SET modules = array_append(modules, 'inpatient'), "updatedAt" = now() AT TIME ZONE 'UTC'
WHERE 'inventory' = ANY (modules) AND NOT ('inpatient' = ANY (modules));
